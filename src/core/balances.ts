import type {
  Account,
  BalanceRefreshProgress,
  BalanceRefreshSummary,
  BalanceUnit,
  Repository,
  Site,
} from './types.ts';

export const balanceFreshnessMs = 15 * 60 * 1000;
export type BalanceFreshness = 'fresh' | 'stale' | 'missing';

export function formatBalance(value: number, currency?: 'USD' | 'CNY'): string {
  const options: Intl.NumberFormatOptions = currency
    ? { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 4 }
    : { maximumFractionDigits: 4 };
  const formatter = new Intl.NumberFormat('zh-CN', options);
  if (value !== 0 && Math.abs(value) < 0.00005)
    return value < 0 ? `> ${formatter.format(-0.0001)}` : `< ${formatter.format(0.0001)}`;
  return formatter.format(value);
}

export function balanceFreshness(account: Account, now = Date.now()): BalanceFreshness {
  if (
    !account.remoteUserId ||
    account.needsBinding ||
    typeof account.quota !== 'number' ||
    !Number.isFinite(account.quota) ||
    !account.balanceUpdatedAt ||
    !Number.isFinite(Date.parse(account.balanceUpdatedAt))
  )
    return 'missing';
  const age = now - Date.parse(account.balanceUpdatedAt);
  return age < 0 ||
    age >= balanceFreshnessMs ||
    (account.balanceRefresh && account.balanceRefresh.status !== 'ok')
    ? 'stale'
    : 'fresh';
}

export function recordQuota(account: Account, quota: number | undefined, now = new Date()): void {
  if (typeof quota !== 'number' || !Number.isFinite(quota)) return;
  account.quota = quota;
  account.balanceUpdatedAt = now.toISOString();
  account.balanceRefresh = {
    at: now.toISOString(),
    status: 'ok',
    message: '已读取绑定账号的余额。',
  };
}

export function validateBalanceUnit(unit: BalanceUnit | null): BalanceUnit | undefined {
  if (unit === null) return undefined;
  if (
    !unit ||
    !['USD', 'CNY'].includes(unit.currency) ||
    typeof unit.quotaPerUnit !== 'number' ||
    !Number.isFinite(unit.quotaPerUnit) ||
    unit.quotaPerUnit < 1e-9 ||
    unit.quotaPerUnit > 1e15
  )
    throw new Error('请选择 USD 或 CNY，并填写大于 0 的有效 quota 换算比例。');
  return { currency: unit.currency, quotaPerUnit: unit.quotaPerUnit };
}

export function balanceOverview(sites: Site[], accounts: Account[], now = Date.now()) {
  const realSites = sites.filter((s) => s.kind !== 'demo');
  const siteIds = new Set(realSites.map((s) => s.id));
  const active = accounts.filter((a) => !a.archivedAt && siteIds.has(a.siteId));
  const totals = new Map<
    'USD' | 'CNY',
    { currency: 'USD' | 'CNY'; amount: number; accounts: number }
  >();
  const rows = realSites.flatMap((site) => {
    const members = active.filter((a) => a.siteId === site.id);
    if (!members.length) return [];
    const known = members.filter((a) => balanceFreshness(a, now) !== 'missing');
    let unit: BalanceUnit | undefined;
    try {
      unit = validateBalanceUnit(site.balanceUnit ?? null);
    } catch {
      /* Invalid legacy unit settings stay unconverted. */
    }
    const sum = known.reduce((n, a) => n + a.quota!, 0);
    const amount = sum / (unit?.quotaPerUnit ?? 1);
    const finite = Number.isFinite(amount);
    if (unit && finite && known.length) {
      const total = totals.get(unit.currency) ?? {
        currency: unit.currency,
        amount: 0,
        accounts: 0,
      };
      total.amount += amount;
      total.accounts += known.length;
      totals.set(unit.currency, total);
    }
    return [
      {
        site,
        accounts: members.length,
        known: known.length,
        stale: known.filter((a) => balanceFreshness(a, now) === 'stale').length,
        missing: members.length - known.length,
        unit,
        amount: finite && known.length ? amount : undefined,
        oldestAt: known.map((a) => a.balanceUpdatedAt!).sort()[0],
      },
    ];
  });
  const missing = active.filter((a) => balanceFreshness(a, now) === 'missing').length;
  const stale = active.filter((a) => balanceFreshness(a, now) === 'stale').length;
  const known = active.length - missing;
  const amounts = [...totals.values()].filter((total) => Number.isFinite(total.amount));
  return {
    rows,
    totals: amounts,
    accounts: active.length,
    sites: rows.length,
    known,
    missing,
    stale,
    converted: amounts.reduce((n, total) => n + total.accounts, 0),
    oldestAt: rows
      .map((r) => r.oldestAt)
      .filter((v): v is string => Boolean(v))
      .sort()[0],
  };
}

export async function refreshBalances(
  repo: Repository,
  ids: string[],
  read: (account: Account) => Promise<number>,
  now: () => Date = () => new Date(),
  changed: () => void = () => {},
  options: { signal?: AbortSignal; progress?: (progress: BalanceRefreshProgress) => void } = {},
): Promise<BalanceRefreshSummary> {
  const selected = new Set(ids);
  const targets = repo.state.accounts.filter(
    (a) =>
      selected.has(a.id) &&
      !a.archivedAt &&
      repo.state.sites?.some((s) => s.id === a.siteId && s.kind !== 'demo'),
  );
  const summary: BalanceRefreshSummary = { updated: 0, failed: 0, skipped: 0 };
  let completed = 0;
  options.progress?.({ total: targets.length, completed });
  for (const a of targets) {
    if (options.signal?.aborted) {
      summary.remaining = targets.length - completed;
      break;
    }
    options.progress?.({ total: targets.length, completed, currentAccountId: a.id });
    const site = repo.state.sites?.find((s) => s.id === a.siteId);
    if (!site || site.kind === 'demo') continue;
    const previous = {
      quota: a.quota,
      balanceUpdatedAt: a.balanceUpdatedAt,
      balanceRefresh: a.balanceRefresh,
    };
    if (site.kind === 'manual' || !a.remoteUserId || a.needsBinding) {
      a.balanceRefresh = {
        at: now().toISOString(),
        status: 'skipped',
        message:
          site.kind === 'manual'
            ? '本站余额接口尚未适配，请在原站查看。'
            : '请先登录并核验绑定账号，再刷新余额。',
      };
      summary.skipped++;
    } else {
      try {
        const quota = await read(a);
        if (typeof quota !== 'number' || !Number.isFinite(quota))
          throw new Error('站点未提供有效余额。');
        recordQuota(a, quota, now());
        summary.updated++;
      } catch (error) {
        a.balanceRefresh = {
          at: now().toISOString(),
          status: 'error',
          message:
            error instanceof Error
              ? error.message.slice(0, 240)
              : '余额读取失败，请检查登录与网络。',
        };
        summary.failed++;
      }
    }
    try {
      repo.save();
    } catch {
      Object.assign(a, previous);
      throw new Error('余额结果保存失败，请检查磁盘后重试；旧余额已保留。');
    }
    changed();
    completed++;
    options.progress?.({ total: targets.length, completed });
  }
  return summary;
}
