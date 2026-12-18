import type { Account, AccountView, Cycle, Health, ManualCheckinResult, Outcome } from './types.ts';
import { recordQuota } from './balances.ts';

const manuallyCheckedMessage = '人工核实为已签到';

export function dayKey(date = new Date(), timeZone = 'Asia/Shanghai'): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (name: string) => parts.find((p) => p.type === name)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export function shiftDay(key: string, count: number): string {
  const date = new Date(`${key}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
export function streak(
  account: Account,
  today: string,
  outcome: 'success' | 'failed',
  closedOnly = false,
): number {
  const byDay = new Map(account.history.map((c) => [c.key, c.outcome]));
  if (!closedOnly && byDay.has(today) && byDay.get(today) !== outcome) return 0;
  let cursor = !closedOnly && byDay.get(today) === outcome ? today : shiftDay(today, -1);
  let n = 0;
  while (byDay.get(cursor) === outcome) {
    n++;
    cursor = shiftDay(cursor, -1);
  }
  return n;
}
export function health(account: Account): Health {
  if (account.archivedAt) return 'archived';
  if (!account.enabled) return 'paused';
  if (account.block || account.needsBinding) return 'blocked';
  if (account.quarantined) return 'quarantined';
  const latest = [...account.history]
    .sort((a, b) => b.key.localeCompare(a.key))
    .find((c) => c.outcome === 'success' || c.outcome === 'failed');
  if (!latest) return 'new';
  return latest.outcome === 'success' ? 'healthy' : 'recent';
}
export function finalizeHealth(account: Account, today: string, threshold: number): void {
  if (account.history.some((c) => c.key === today && c.outcome === 'success')) return;
  if (streak(account, today, 'failed', true) >= threshold) account.quarantined = true;
}
export function view(account: Account, today: string): AccountView {
  const cycle = account.history.find((c) => c.key === today);
  const result = cycle?.outcome;
  return {
    ...account,
    health: health(account),
    cycleKey: today,
    todayManualCheck: cycle?.manualCheck,
    refreshComplete: account.lastRefreshDay === today,
    successStreak: streak(account, today, 'success'),
    failureStreak: streak(account, today, 'failed'),
    today: !result || result === 'missed' ? 'pending' : result,
  };
}
export function applyOutcome(
  account: Account,
  outcome: Outcome,
  now: Date,
  timeZone = 'Asia/Shanghai',
): void {
  const today = outcome.cycleKey ?? dayKey(now, timeZone);
  const previous = account.history.find((c) => c.key === today);
  account.message = outcome.message;
  account.retryAt = outcome.retryAt ?? null;
  recordQuota(account, outcome.quota, now);
  if (outcome.status === 'deferred') return;
  if (outcome.status === 'blocked') {
    // A login problem cannot erase an earlier unconfirmed mutation.
    if (account.block !== 'uncertain') account.block = outcome.block ?? 'login';
    return;
  }
  if (outcome.status === 'refreshed') {
    if (account.block === 'uncertain' || previous?.outcome === 'unknown') return;
    account.lastRefreshDay = today;
    if (previous?.outcome === 'failed') return;
  }
  const result =
    outcome.status === 'success' || outcome.status === 'already' ? 'success' : outcome.status;
  // A confirmed success cannot be overwritten by a late failed attempt.
  if (previous?.outcome === 'success' && result !== 'success') return;
  recordCycle(account, { key: today, outcome: result, at: now.toISOString() });
}

function recordCycle(account: Account, cycle: Cycle): void {
  account.history = account.history.filter((c) => c.key !== cycle.key);
  account.history.push(cycle);
  account.history.sort((a, b) => a.key.localeCompare(b.key));
  account.history = account.history.slice(-90);
  if (cycle.outcome === 'success') {
    account.quarantined = false;
    account.block = null;
    account.lastSuccessAt = cycle.at;
  }
  if (cycle.outcome === 'unknown') account.block = 'uncertain';
}

export function canRecordManualCheckin(
  account: Account,
  cycleKey: string,
  supportsAutomaticVerification: boolean,
): boolean {
  if (account.archivedAt || account.needsBinding || supportsAutomaticVerification) return false;
  const outcome = account.history.find((cycle) => cycle.key === cycleKey)?.outcome;
  return outcome !== 'success' && (account.block === 'uncertain' || outcome === 'unknown');
}

export function recordManualCheckin(
  account: Account,
  cycleKey: string,
  result: ManualCheckinResult,
  now: Date,
): void {
  if (account.archivedAt) throw new Error('请先恢复已归档账号。');
  if (account.needsBinding) throw new Error('请先在对应身份中登录并核验绑定。');
  if (!canRecordManualCheckin(account, cycleKey, false))
    throw new Error('此账号当前没有需要核实的结果。');
  const prior = account.history.find((cycle) => cycle.key === cycleKey)?.outcome;
  recordManualResult(account, cycleKey, result, prior, now);
}

export function recordSitePageCheckin(account: Account, cycleKey: string, now: Date): boolean {
  if (account.archivedAt) throw new Error('请先恢复已归档账号。');
  const previousCycle = account.history.find((cycle) => cycle.key === cycleKey);
  if (previousCycle?.outcome === 'success') return false;
  const previousHistory = account.history;
  const undo = {
    key: cycleKey,
    markedAt: now.toISOString(),
    previousCycle,
    lastSuccessAt: account.lastSuccessAt,
    block: account.block,
    quarantined: account.quarantined,
    message: account.message,
  };
  recordManualResult(account, cycleKey, 'checked', previousCycle?.outcome, now);
  account.sitePageCheckinUndo = {
    ...undo,
    displacedCycle: previousHistory.find(
      (cycle) => cycle !== previousCycle && !account.history.includes(cycle),
    ),
  };
  return true;
}

export function canUndoSitePageCheckin(account: Account, cycleKey: string): boolean {
  const undo = account.sitePageCheckinUndo;
  return (
    !account.archivedAt &&
    undo?.key === cycleKey &&
    account.history.some(
      (cycle) =>
        cycle.key === cycleKey &&
        cycle.at === undo.markedAt &&
        cycle.outcome === 'success' &&
        cycle.manualCheck === 'checked',
    )
  );
}

export function undoSitePageCheckin(account: Account, cycleKey: string): boolean {
  if (account.archivedAt) throw new Error('请先恢复已归档账号。');
  const undo = account.sitePageCheckinUndo;
  if (!undo || !canUndoSitePageCheckin(account, cycleKey)) return false;

  const history = account.history.filter((cycle) => cycle.key !== cycleKey);
  if (undo.previousCycle) history.push(undo.previousCycle);
  const displaced = undo.displacedCycle;
  if (displaced && !history.some((cycle) => cycle.key === displaced.key)) history.push(displaced);
  account.history = history.sort((a, b) => a.key.localeCompare(b.key)).slice(-90);
  if (account.lastSuccessAt === undo.markedAt) account.lastSuccessAt = undo.lastSuccessAt;
  if (undo.block === 'uncertain' && account.block === null) account.block = undo.block;
  if (undo.quarantined) account.quarantined = true;
  if (account.message === manuallyCheckedMessage) account.message = undo.message;
  delete account.sitePageCheckinUndo;
  return true;
}

function recordManualResult(
  account: Account,
  cycleKey: string,
  result: ManualCheckinResult,
  prior: Cycle['outcome'] | undefined,
  now: Date,
): void {
  const remainingBlock = account.block === 'uncertain' ? null : account.block;
  account.message = result === 'checked' ? manuallyCheckedMessage : '人工核实为未签到';
  recordCycle(account, {
    key: cycleKey,
    outcome: result === 'checked' ? 'success' : prior === 'failed' ? 'failed' : 'missed',
    at: now.toISOString(),
    manualCheck: result,
  });
  account.block = remainingBlock;
}
