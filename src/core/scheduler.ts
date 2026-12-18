import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { applyOutcome, dayKey, finalizeHealth, health, streak } from './health.ts';
import { allRealSites, inBatchScope } from './batch-scope.ts';
import { checkinUnavailable } from './checkin-method.ts';
import { dailyTimeReached, minSiteGapSeconds, maxSiteGapSeconds } from './schedule-time.ts';
import { chatflowsSite, isChatflowsSite } from './chatflows.ts';
import type {
  Account,
  Adapter,
  Batch,
  BatchItem,
  BatchMode,
  CheckinSkip,
  Phase,
  Repository,
  Outcome,
} from './types.ts';

const phases: Phase[] = ['healthy', 'new', 'recent', 'quarantined'];
const scheduledGap = () => randomInt(minSiteGapSeconds, maxSiteGapSeconds + 1) * 1000;
const waitForGap = (ms: number, signal: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal });
export class Scheduler {
  busy = false;
  completion: Promise<void> = Promise.resolve();
  onBatchCompleted?: (batch: Batch) => void;
  repo: Repository;
  adapter: Adapter;
  changed: () => void;
  now: () => Date;
  private scheduledStop?: AbortController;
  // A pause wakes the delay while operations that already started finish.
  private scheduledWake?: AbortController;
  private wait: typeof waitForGap;
  constructor(
    repo: Repository,
    adapter: Adapter,
    changed: () => void = () => {},
    now: () => Date = () => new Date(),
    wait = waitForGap,
  ) {
    this.repo = repo;
    this.adapter = adapter;
    this.changed = changed;
    this.now = now;
    this.wait = wait;
  }
  persist(): void {
    this.repo.save();
    this.changed();
  }
  timezone(a: Account): string {
    return this.repo.state.sites?.find((site) => site.id === a.siteId)?.timezone ?? 'Asia/Shanghai';
  }
  today(a: Account): string {
    return dayKey(this.now(), this.timezone(a));
  }
  start(mode: BatchMode, ids: string[] = [], scope?: string): string {
    if (this.busy) throw new Error('已有批次正在执行，请等待完成后再补签。');
    for (const a of this.repo.state.accounts)
      finalizeHealth(a, this.today(a), this.repo.state.settings.failureThreshold);
    const sites = this.repo.state.sites?.filter((site) => inBatchScope(site, scope));
    const siteIds = new Set(sites?.map((site) => site.id));
    const candidates = this.repo.state.accounts.filter(
      (a) =>
        !a.archivedAt &&
        (scope === undefined || siteIds.has(a.siteId)) &&
        (mode !== 'selected' || ids.includes(a.id)) &&
        (mode !== 'healthy' || health(a) === 'healthy'),
    );
    candidates.sort(
      (a, b) => streak(b, this.today(b), 'success') - streak(a, this.today(a), 'success'),
    );
    const accounts = new Map(candidates.map((a) => [a.id, a]));
    let items: BatchItem[] = candidates.map((a) => {
      const skip = this.skipReason(a, mode === 'scheduled');
      return this.makeItem(a, skip);
    });
    if (mode === 'all') {
      const identities = new Map<string, BatchItem[]>();
      // Choose the next identity by its highest-priority account, then finish its sites in phase order.
      for (const phase of phases) {
        for (const item of items.filter((i) => i.phase === phase && i.status === 'queued')) {
          const id = accounts.get(item.accountId)!.identityId;
          const group = identities.get(id);
          if (group) group.push(item);
          else identities.set(id, [item]);
        }
      }
      items = [...identities.values()].flat().concat(items.filter((i) => i.status === 'skipped'));
    }
    const batch: Batch = {
      id: randomUUID(),
      mode,
      scope: scope ?? 'all',
      status: 'running',
      phase: null,
      createdAt: this.now().toISOString(),
      items,
      ...(mode === 'scheduled' ? { siteReadyAt: {} } : {}),
    };
    this.repo.state.batches.push(batch);
    try {
      this.launch(batch, accounts);
    } catch (error) {
      this.repo.state.batches = this.repo.state.batches.filter((entry) => entry.id !== batch.id);
      throw error;
    }
    return batch.id;
  }
  private launch(batch: Batch, accounts: Map<string, Account>): void {
    const previousStatus = batch.status;
    const previousFinishedAt = batch.finishedAt;
    this.busy = true;
    batch.status = 'running';
    delete batch.finishedAt;
    this.scheduledStop = batch.mode === 'scheduled' ? new AbortController() : undefined;
    this.scheduledWake = this.scheduledStop && new AbortController();
    try {
      this.persist();
    } catch (error) {
      this.busy = false;
      this.scheduledStop?.abort();
      this.scheduledWake?.abort();
      this.scheduledStop = undefined;
      this.scheduledWake = undefined;
      batch.status = previousStatus;
      batch.finishedAt = previousFinishedAt;
      throw error;
    }
    this.completion = this.run(batch, accounts)
      .catch(() => {
        batch.status = 'interrupted';
        for (const item of batch.items) {
          if (item.status === 'queued') {
            item.status = 'skipped';
            item.message = '批次中断，尚未执行';
          }
          if (item.status === 'running') {
            item.status = 'unknown';
            item.message = '执行中断，先核实状态';
            const a = this.repo.state.accounts.find((a) => a.id === item.accountId)!;
            applyOutcome(
              a,
              { status: 'unknown', message: item.message },
              this.now(),
              this.timezone(a),
            );
          }
        }
      })
      .finally(() => {
        this.busy = false;
        this.scheduledStop = undefined;
        this.scheduledWake = undefined;
        delete batch.nextStartAt;
        batch.finishedAt = this.now().toISOString();
        this.persist();
        if (batch.status === 'done') this.onBatchCompleted?.(batch);
      });
  }
  private makeItem(a: Account, skip: CheckinSkip | null): BatchItem {
    const healthStatus = health(a);
    const phase = phases.includes(healthStatus as Phase) ? (healthStatus as Phase) : 'quarantined';
    return {
      accountId: a.id,
      phase,
      status: skip ? 'skipped' : 'queued',
      message: skip?.message ?? '等待执行',
      skipReason: skip?.reason,
    };
  }
  skipReason(a: Account, scheduled = false): CheckinSkip | null {
    if (a.archivedAt) return { reason: 'archived', message: '账号已归档' };
    if (!a.enabled) return { reason: 'paused', message: '用户已暂停' };
    const today = this.today(a);
    const cycle = a.history.find((c) => c.key === today);
    const outcome = cycle?.outcome;
    if (outcome === 'success') return { reason: 'completed', message: '本周期已签到' };
    const site = this.repo.state.sites?.find((site) => site.id === a.siteId);
    if (isChatflowsSite(site)) return { reason: 'site-page', message: chatflowsSite.note };
    if (a.needsBinding) return { reason: 'login', message: '请先登录并核验绑定账号' };
    if (a.block === 'uncertain' || outcome === 'unknown')
      return { reason: 'uncertain', message: '先核实签到状态' };
    if (a.checkin?.method === 'refresh' && a.lastRefreshDay === today)
      return { reason: 'refreshed', message: '本周期已完成页面刷新' };
    if (scheduled && a.manualOnly) return { reason: 'manual-only', message: '此账号仅手动签到' };
    if (scheduled && cycle?.manualCheck === 'unchecked')
      return { reason: 'manual-only', message: '原站已核实为未签到，留待手动补签' };
    if (scheduled && a.quarantined)
      return { reason: 'quarantined', message: '连续失败，留待手动处理' };
    if (a.block === 'verification')
      return { reason: 'verification', message: '请在身份窗口完成网站验证，再核验绑定' };
    if (a.block === 'identity')
      return { reason: 'identity', message: '请在身份窗口切回已绑定的账号，再核验绑定' };
    const kind = site?.kind;
    const unavailable = checkinUnavailable(a, kind);
    if (unavailable || a.block === 'unsupported')
      return { reason: 'method', message: unavailable ?? '请在账号详情检查签到方式' };
    if (a.block === 'login' || (!a.remoteUserId && kind !== 'manual'))
      return { reason: 'login', message: '请先登录并核验绑定账号' };
    if (a.retryAt && new Date(a.retryAt) > this.now())
      return { reason: 'cooldown', message: '站点冷却中，稍后再试' };
    const windowIssue = this.adapter.windowIssue?.(a);
    return windowIssue ? { reason: 'window', message: windowIssue } : null;
  }
  isScheduledPaused(day = dayKey(this.now())): boolean {
    return this.repo.state.scheduledPausedDay === day;
  }
  setScheduledPaused(paused: boolean, expectedDay: string): void {
    const today = dayKey(this.now());
    const state = this.repo.state;
    if (expectedDay !== today) throw new Error('北京时间日期已更新，请重试。');
    if (!state.settings.scheduled) throw new Error('请先启用每日签到。');
    if (paused === this.isScheduledPaused(today)) return;
    if (!paused && this.busy) throw new Error('请等待当前操作完成后再恢复今日计划。');

    const previous = state.scheduledPausedDay;
    if (paused) state.scheduledPausedDay = today;
    else delete state.scheduledPausedDay;
    try {
      this.repo.save();
    } catch {
      state.scheduledPausedDay = previous;
      throw new Error('今日计划状态保存失败，请检查磁盘后重试。');
    }
    if (paused) this.scheduledWake?.abort();
    this.changed();
    if (!paused) this.tick();
  }
  stopScheduled(): void {
    this.scheduledStop?.abort();
    this.scheduledWake?.abort();
  }
  private async run(batch: Batch, accounts: Map<string, Account>): Promise<void> {
    if (batch.mode === 'all') {
      for (const item of batch.items) {
        if (item.status !== 'queued') continue;
        batch.phase = item.phase;
        await this.executeItem(accounts.get(item.accountId)!, item);
      }
    } else {
      await this.runPhases(batch, accounts);
    }
    if (batch.status === 'running') batch.status = 'done';
    batch.phase = null;
  }
  private async runPhases(batch: Batch, accounts: Map<string, Account>): Promise<void> {
    const signal = this.scheduledStop?.signal;
    const wake = this.scheduledWake?.signal;
    const planDay = dayKey(new Date(batch.createdAt));
    const nextAt = batch.siteReadyAt;
    const running = new Set<Promise<void>>();
    const siteCounts = new Map<string, number>();
    const identities = new Set<string>();
    for (const phase of phases) {
      const queue = batch.items.filter((i) => i.phase === phase && i.status === 'queued');
      while (queue.length || running.size) {
        const now = this.now();
        const sameDay = !signal || dayKey(now) === planDay;
        const paused = this.isScheduledPaused(planDay);
        if (
          signal &&
          (signal.aborted ||
            paused ||
            !sameDay ||
            !dailyTimeReached(now, this.repo.state.settings.runAt))
        ) {
          await Promise.all(running);
          const waiting = batch.items.filter((item) => item.status === 'queued');
          const planExpired = dayKey(this.now()) !== planDay;
          for (const item of waiting) {
            if (planExpired) item.status = 'skipped';
            item.message = planExpired
              ? '前一天的执行时段已结束，尚未执行'
              : paused
                ? '今日计划已暂停，等待手动恢复'
                : '本次计划暂停，等待当天恢复';
          }
          if (waiting.length || !paused) batch.status = 'interrupted';
          return;
        }
        const index =
          running.size < 3
            ? queue.findIndex((item) => {
                const a = accounts.get(item.accountId)!;
                return (
                  !identities.has(a.identityId) &&
                  (siteCounts.get(a.siteId) ?? 0) < (signal ? 1 : 2) &&
                  (nextAt?.[a.siteId] ?? 0) <= now.getTime()
                );
              })
            : -1;
        if (index >= 0) {
          const item = queue.splice(index, 1)[0];
          const a = accounts.get(item.accountId)!;
          delete batch.nextStartAt;
          batch.phase = phase;
          siteCounts.set(a.siteId, (siteCounts.get(a.siteId) ?? 0) + 1);
          identities.add(a.identityId);
          const task = this.executeItem(a, item, nextAt).finally(() => {
            siteCounts.set(a.siteId, siteCounts.get(a.siteId)! - 1);
            identities.delete(a.identityId);
            running.delete(task);
          });
          running.add(task);
        } else if (running.size) {
          await Promise.race(running);
        } else {
          const earliest = Math.min(
            ...queue.map((item) => nextAt![accounts.get(item.accountId)!.siteId]),
          );
          batch.nextStartAt = new Date(earliest).toISOString();
          batch.phase = phase;
          this.persist();
          const midnight = Date.parse(planDay + 'T00:00:00+08:00') + 86400000;
          try {
            await this.wait(Math.min(earliest, midnight) - now.getTime(), wake!);
          } catch (error) {
            if (!wake?.aborted) throw error;
          }
        }
      }
    }
  }
  async executeItem(
    a: Account,
    item: BatchItem,
    siteReadyAt?: Record<string, number>,
  ): Promise<void> {
    const skip = this.skipReason(a, Boolean(siteReadyAt));
    if (skip) {
      item.status = 'skipped';
      item.message = skip.message;
      item.skipReason = skip.reason;
      this.persist();
      return;
    }
    item.status = 'running';
    item.startedAt = this.now().toISOString();
    item.message = '核验身份与签到状态';
    this.persist();
    let outcome: Outcome;
    try {
      outcome = await this.adapter.execute(a, this.scheduledStop?.signal);
    } catch {
      outcome = { status: 'unknown', message: '执行中断，先核实签到状态' };
    }
    const finished = this.now();
    applyOutcome(a, outcome, finished, this.timezone(a));
    item.status = outcome.status;
    item.message = outcome.message;
    item.finishedAt = finished.toISOString();
    if (siteReadyAt) {
      siteReadyAt[a.siteId] = Math.max(
        finished.getTime() + scheduledGap(),
        Date.parse(outcome.retryAt ?? '') || 0,
      );
    }
    this.persist();
  }
  verify(id: string): Promise<void> {
    if (this.busy) return Promise.reject(new Error('请等待当前批次完成后核实状态。'));
    const a = this.repo.state.accounts.find((a) => a.id === id);
    if (!a) return Promise.reject(new Error('账号不存在'));
    if (a.archivedAt) return Promise.reject(new Error('请先恢复已归档账号'));
    this.busy = true;
    this.changed();
    const operation = this.adapter
      .verify(a)
      .then((outcome) => {
        if (outcome) applyOutcome(a, outcome, this.now(), this.timezone(a));
        else {
          a.block = null;
          a.retryAt = null;
          a.message = '身份已核验，本周期尚未签到';
          a.history = a.history.map((c) =>
            c.key === this.today(a) && c.outcome === 'unknown'
              ? { ...c, outcome: 'missed' as const }
              : c,
          );
        }
      })
      .finally(() => {
        this.busy = false;
        this.persist();
      });
    // Shutdown must await a readback as well as a mutation batch.
    this.completion = operation.catch(() => {});
    return operation;
  }
  tick(): void {
    const { settings } = this.repo.state;
    const now = this.now();
    const today = dayKey(now);
    for (const a of this.repo.state.accounts)
      finalizeHealth(a, this.today(a), settings.failureThreshold);
    if (!settings.scheduled || this.busy || this.isScheduledPaused(today)) return;
    if (!dailyTimeReached(now, settings.runAt)) return;
    if (this.repo.state.lastScheduledDay === today) {
      const batch = this.repo.state.batches.findLast(
        (b) => b.mode === 'scheduled' && b.siteReadyAt && dayKey(new Date(b.createdAt)) === today,
      );
      if (batch) this.continueScheduled(batch);
      return;
    }
    const previousDay = this.repo.state.lastScheduledDay;
    this.repo.state.lastScheduledDay = today;
    try {
      this.start('scheduled', [], allRealSites);
    } catch (error) {
      this.repo.state.lastScheduledDay = previousDay;
      throw error;
    }
  }
  private continueScheduled(batch: Batch): void {
    const accounts = new Map(this.repo.state.accounts.map((a) => [a.id, a]));
    const items = new Map(batch.items.map((item) => [item.accountId, item]));
    const hadQueued = batch.items.some((item) => item.status === 'queued');
    const siteIds = new Set(
      this.repo.state.sites
        ?.filter((site) => inBatchScope(site, allRealSites))
        .map((site) => site.id),
    );
    let changed = false;
    for (const a of accounts.values()) {
      if (!siteIds.has(a.siteId)) continue;
      const item = items.get(a.id);
      if (item && (item.startedAt || (item.status !== 'skipped' && item.status !== 'queued')))
        continue;
      const skip = this.skipReason(a, true);
      if (item) {
        const next = this.makeItem(a, skip);
        if (
          next.status === item.status &&
          next.message === item.message &&
          next.phase === item.phase &&
          next.skipReason === item.skipReason
        )
          continue;
        Object.assign(item, next);
      } else {
        if (skip) continue;
        batch.items.push(this.makeItem(a, null));
      }
      changed = true;
    }
    if (hadQueued || batch.items.some((item) => item.status === 'queued')) {
      this.repo.state.batches = this.repo.state.batches.filter((entry) => entry.id !== batch.id);
      this.repo.state.batches.push(batch);
      this.launch(batch, accounts);
    } else if (changed) this.persist();
  }
}
