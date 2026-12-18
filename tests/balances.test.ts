import assert from 'node:assert/strict';
import test from 'node:test';
import {
  balanceFreshness,
  balanceFreshnessMs,
  balanceOverview,
  formatBalance,
  recordQuota,
  refreshBalances,
  validateBalanceUnit,
} from '../src/core/balances.ts';
import { seedState } from '../src/core/seed.ts';
import type { Account, Repository } from '../src/core/types.ts';
import { exportAccountBackup, mergeAccountBackup } from '../src/core/account-backup.ts';
import { createAccount, addSite } from '../src/core/sites.ts';

const now = new Date('2026-12-17T08:00:00Z');
function fixture() {
  const state = seedState(now);
  const make = (id: string, siteId = 'anyrouter', quota?: number): Account => ({
    ...structuredClone(state.accounts[0]),
    id,
    siteId,
    identityId: id,
    remoteUserId: id,
    quota,
    balanceUpdatedAt: now.toISOString(),
    history: [],
    block: null,
  });
  state.accounts = [
    make('a', 'anyrouter', 500000),
    make('b', 'anyrouter', 1000000),
    make('c', 'superapi', 200),
    make('d', 'air-outer', 350),
  ];
  return state;
}

test('overview separates unknown native quota and currencies and includes zero without inventing missing balances', () => {
  const state = fixture();
  state.sites!.find((s) => s.id === 'anyrouter')!.balanceUnit = {
    currency: 'USD',
    quotaPerUnit: 500000,
  };
  state.sites!.find((s) => s.id === 'superapi')!.balanceUnit = {
    currency: 'CNY',
    quotaPerUnit: 100,
  };
  state.accounts[0].quota = 0;
  state.accounts.push(
    { ...state.accounts[0], id: 'missing', quota: undefined },
    { ...state.accounts[0], id: 'archived', quota: 900000000, archivedAt: now.toISOString() },
    { ...state.accounts[0], id: 'demo', siteId: 'local-demo', quota: 1e8 },
  );
  const summary = balanceOverview(state.sites!, state.accounts, now.getTime());
  assert.deepEqual(summary.totals, [
    { currency: 'USD', amount: 2, accounts: 2 },
    { currency: 'CNY', amount: 2, accounts: 1 },
  ]);
  assert.equal(summary.accounts, 5);
  assert.equal(summary.known, 4);
  assert.equal(summary.missing, 1);
  assert.equal(summary.converted, 3);
  assert.equal(summary.rows.find((r) => r.site.id === 'air-outer')?.amount, 350);
  assert.equal(summary.rows.find((r) => r.site.id === 'anyrouter')?.known, 2);
});

test('freshness excludes unbound and invalid readings, detects stale failures and keeps negative balances', () => {
  const a = fixture().accounts[0];
  assert.equal(balanceFreshness(a, now.getTime()), 'fresh');
  assert.equal(balanceFreshness(a, now.getTime() + balanceFreshnessMs), 'stale');
  a.quota = -20;
  assert.equal(balanceFreshness(a, now.getTime()), 'fresh');
  a.balanceRefresh = { at: now.toISOString(), status: 'error', message: 'unreachable' };
  assert.equal(balanceFreshness(a, now.getTime()), 'stale');
  a.needsBinding = true;
  assert.equal(balanceFreshness(a, now.getTime()), 'missing');
  delete a.needsBinding;
  const remoteId = a.remoteUserId;
  a.remoteUserId = '';
  assert.equal(balanceFreshness(a, now.getTime()), 'missing');
  a.remoteUserId = remoteId;
  for (const quota of [NaN, Infinity, undefined]) {
    a.quota = quota;
    assert.equal(balanceFreshness(a, now.getTime()), 'missing');
  }
  a.quota = 0;
  a.balanceUpdatedAt = 'invalid';
  assert.equal(balanceFreshness(a, now.getTime()), 'missing');
});

test('unit configuration requires explicit valid currency and positive finite ratio', () => {
  assert.equal(validateBalanceUnit(null), undefined);
  assert.deepEqual(validateBalanceUnit({ currency: 'USD', quotaPerUnit: 500000 }), {
    currency: 'USD',
    quotaPerUnit: 500000,
  });
  for (const quotaPerUnit of [0, -1, 1e-10, NaN, Infinity, 1e16])
    assert.throws(() => validateBalanceUnit({ currency: 'USD', quotaPerUnit }));
  assert.throws(() => validateBalanceUnit({ currency: 'EUR', quotaPerUnit: 1 } as never));
});

test('a missing quota response does not erase the last known balance or advance its observation time', () => {
  const a = fixture().accounts[0];
  const before = structuredClone(a);
  recordQuota(a, undefined, new Date(now.getTime() + 1000));
  assert.deepEqual(a, before);
  recordQuota(a, NaN, new Date(now.getTime() + 1000));
  assert.deepEqual(a, before);
  recordQuota(a, 0, new Date(now.getTime() + 2000));
  assert.equal(a.quota, 0);
  assert.equal(a.balanceUpdatedAt, new Date(now.getTime() + 2000).toISOString());
});

