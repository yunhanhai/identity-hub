import test from 'node:test';
import assert from 'node:assert/strict';
import { seedState } from '../src/core/seed.ts';
import {
  addSite,
  createAccount,
  createProfile,
  migrateState,
  validateSite,
  siteFor,
} from '../src/core/sites.ts';
import {
  anyRouterOutcome,
  readFailure,
  standardStatus,
  userInfo,
} from '../src/core/provider-contracts.ts';
import { applyOutcome, dayKey, health, view } from '../src/core/health.ts';
import {
  checkinUnavailable,
  setCheckinPreference,
  validateCheckin,
} from '../src/core/checkin-method.ts';
import { Scheduler } from '../src/core/scheduler.ts';
import type { HttpReply } from '../src/core/provider-contracts.ts';
import type { State } from '../src/core/types.ts';

const reply = (data: unknown, status = 200): HttpReply => ({
  status,
  data,
  contentType: 'application/json',
});
test('public console URL keeps entry path but identifies a site by origin', () => {
  const site = validateSite({
    name: 'AnyRouter',
    url: 'https://anyrouter.top/console?token=discard#fragment',
    kind: 'new-api',
    timezone: 'Asia/Shanghai',
  });
  assert.equal(site.origin, 'https://anyrouter.top');
  assert.equal(site.entryPath, '/console');
  assert.equal(site.kind, 'anyrouter');
});
test('untrusted URL schemes, credentials and invalid timezone are rejected', () => {
  const input = {
    name: 'x',
    url: 'https://example.com',
    kind: 'new-api' as const,
    timezone: 'UTC',
  };
  for (const url of [
    'file:///C:/secret',
    'http://example.com',
    'https://user:password@example.com',
  ])
    assert.throws(() => validateSite({ ...input, url }));
  assert.throws(() => validateSite({ ...input, timezone: 'invalid' }));
  assert.equal(
    validateSite({ ...input, url: 'http://127.0.0.1:49000' }, true).origin,
    'http://127.0.0.1:49000',
  );
});
test('existing AgentRouter mirror is not duplicated and manual site cannot masquerade as known adapter', () => {
  const state = seedState();
  assert.throws(
    () =>
      addSite(state, {
        name: 'AgentRouter',
        url: 'https://agentrouter.org',
        kind: 'new-api',
        timezone: 'UTC',
      }),
    /镜像/,
  );
  assert.equal(
    validateSite({
      name: 'SuperAPI',
      url: 'https://superapi.buzz/dashboard/models',
      kind: 'new-api',
      timezone: 'UTC',
    }).kind,
    'new-api-session',
  );
});
test('new accounts receive stable independent environments and remain blocked until binding', () => {
  const state = seedState();
  const a = createAccount(state, { siteId: 'anyrouter', name: 'A', loginMethod: 'linuxdo' });
  const b = createAccount(state, { siteId: 'anyrouter', name: 'B', loginMethod: 'linuxdo' });
  assert.notEqual(a.identityId, b.identityId);
  assert.equal(a.remoteUserId, '');
  assert.equal(a.block, 'login');
  assert.equal(a.history.length, 0);
});
test('legacy and new accounts never opt in to logout implicitly and strategy edits preserve account state', () => {
  const state = seedState();
  const input = { siteId: 'air-outer', name: '工作', loginMethod: 'github' as const };
  const account = createAccount(state, input);
  assert.equal(account.checkin?.method, 'api');
  delete account.checkin;
  assert.match(checkinUnavailable(account, 'agentrouter')!, /选择签到方式/);
  const before = structuredClone(account);
  account.block = 'uncertain';
  account.enabled = false;
  setCheckinPreference(account, 'agentrouter', { method: 'relogin', refreshCount: 3 });
  assert.equal(checkinUnavailable(account, 'agentrouter'), null);
  assert.equal(account.identityId, before.identityId);
  assert.equal(account.block, 'uncertain');
  assert.equal(account.enabled, false);
  for (const refreshCount of [3, 4, 5] as const)
    assert.equal(
      validateCheckin({ method: 'refresh', refreshCount }, 'anyrouter').refreshCount,
      refreshCount,
    );
  for (const invalid of [2, 6, 3.5, '3'])
    assert.throws(() =>
      validateCheckin({ method: 'refresh', refreshCount: invalid as 3 }, 'anyrouter'),
    );
  assert.throws(() =>
    setCheckinPreference(account, 'anyrouter', { method: 'relogin', refreshCount: 3 }),
  );
  assert.throws(() =>
    createAccount(state, {
      ...input,
      newProfileName: '不应创建',
      checkin: { method: 'bad' as 'api', refreshCount: 3 },
    }),
  );
  assert.ok(!state.profiles.some((p) => p.name === '不应创建'));
});
test('page visits without confirmation only consume the refresh budget for the site day', () => {
  const now = new Date('2026-12-03T01:00:00Z');
  const state = seedState(now);
  const site = addSite(state, {
    name: '页面站',
    url: 'https://page.example/console',
    kind: 'manual',
    timezone: 'America/New_York',
  });
  const account = createAccount(state, {
    siteId: site.id,
    name: '个人',
    loginMethod: 'manual',
    checkin: { method: 'refresh', refreshCount: 4 },
  });
  const s = new Scheduler(
    { state, save() {} },
    {
      execute: async () => {
        throw Error('unexpected');
      },
      verify: async () => null,
    },
    () => {},
    () => now,
  );
  assert.equal(s.skipReason(account), null);
  applyOutcome(account, { status: 'refreshed', message: '已刷新' }, now, site.timezone);
  assert.equal(view(account, s.today(account)).today, 'refreshed');
  assert.equal(health(account), 'new');
  assert.equal(account.lastSuccessAt, null);
  assert.equal(s.skipReason(account)?.reason, 'refreshed');
  s.now = () => new Date('2026-12-03T06:00:00Z');
  assert.equal(s.skipReason(account), null);
  applyOutcome(account, { status: 'failed', message: '明确失败' }, s.now(), site.timezone);
  applyOutcome(account, { status: 'refreshed', message: '仅刷新' }, s.now(), site.timezone);
  assert.equal(view(account, s.today(account)).today, 'failed');
  assert.equal(s.skipReason(account)?.reason, 'refreshed');
  applyOutcome(account, { status: 'unknown', message: '待核实' }, s.now(), site.timezone);
  setCheckinPreference(account, site.kind, { method: 'api', refreshCount: 3 });
  assert.equal(s.skipReason(account)?.reason, 'uncertain');
});
test('migration preserves partition IDs, bindings, pending results and archived accounts on repeat startup', () => {
  const state = seedState();
  const input = { siteId: 'anyrouter', name: '工作', loginMethod: 'github' as const };
  const a = createAccount(state, input);
  const b = createAccount(state, { ...input, siteId: 'air-outer' });
  a.remoteUserId = '123';
  a.block = 'uncertain';
  a.history = [{ key: '2026-12-01', outcome: 'unknown', at: '2026-12-01T10:00:00Z' }];
  b.archivedAt = '2026-12-01T12:00:00Z';
  const before = JSON.stringify(state.accounts);
  Reflect.deleteProperty(state, 'profiles');
  delete state.sites;
  delete state.schemaVersion;
  migrateState(state);
  const profiles = structuredClone(state.profiles);
  migrateState(state);
  assert.deepEqual(state.profiles, profiles);
  assert.equal(JSON.stringify(state.accounts), before);
  assert.deepEqual(
    (state as State).sites?.map((site) => site.id),
    ['local-demo', 'anyrouter', 'air-outer', 'superapi', 'chatflows'],
  );
  assert.equal(state.schemaVersion, 4);
  assert.equal(profiles.find((p) => p.id === a.identityId)?.name, '工作');
  assert.equal(profiles.find((p) => p.id === b.identityId)?.name, '工作（2）');
  assert.deepEqual(
    profiles.map((p) => p.name).sort(),
    ['普通', '财务', '工作', '工作（2）'].sort(),
  );
  assert.equal(
    profiles.some((p) => p.id.startsWith('identity-')),
    false,
  );
});
test('a named profile spans sites, reserves archived bindings, and excludes demo partitions', () => {
  const state = seedState();
  const work = createProfile(state, '研发');
  const input = {
    siteId: 'anyrouter',
    name: '主账号',
    loginMethod: 'github' as const,
    identityId: work.id,
  };
  const a = createAccount(state, input);
  const b = createAccount(state, { ...input, siteId: 'superapi' });
  assert.equal(b.identityId, a.identityId);
  assert.notEqual(a.id, b.id);
  assert.throws(() => createAccount(state, input), /已关联/);
  a.archivedAt = '2026-12-01';
  assert.throws(() => createAccount(state, input), /归档/);
  assert.throws(() => createAccount(state, { ...input, identityId: 'identity-alice' }), /有效/);
  assert.throws(() => createAccount(state, { ...input, siteId: 'local-demo' }), /真实站点/);
  assert.throws(() => createProfile(state, ' 研发 '), /同名/);
  const counts = [state.profiles.length, state.accounts.length];
  assert.throws(() =>
    createAccount(state, { ...input, identityId: undefined, newProfileName: '  ' }),
  );
  assert.throws(() => createAccount(state, { ...input, newProfileName: '不应创建' }));
  assert.deepEqual([state.profiles.length, state.accounts.length], counts);
});
test('session origins only follow verified mirrors', () => {
  const state = seedState();
  const a = createAccount(state, { siteId: 'air-outer', name: 'A', loginMethod: 'github' });
  a.sessionOrigin = 'https://agentrouter.org';
  assert.equal(siteFor(state, a).origin, a.sessionOrigin);
  a.sessionOrigin = 'https://attacker.test';
  assert.equal(siteFor(state, a).origin, 'https://ps.air-outer.com');
});
test('New API identity needs a successful envelope and valid stable ID', () => {
  assert.equal(
    userInfo({ success: true, data: { id: 123, username: 'alice', quota: 1000 } })?.id,
    '123',
  );
  for (const data of [
    { success: false, data: { id: 123 } },
    { success: true, data: { id: 'bad' } },
    { success: true, data: { id: -1 } },
    { data: { id: 1 } },
  ])
    assert.equal(userInfo(data), null);
});
test('unknown status shape must not be treated as not checked', () => {
  assert.deepEqual(
    standardStatus({ success: true, data: { enabled: true, stats: { checked_in_today: false } } }),
    { enabled: true, checked: false },
  );
  assert.equal(standardStatus({ success: true, data: { enabled: true, stats: {} } }), null);
  assert.equal(standardStatus({ success: false }), null);
});
test('AnyRouter requires explicit confirmation, and HTTP failure overrides success body', () => {
  for (const data of [{ success: true }, { code: 0 }, { ret: 1 }])
    assert.equal(anyRouterOutcome(reply(data)).status, 'success');
  assert.equal(anyRouterOutcome(reply({ message: 'Already checked in today' })).status, 'already');
  assert.equal(anyRouterOutcome(reply({ message: '签到成功' })).status, 'unknown');
  assert.equal(anyRouterOutcome(reply({ success: true }, 500)).status, 'unknown');
  assert.equal(
    anyRouterOutcome(reply({ success: false, message: 'quota rule rejected' })).status,
    'failed',
  );
});
test('verification HTML and rate limit are not account failure days', () => {
  assert.equal(
    readFailure({ status: 200, data: null, contentType: 'text/html' })?.block,
    'verification',
  );
  const date = new Date('2026-12-01T00:00:00Z');
  const out = readFailure({ ...reply({}, 429), retryAfter: '120' }, date);
  assert.equal(out?.status, 'deferred');
  assert.equal(out?.retryAt, '2026-12-01T00:02:00.000Z');
});
test('scheduler records and skips by configured site day across different timezones', async () => {
  const now = new Date('2026-12-01T01:00:00Z');
  const state = seedState(now);
  state.sites!.find((s) => s.id === 'local-demo')!.timezone = 'America/New_York';
  state.accounts = state.accounts.slice(0, 1);
  state.accounts[0].history = [];
  const repo = { state, save() {} };
  let calls = 0;
  const s = new Scheduler(
    repo,
    {
      execute: async () => {
        calls++;
        return { status: 'success', message: 'ok' };
      },
      verify: async () => null,
    },
    () => {},
    () => now,
  );
  s.start('all');
  await s.completion;
  s.start('all');
  await s.completion;
  assert.equal(calls, 1);
  assert.equal(state.accounts[0].history[0].key, '2026-11-30');
  assert.equal(dayKey(now), '2026-12-01');
});
