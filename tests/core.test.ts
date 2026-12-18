import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  applyOutcome,
  canRecordManualCheckin,
  dayKey,
  finalizeHealth,
  health,
  recordManualCheckin,
  shiftDay,
  streak,
  view,
} from '../src/core/health.ts';
import { seedState } from '../src/core/seed.ts';
import { Scheduler } from '../src/core/scheduler.ts';
import { allRealSites } from '../src/core/batch-scope.ts';
import { SqliteRepository } from '../src/core/store.ts';
import type { Account, Adapter, Outcome, Repository } from '../src/core/types.ts';

const now = new Date('2026-11-30T04:00:00Z');
const success: Outcome = { status: 'success', message: 'confirmed' };
const failure: Outcome = { status: 'failed', message: 'rejected' };
function repo(): Repository {
  return { state: seedState(now), save() {} };
}
function adapter(execute: (a: Account) => Promise<Outcome>): Adapter {
  return { execute, verify: async () => null };
}
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('site timezone determines calendar day, not host timezone', () => {
  assert.equal(dayKey(new Date('2026-11-29T16:00:00Z')), '2026-11-30');
  assert.equal(shiftDay('2026-03-01', -1), '2026-02-28');
});
test('five failures in a day count once; same-day recovery resets failure streak', () => {
  const a = repo().state.accounts[4];
  for (let i = 0; i < 5; i++) applyOutcome(a, failure, now);
  assert.equal(a.history.length, 1);
  assert.equal(streak(a, dayKey(now), 'failed'), 1);
  applyOutcome(a, success, now);
  assert.equal(a.history.length, 1);
  assert.equal(streak(a, dayKey(now), 'failed'), 0);
  assert.equal(health(a), 'healthy');
});
test('quarantine counts closed consecutive windows, missing days break streak', () => {
  const a = repo().state.accounts[3];
  a.quarantined = false;
  finalizeHealth(a, dayKey(now), 3);
  assert.equal(a.quarantined, true);
  a.quarantined = false;
  a.history = a.history.filter((c) => c.key !== '2026-11-28');
  finalizeHealth(a, dayKey(now), 3);
  assert.equal(a.quarantined, false);
});
test('recovery persists and user pause is not overridden', () => {
  const a = repo().state.accounts[3];
  a.enabled = false;
  applyOutcome(a, success, now);
  finalizeHealth(a, dayKey(now), 3);
  assert.equal(a.quarantined, false);
  assert.equal(health(a), 'paused');
  assert.equal(view(a, dayKey(now)).failureStreak, 0);
});
test('late failure cannot overwrite confirmed success', () => {
  const a = repo().state.accounts[0];
  applyOutcome(a, success, now);
  applyOutcome(a, failure, now);
  assert.equal(view(a, dayKey(now)).today, 'success');
});
test('deferred, blocked, and unknown results do not count as definite failures', () => {
  const a = repo().state.accounts[4];
  applyOutcome(a, { status: 'deferred', message: 'network' }, now);
  applyOutcome(a, { status: 'blocked', block: 'login', message: 'login' }, now);
  assert.equal(a.history.length, 0);
  applyOutcome(a, { status: 'unknown', message: 'uncertain' }, now);
  assert.equal(streak(a, dayKey(now), 'failed'), 0);
  assert.equal(a.block, 'uncertain');
  applyOutcome(a, { status: 'blocked', block: 'login', message: 'session expired' }, now);
  assert.equal(a.block, 'uncertain');
});
test('all batch finishes healthy phase before abnormal; new healthy failure is not retried', async () => {
  const r = repo();
  const events: string[] = [];
  const calls: string[] = [];
  const s = new Scheduler(
    r,
    adapter(async (a) => {
      calls.push(a.id);
      events.push(`start:${a.id}`);
      await delay(a.id === 'alice' ? 35 : 5);
      events.push(`end:${a.id}`);
      return a.id === 'alice' ? failure : success;
    }),
    () => {},
    () => now,
  );
  s.start('all');
  await s.completion;
  assert.ok(events.indexOf('start:erin') > events.indexOf('end:alice'));
  assert.ok(events.indexOf('start:carol') > events.indexOf('end:bob'));
  assert.equal(calls.filter((id) => id === 'alice').length, 1);
  assert.equal(calls.includes('frank'), false);
  assert.equal(r.state.batches.at(-1)!.status, 'done');
});
test('healthy-only excludes recent, quarantined, new and blocked accounts', async () => {
  const r = repo();
  const calls: string[] = [];
  const s = new Scheduler(
    r,
    adapter(async (a) => {
      calls.push(a.id);
      return success;
    }),
    () => {},
    () => now,
  );
  s.start('healthy');
  await s.completion;
  assert.deepEqual(calls, ['alice', 'bob']);
});
test('healthy-only concurrency respects site and identity caps and rejects overlapping batches', async () => {
  const r = repo();
  r.state.accounts = Array.from({ length: 6 }, (_, i) => ({
    ...structuredClone(r.state.accounts[0]),
    id: `a${i}`,
    identityId: i < 2 ? 'shared' : `identity${i}`,
  }));
  let running = 0;
  let max = 0;
  const active = new Set<string>();
  const s = new Scheduler(
    r,
    adapter(async (a) => {
      assert.equal(active.has(a.identityId), false);
      active.add(a.identityId);
      running++;
      max = Math.max(max, running);
      await delay(10);
      running--;
      active.delete(a.identityId);
      return success;
    }),
    () => {},
    () => now,
  );
  s.start('healthy');
  assert.throws(() => s.start('all'), /已有批次/);
  await s.completion;
  assert.equal(max, 2);
});
test('a failed batch save rolls back the launch and leaves the scheduler retryable', async () => {
  const state = seedState(now);
  let saves = 0;
  let submissions = 0;
  const r: Repository = {
    state,
    save() {
      saves++;
      if (saves === 1) throw new Error('injected save failure');
    },
  };
  const s = new Scheduler(
    r,
    adapter(async () => {
      submissions++;
      return success;
    }),
    () => {},
    () => now,
  );

  assert.throws(() => s.start('selected', ['alice']), /injected save failure/);
  assert.equal(s.busy, false);
  assert.equal(r.state.batches.length, 0);

  s.start('selected', ['alice']);
  await s.completion;
  assert.equal(submissions, 1);
  assert.equal(r.state.batches.at(-1)?.status, 'done');
});
test('a failed initial scheduled save can retry on the next tick', async () => {
  const r = repo();
  r.state.settings.scheduled = true;
  r.state.accounts = [{ ...r.state.accounts[0], siteId: 'anyrouter' }];
  let fail = true;
  let submissions = 0;
  r.save = () => {
    if (fail) throw new Error('injected scheduled save failure');
  };
  const s = new Scheduler(
    r,
    adapter(async () => {
      submissions++;
      return success;
    }),
    () => {},
    () => new Date('2026-11-30T05:00:00Z'),
  );
  assert.throws(() => s.tick(), /injected scheduled save failure/);
  assert.equal(r.state.lastScheduledDay, null);
  assert.equal(s.busy, false);
  assert.equal(r.state.batches.length, 0);
  fail = false;
  s.tick();
  await s.completion;
  assert.equal(submissions, 1);
  assert.equal(r.state.batches.length, 1);
  assert.equal(r.state.batches[0].status, 'done');
});
test('a failed scheduled resume preserves its batch and does not replay completed items', async () => {
  const r = repo();
  r.state.settings.scheduled = true;
  r.state.accounts = r.state.accounts.slice(0, 2).map((a, i) => ({
    ...a,
    siteId: 'anyrouter',
    enabled: i === 0,
  }));
  const calls: string[] = [];
  let clock = Date.parse('2026-11-30T05:00:00Z');
  const s = new Scheduler(
    r,
    adapter(async (a) => {
      calls.push(a.id);
      return success;
    }),
    () => {},
    () => new Date(clock),
    async (ms) => {
      clock += ms;
    },
  );
  s.tick();
  await s.completion;
  const batch = r.state.batches[0];
  r.state.accounts[1].enabled = true;
  r.save = () => {
    throw new Error('injected resume save failure');
  };
  assert.throws(() => s.tick(), /injected resume save failure/);
  assert.equal(s.busy, false);
  assert.equal(r.state.batches[0], batch);
  assert.equal(batch.status, 'done');
  r.save = () => {};
  s.tick();
  await s.completion;
  assert.deepEqual(calls, ['alice', 'bob']);
  assert.equal(r.state.batches.length, 1);
  assert.equal(r.state.batches[0].id, batch.id);
});
test('manual selected retry skips success, paused, and uncertain items', async () => {
  const r = repo();
  const calls: string[] = [];
  applyOutcome(r.state.accounts[0], success, now);
  r.state.accounts[1].enabled = false;
  r.state.accounts[2].block = 'uncertain';
  const s = new Scheduler(
    r,
    adapter(async (a) => {
      calls.push(a.id);
      return success;
    }),
    () => {},
    () => now,
  );
  s.start('selected', ['alice', 'bob', 'carol', 'dora']);
  await s.completion;
  assert.deepEqual(calls, ['dora']);
  assert.equal(r.state.accounts[3].quarantined, false);
});
test('unknown outcome must be reconciled before retry; negative readback is not a false failure', async () => {
  const r = repo();
  const a = r.state.accounts[0];
  let calls = 0;
  const s = new Scheduler(
    r,
    adapter(async () => {
      calls++;
      return { status: 'unknown', message: 'timeout' };
    }),
    () => {},
    () => now,
  );
  s.start('selected', ['alice']);
  await s.completion;
  s.start('selected', ['alice']);
  await s.completion;
  assert.equal(calls, 1);
  await s.verify(a.id);
  assert.equal(a.block, null);
  assert.equal(streak(a, dayKey(now), 'failed'), 0);
});
test('manual confirmation can resolve an older unknown result without changing account pause or past cycles', () => {
  const a = repo().state.accounts[0];
  const now = new Date('2026-12-01T15:30:00Z');
  const cycle = dayKey(now, 'Asia/Tokyo');
  a.siteId = 'anyrouter';
  a.enabled = false;
  a.block = 'uncertain';
  a.history = [{ key: shiftDay(cycle, -1), at: now.toISOString(), outcome: 'unknown' }];
  const past = structuredClone(a.history[0]);
  assert.equal(canRecordManualCheckin(a, cycle, true), false);
  assert.equal(canRecordManualCheckin(a, cycle, false), true);
  recordManualCheckin(a, cycle, 'checked', now);
  assert.equal(a.block, null);
  assert.equal(a.enabled, false);
  assert.deepEqual(a.history[0], past);
  assert.equal(view(a, cycle).today, 'success');
  assert.equal(view(a, cycle).todayManualCheck, 'checked');
  assert.throws(() => recordManualCheckin(a, cycle, 'unchecked', now), /没有需要核实/);
});
test('recording a negative result retains cooldown and leaves retries manual for the site day', async () => {
  const r = repo();
  const a = r.state.accounts[0];
  a.siteId = 'anyrouter';
  let clock = now;
  let calls = 0;
  const s = new Scheduler(
    r,
    adapter(async () => {
      calls++;
      return success;
    }),
    () => {},
    () => clock,
  );
  applyOutcome(a, { status: 'unknown', message: '站点响应不完整' }, clock);
  a.retryAt = new Date(clock.getTime() + 60000).toISOString();
  const today = s.today(a);
  recordManualCheckin(a, today, 'unchecked', clock);
  assert.equal(view(a, today).today, 'pending');
  assert.equal(streak(a, today, 'failed'), 0);
  assert.equal(s.skipReason(a)?.reason, 'cooldown');
  assert.equal(s.skipReason(a, true)?.reason, 'manual-only');
  clock = new Date(now.getTime() + 60000);
  assert.equal(s.skipReason(a), null);
  clock = new Date(now.getTime() + 86400000);
  assert.equal(s.skipReason(a, true), null);
  clock = new Date(now.getTime() + 60000);
  s.start('selected', [a.id], a.siteId);
  await s.completion;
  assert.equal(calls, 1);
  assert.equal(view(a, today).today, 'success');
  assert.equal(view(a, today).todayManualCheck, undefined);
});
test('one site account failure does not affect another binding of the same identity', async () => {
  const r = repo();
  r.state.accounts[1].identityId = r.state.accounts[0].identityId;
  r.state.accounts[1].siteId = 'another-site';
  const s = new Scheduler(
    r,
    adapter(async (a) => (a.id === 'alice' ? failure : success)),
    () => {},
    () => now,
  );
  s.start('all');
  await s.completion;
  assert.equal(health(r.state.accounts[0]), 'recent');
  assert.equal(health(r.state.accounts[1]), 'healthy');
});
test('completion also waits for verification before the store can close', async () => {
  const r = repo();
  let finished = false;
  const s = new Scheduler(
    r,
    {
      execute: async () => success,
      verify: async () => {
        await delay(20);
        finished = true;
        return success;
      },
    },
    () => {},
    () => now,
  );
  const verification = s.verify('alice');
  assert.equal(s.busy, true);
  await s.completion;
  assert.equal(finished, true);
  assert.equal(s.busy, false);
  assert.equal(view(r.state.accounts[0], dayKey(now)).today, 'success');
  await verification;
});
test('startup schedule catches up once per day and excludes quarantined accounts', async () => {
  const r = repo();
  const real = r.state.accounts.map((a, i) => ({
    ...structuredClone(a),
    id: a.id + '-real',
    siteId: i % 2 ? 'anyrouter' : 'superapi',
  }));
  r.state.accounts.push(...real);
  const calls: string[] = [];
  r.state.settings.scheduled = true;
  let clock = Date.parse('2026-11-30T03:59:59Z');
  const gaps: number[] = [];
  const s = new Scheduler(
    r,
    adapter(async (a) => {
      calls.push(a.id);
      return success;
    }),
    () => {},
    () => new Date(clock),
    async (ms) => {
      gaps.push(ms);
      clock += ms;
    },
  );
  s.tick();
  assert.equal(r.state.batches.length, 0);
  clock = Date.parse('2026-11-30T04:04:59Z');
  s.tick();
  assert.equal(r.state.batches.length, 0);
  clock += 1000;
  s.tick();
  await s.completion;
  s.tick();
  await s.completion;
  assert.deepEqual(calls.sort(), ['alice-real', 'bob-real', 'carol-real', 'erin-real']);
  assert.equal(r.state.batches.length, 1);
  assert.equal(r.state.batches[0].scope, allRealSites);
  assert.ok(gaps.length > 0);
});
test('manual all completes every site of an identity before switching, at any time of day', async () => {
  const r = repo();
  const a = r.state.accounts;
  r.state.accounts = [
    { ...structuredClone(a[0]), id: 'work-A', identityId: 'work', siteId: 'anyrouter' },
    { ...structuredClone(a[1]), id: 'finance-A', identityId: 'finance', siteId: 'anyrouter' },
    { ...structuredClone(a[3]), id: 'work-B', identityId: 'work', siteId: 'superapi' },
    { ...structuredClone(a[4]), id: 'finance-B', identityId: 'finance', siteId: 'superapi' },
  ];
  const events: string[] = [];
  const clock = () => new Date('2026-11-30T02:00:00Z');
  const s = new Scheduler(
    r,
    adapter(async (account) => {
      events.push('start ' + account.id);
      await delay(1);
      events.push('end ' + account.id);
      return account.id === 'work-A' ? failure : success;
    }),
    () => {},
    clock,
    async () => {
      throw new Error('manual run should start immediately');
    },
  );
  s.start('all', [], allRealSites);
  await s.completion;
  const ids = ['work-A', 'work-B', 'finance-A', 'finance-B'];
  assert.deepEqual(
    events,
    ids.flatMap((id) => ['start ' + id, 'end ' + id]),
  );
  assert.deepEqual(
    r.state.batches[0].items.map((i) => i.accountId),
    ids,
  );
  assert.equal(r.state.batches[0].status, 'done');
});
test('automatic site gaps start after completion, cross phases and honor a longer server cooldown', async () => {
  const r = repo();
  const a = r.state.accounts;
  r.state.accounts = [
    { ...structuredClone(a[0]), id: 'A1', identityId: 'work', siteId: 'anyrouter' },
    { ...structuredClone(a[1]), id: 'A2', identityId: 'finance', siteId: 'anyrouter' },
    { ...structuredClone(a[1]), id: 'B1', identityId: 'normal', siteId: 'superapi' },
    { ...structuredClone(a[4]), id: 'A3', identityId: 'other', siteId: 'anyrouter' },
  ];
  let clock = Date.parse('2026-11-30T05:00:00Z');
  const waits: number[] = [];
  const s = new Scheduler(
    r,
    adapter(async (a) => {
      await delay(1);
      return a.id === 'A2'
        ? {
            status: 'deferred',
            message: '站点冷却',
            retryAt: new Date(clock + 300000).toISOString(),
          }
        : success;
    }),
    () => {},
    () => new Date(clock),
    async (ms) => {
      waits.push(ms);
      clock += ms;
    },
  );
  r.state.settings.scheduled = true;
  s.tick();
  await s.completion;
  const batch = r.state.batches[0];
  assert.equal(batch.status, 'done');
  const items = new Map(batch.items.map((i) => [i.accountId, i]));
  const gap = Date.parse(items.get('A2')!.startedAt!) - Date.parse(items.get('A1')!.finishedAt!);
  assert.equal(items.get('B1')!.startedAt, items.get('A1')!.startedAt);
  assert.ok(gap >= 60000 && gap <= 180000);
  assert.deepEqual(waits, [gap, 300000]);
  assert.equal(
    Date.parse(items.get('A3')!.startedAt!) - Date.parse(items.get('A2')!.finishedAt!),
    300000,
  );
});
test('a late automatic run stops at Beijing midnight and can start a new afternoon plan', async () => {
  const r = repo();
  r.state.accounts = r.state.accounts.slice(0, 2).map((a) => ({ ...a, siteId: 'anyrouter' }));
  let clock = Date.parse('2026-11-30T15:59:55Z');
  const waits: number[] = [];
  const calls: string[] = [];
  const s = new Scheduler(
    r,
    adapter(async (a) => {
      calls.push(a.id);
      return success;
    }),
    () => {},
    () => new Date(clock),
    async (ms) => {
      waits.push(ms);
      clock += ms;
    },
  );
  r.state.settings.scheduled = true;
  s.tick();
  await s.completion;
  assert.deepEqual(waits, [5000]);
  assert.deepEqual(calls, ['alice']);
  assert.equal(r.state.batches[0].items[1].status, 'skipped');
  s.tick();
  assert.equal(r.state.batches.length, 1);
  clock = Date.parse('2026-12-01T04:05:00Z');
  s.tick();
  await s.completion;
  assert.equal(r.state.batches.length, 2);
  assert.deepEqual(calls, ['alice', 'alice', 'bob']);
});
test('pausing today lets in-flight work finish and leaves the next afternoon on schedule', async () => {
  const r = repo();
  r.state.accounts = r.state.accounts.slice(0, 2).map((a) => ({ ...a, siteId: 'anyrouter' }));
  r.state.settings.scheduled = true;
  let finish!: () => void;
  const firstExecution = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const calls: string[] = [];
  let firstSignal: AbortSignal | undefined;
  let clock = Date.parse('2026-11-30T05:00:00Z');
  const s = new Scheduler(
    r,
    {
      execute: async (a, signal) => {
        calls.push(a.id);
        if (calls.length === 1) {
          firstSignal = signal;
          await firstExecution;
        }
        return success;
      },
      verify: async () => null,
    },
    () => {},
    () => new Date(clock),
    async (ms) => {
      clock += ms;
    },
  );
  const today = dayKey(s.now());
  s.tick();
  s.setScheduledPaused(true, today);
  assert.equal(firstSignal?.aborted, false);
  assert.throws(() => s.setScheduledPaused(false, today), /等待当前操作完成/);
  finish();
  await s.completion;
  assert.deepEqual(calls, ['alice']);
  const [paused] = r.state.batches;
  assert.equal(paused.status, 'interrupted');
  assert.deepEqual(
    paused.items.map((item) => item.status),
    ['success', 'queued'],
  );
  clock += 300000;
  s.tick();
  assert.equal(s.busy, false);
  assert.equal(r.state.batches.length, 1);
  assert.deepEqual(calls, ['alice']);

  clock = Date.parse('2026-12-01T04:04:59Z');
  assert.equal(s.isScheduledPaused(), false);
  assert.throws(() => s.setScheduledPaused(true, today), /日期已更新/);
  s.tick();
  assert.equal(r.state.batches.length, 1);
  clock += 1000;
  s.tick();
  await s.completion;
  assert.equal(r.state.batches.length, 2);
  assert.deepEqual(calls, ['alice', 'alice', 'bob']);
});
test('resuming a paused plan records a manual completion without submitting it again', async () => {
  const r = repo();
  r.state.accounts = r.state.accounts.slice(0, 2).map((a) => ({ ...a, siteId: 'anyrouter' }));
  r.state.settings.scheduled = true;
  const clock = new Date('2026-11-30T05:00:00Z');
  const calls: string[] = [];
  let waiting!: () => void;
  const inSiteGap = new Promise<void>((resolve) => {
    waiting = resolve;
  });
  const s = new Scheduler(
    r,
    adapter(async (a) => {
      calls.push(a.id);
      return success;
    }),
    () => {},
    () => clock,
    (_ms, signal) =>
      new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true });
        waiting();
      }),
  );
  s.tick();
  await inSiteGap;
  const today = dayKey(clock);
  s.setScheduledPaused(true, today);
  await s.completion;
  const [daily] = r.state.batches;
  assert.equal(daily.status, 'interrupted');
  assert.deepEqual(
    daily.items.map((item) => item.status),
    ['success', 'queued'],
  );
  s.start('selected', ['bob'], 'anyrouter');
  await s.completion;
  s.setScheduledPaused(false, today);
  await s.completion;
  assert.equal(r.state.batches.length, 2);
  assert.equal(r.state.batches.at(-1)?.id, daily.id);
  assert.equal(daily.status, 'done');
  assert.equal(daily.items[1].skipReason, 'completed');
  assert.deepEqual(calls, ['alice', 'bob']);
});
test('quitting during a site gap resumes the same batch after restart without replaying a submitted failure', async () => {
  const folder = mkdtempSync(resolve('../scratch/core-test-'));
  try {
    const path = resolve(folder, 'hub.sqlite');
    const db = new SqliteRepository(path);
    const day = dayKey();
    let clock = Date.parse(day + 'T13:00:00+08:00');
    db.state.accounts = db.state.accounts
      .slice(0, 2)
      .map((a) => ({ ...a, siteId: 'anyrouter', history: [] }));
    db.state.settings.scheduled = true;
    const calls: string[] = [];
    const execute = adapter(async (a) => {
      calls.push(a.id);
      return failure;
    });
    let startedWait!: () => void;
    const waiting = new Promise<void>((resolve) => {
      startedWait = resolve;
    });
    const first = new Scheduler(
      db,
      execute,
      () => {},
      () => new Date(clock),
      (_ms, signal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
          startedWait();
        }),
    );
    first.tick();
    await waiting;
    const due = db.state.batches[0].siteReadyAt!.anyrouter;
    first.stopScheduled();
    await first.completion;
    assert.deepEqual(
      db.state.batches[0].items.map((i) => i.status),
      ['failed', 'queued'],
    );
    // Manual history can fill up while the daily plan is disabled or paused.
    for (let i = 0; i < 40; i++) {
      db.state.batches.push({
        id: `other-${i}`,
        scope: 'local-demo',
        mode: 'all',
        status: 'done',
        phase: null,
        items: [],
        createdAt: new Date(clock).toISOString(),
      });
    }
    db.save();
    assert.equal(db.state.batches.length, 40);
    db.close();
    const reopened = new SqliteRepository(path);
    const waits: number[] = [];
    const next = new Scheduler(
      reopened,
      execute,
      () => {},
      () => new Date(clock),
      async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    );
    next.tick();
    await next.completion;
    assert.equal(reopened.state.batches.filter((b) => b.mode === 'scheduled').length, 1);
    assert.deepEqual(calls, ['alice', 'bob']);
    assert.deepEqual(waits, [due - Date.parse(day + 'T13:00:00+08:00')]);
    assert.equal(reopened.state.batches.at(-1)?.status, 'done');
    reopened.close();
  } finally {
    rmSync(folder, { recursive: true });
  }
});
test('all real sites exclude demo and archived accounts and skip unbound, manual, paused and unknown results', async () => {
  const r = repo();
  r.state.sites!.push({ ...r.state.sites![1], kind: 'manual', id: 'manual-only' });
  const base = r.state.accounts[4];
  const inputs: Array<Partial<Account> & { id: string }> = [
    { id: 'ready' },
    { id: 'manual', siteId: 'manual-only' },
    { id: 'unbound', remoteUserId: '' },
    { id: 'paused', enabled: false },
    { id: 'uncertain', block: 'uncertain' },
    { id: 'archived', archivedAt: now.toISOString() },
    { id: 'already', history: [{ key: dayKey(now), outcome: 'success', at: now.toISOString() }] },
  ];
  r.state.accounts.push(
    ...inputs.map((input) => ({ ...structuredClone(base), siteId: 'anyrouter', ...input })),
  );
  const calls: string[] = [];
  const s = new Scheduler(
    r,
    adapter(async (a) => {
      calls.push(a.id);
      return success;
    }),
    () => {},
    () => now,
  );
  s.start('all', [], allRealSites);
  await s.completion;
  const items = r.state.batches.at(-1)!.items;
  assert.deepEqual(calls, ['ready']);
  assert.deepEqual(
    items
      .filter((i) => i.status === 'skipped')
      .map((i) => i.accountId)
      .sort(),
    ['already', 'manual', 'paused', 'unbound', 'uncertain'],
  );
  assert.equal(items.length, 6);
  s.start('selected', ['alice', 'archived', 'uncertain', 'ready'], allRealSites);
  await s.completion;
  assert.deepEqual(calls, ['ready']);
  assert.deepEqual(
    r.state.batches
      .at(-1)!
      .items.map((i) => i.accountId)
      .sort(),
    ['ready', 'uncertain'],
  );
});
test('a daily batch with no ready accounts can pick up an account bound after noon', async () => {
  const r = repo();
  const pending: Account = {
    ...r.state.accounts[4],
    siteId: 'anyrouter',
    remoteUserId: '',
    block: 'verification',
  };
  const manual: Account = { ...r.state.accounts[1], siteId: 'superapi', manualOnly: true };
  r.state.accounts = [pending, manual];
  r.state.settings.scheduled = true;
  let clock = new Date('2026-11-30T04:05:00Z');
  const calls: string[] = [];
  const s = new Scheduler(
    r,
    adapter(async (a) => {
      calls.push(a.id);
      return success;
    }),
    () => {},
    () => clock,
  );

  assert.equal(s.skipReason(pending)?.reason, 'verification');
  assert.equal(s.skipReason(manual), null);
  s.tick();
  await s.completion;
  const batch = r.state.batches[0];
  assert.ok(batch.items.every((item) => item.status === 'skipped'));
  assert.deepEqual(calls, []);

  clock = new Date('2026-11-30T06:00:00Z');
  pending.remoteUserId = '101';
  pending.block = null;
  s.tick();
  await s.completion;
  s.tick();
  await s.completion;
  assert.deepEqual(calls, [pending.id]);
  assert.equal(r.state.batches.length, 1);
  assert.equal(r.state.batches[0].id, batch.id);
  assert.equal(batch.items.find((item) => item.accountId === pending.id)?.status, 'success');

  s.start('all', [], allRealSites);
  await s.completion;
  assert.deepEqual(calls, [pending.id, manual.id]);
});
test('same-day catch-up keeps the site gap and ignores finished, failed and unknown submissions', async () => {
  const r = repo();
  const ready = { ...r.state.accounts[0], siteId: 'anyrouter' };
  const pending: Account = { ...r.state.accounts[1], siteId: 'anyrouter', block: 'login' };
  const failed = { ...r.state.accounts[4], siteId: 'superapi' };
  const unknown: Account = { ...r.state.accounts[2], siteId: 'superapi', block: 'uncertain' };
  r.state.accounts = [ready, pending, failed, unknown];
  r.state.settings.scheduled = true;
  const calls: string[] = [];
  const waits: number[] = [];
  let clock = Date.parse('2026-11-30T05:00:00Z');
  let windowOpen = true;
  const s = new Scheduler(
    r,
    {
      ...adapter(async (a) => {
        calls.push(a.id);
        return a.id === failed.id ? failure : success;
      }),
      windowIssue: (a) => (a.id === pending.id && windowOpen ? '身份窗口仍打开' : null),
    },
    () => {},
    () => new Date(clock),
    async (ms) => {
      waits.push(ms);
      clock += ms;
    },
  );
  s.tick();
  await s.completion;
  const batch = r.state.batches[0];
  const gap = batch.siteReadyAt!.anyrouter - clock;
  assert.ok(gap >= 60000 && gap <= 180000);
  assert.deepEqual(calls, [ready.id, failed.id]);

  pending.block = null;
  s.tick();
  assert.equal(
    batch.items.find((item) => item.accountId === pending.id)?.message,
    '身份窗口仍打开',
  );
  assert.deepEqual(calls, [ready.id, failed.id]);
  windowOpen = false;
  s.tick();
  await s.completion;
  s.tick();
  await s.completion;
  assert.deepEqual(waits, [gap]);
  assert.deepEqual(calls, [ready.id, failed.id, pending.id]);
  assert.equal(r.state.batches.length, 1);
  assert.equal(batch.items.find((item) => item.accountId === unknown.id)?.status, 'skipped');
});
test('SQLite persists history and recovers interrupted mutation as uncertain', () => {
  const folder = mkdtempSync(resolve('../scratch/core-test-'));
  try {
    const path = resolve(folder, 'hub.sqlite');
    const first = new SqliteRepository(path);
    first.state.batches.push({
      id: 'interrupted',
      mode: 'all',
      scope: 'all',
      status: 'running',
      phase: 'healthy',
      createdAt: now.toISOString(),
      items: [
        { accountId: 'alice', phase: 'healthy', status: 'running', message: '' },
        { accountId: 'bob', phase: 'healthy', status: 'queued', message: '' },
      ],
    });
    first.save();
    first.close();
    const second = new SqliteRepository(path);
    assert.equal(second.state.accounts[0].block, 'uncertain');
    assert.equal(second.state.batches.at(-1)!.items[1].status, 'skipped');
    assert.equal(second.state.batches.at(-1)!.status, 'interrupted');
    second.close();
  } finally {
    rmSync(folder, { recursive: true });
  }
});