test('refreshes are serial, independent and preserve check-in health, user pause, uncertain cycles and old failed readings', async () => {
  const state = fixture();
  state.accounts[0].enabled = false;
  state.accounts[0].block = 'uncertain';
  state.accounts[0].quarantined = true;
  state.accounts[0].history = [{ key: '2026-12-17', outcome: 'unknown', at: now.toISOString() }];
  state.accounts[2].needsBinding = true;
  state.accounts[3].siteId = 'chatflows';
  const before = structuredClone(state.accounts);
  let active = 0,
    max = 0,
    saves = 0;
  const repo: Repository = {
    state,
    save() {
      saves++;
    },
  };
  const summary = await refreshBalances(
    repo,
    ['a', 'a', 'b', 'c', 'd'],
    async (a) => {
      active++;
      max = Math.max(max, active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      if (a.id === 'b') throw Error('网站需要重新登录');
      return 0;
    },
    () => new Date(now.getTime() + 1000),
  );
  assert.deepEqual(summary, { updated: 1, failed: 1, skipped: 2 });
  assert.equal(max, 1);
  assert.equal(saves, 4);
  assert.equal(state.accounts[0].quota, 0);
  for (let i = 0; i < 4; i++) {
    const current = state.accounts[i];
    const old = before[i];
    assert.deepEqual(
      {
        ...current,
        quota: old.quota,
        balanceUpdatedAt: old.balanceUpdatedAt,
        balanceRefresh: undefined,
      },
      { ...old, balanceRefresh: undefined },
    );
  }
  assert.equal(state.accounts[1].quota, before[1].quota);
  assert.equal(state.accounts[1].balanceUpdatedAt, before[1].balanceUpdatedAt);
  assert.equal(balanceFreshness(state.accounts[1], now.getTime() + 1000), 'stale');
});

test('refresh save failure rolls back only the attempted financial fields', async () => {
  const state = fixture();
  const before = structuredClone(state.accounts[0]);
  await assert.rejects(
    () =>
      refreshBalances(
        {
          state,
          save() {
            throw Error('disk');
          },
        },
        ['a'],
        async () => 9,
        () => now,
      ),
    /保存失败/,
  );
  assert.deepEqual(
    { ...state.accounts[0], balanceRefresh: undefined },
    { ...before, balanceRefresh: undefined },
  );
});

test('account export includes explicit unit settings, not financial cache, and import preserves local unit choices', () => {
  const state = seedState(now);
  const site = addSite(state, {
    name: 'Balance export',
    url: 'https://balance.example/console',
    kind: 'new-api',
    timezone: 'Asia/Shanghai',
  });
  site.balanceUnit = { currency: 'USD', quotaPerUnit: 500000 };
  const a = createAccount(state, {
    siteId: site.id,
    name: 'Export account',
    loginMethod: 'manual',
  });
  a.remoteUserId = '123';
  recordQuota(a, 500000, now);
  const backup = exportAccountBackup(state);
  assert.deepEqual(backup.sites[0].balanceUnit, site.balanceUnit);
  assert.equal('quota' in backup.accounts[0], false);
  const imported = mergeAccountBackup(seedState(now), backup).state;
  assert.deepEqual(
    imported.sites!.find((s) => s.origin === site.origin)?.balanceUnit,
    site.balanceUnit,
  );
  const local = seedState(now);
  const localSite = addSite(local, {
    name: site.name,
    url: site.origin,
    kind: 'new-api',
    timezone: 'Asia/Shanghai',
  });
  localSite.balanceUnit = { currency: 'CNY', quotaPerUnit: 1 };
  const merged = mergeAccountBackup(local, backup).state;
  assert.deepEqual(merged.sites!.find((s) => s.id === localSite.id)?.balanceUnit, {
    currency: 'CNY',
    quotaPerUnit: 1,
  });
  const invalid = structuredClone(backup);
  invalid.sites[0].balanceUnit = { currency: 'USD', quotaPerUnit: 0 };
  assert.throws(() => mergeAccountBackup(seedState(now), invalid), /站点无效/);
});

test('tiny non-zero amounts never look like zero, including negative balances', () => {
  assert.match(formatBalance(0.00001, 'USD'), /^< .*0\.0001/);
  assert.match(formatBalance(-0.00001, 'USD'), /^> -.*0\.0001/);
  assert.doesNotMatch(formatBalance(0, 'USD'), /</);
  assert.match(formatBalance(0.001, 'USD'), /0\.001/);
  assert.match(formatBalance(0.00001), /^< 0\.0001$/);
});

test('stopping a balance refresh saves the current reading and leaves later accounts untouched', async () => {
  const state = fixture();
  const before = structuredClone(state.accounts);
  const stop = new AbortController();
  const calls: string[] = [];
  const progress: import('../src/core/types.ts').BalanceRefreshProgress[] = [];
  const result = await refreshBalances(
    { state, save() {} },
    ['a', 'b'],
    async (a) => {
      calls.push(a.id);
      stop.abort();
      return 42;
    },
    () => now,
    () => {},
    { signal: stop.signal, progress: (value) => progress.push(value) },
  );
  assert.deepEqual(result, { updated: 1, failed: 0, skipped: 0, remaining: 1 });
  assert.deepEqual(calls, ['a']);
  assert.equal(state.accounts[0].quota, 42);
  assert.deepEqual(state.accounts[1], before[1]);
  assert.deepEqual(
    progress.map((p) => [p.completed, p.currentAccountId]),
    [
      [0, undefined],
      [0, 'a'],
      [1, undefined],
    ],
  );
});

test('stopping before a read issues no requests and preserves all readings', async () => {
  const state = fixture();
  const before = structuredClone(state.accounts);
  const stop = new AbortController();
  stop.abort();
  const result = await refreshBalances(
    {
      state,
      save() {
        assert.fail('cancelled work must not save');
      },
    },
    ['a', 'b'],
    async () => {
      assert.fail('cancelled work must not read');
    },
    () => now,
    () => {},
    { signal: stop.signal },
  );
  assert.deepEqual(result, { updated: 0, failed: 0, skipped: 0, remaining: 2 });
  assert.deepEqual(state.accounts, before);
});
