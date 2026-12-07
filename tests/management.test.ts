import test from 'node:test';
import assert from 'node:assert/strict';
import {
  renameAccount,
  archiveAccount,
  nextAccountAction,
} from '../src/core/account-management.ts';
import { seedState } from '../src/core/seed.ts';
import { addSite, createAccount, migrateState, siteEntryUrl } from '../src/core/sites.ts';
import { Scheduler } from '../src/core/scheduler.ts';
import { canRecordManualCheckin, health } from '../src/core/health.ts';
import { exportAccountBackup, mergeAccountBackup } from '../src/core/account-backup.ts';

test('rename changes display label only and rejects blank or excessive names', () => {
  const a = seedState().accounts[0];
  const before = structuredClone(a);
  renameAccount(a, '  新的工作备注  ');
  assert.equal(a.name, '新的工作备注');
  assert.deepEqual({ ...a, name: before.name }, before);
  for (const name of ['', '   ', 'x'.repeat(61), null]) assert.throws(() => renameAccount(a, name));
});
test('archive preserves identity, session, errors and history; restore stays paused', () => {
  const a = seedState().accounts[3];
  a.block = 'uncertain';
  const before = structuredClone(a);
  archiveAccount(a, true, new Date('2026-12-01T01:00:00Z'));
  assert.equal(health(a), 'archived');
  assert.equal(a.enabled, false);
  assert.equal(a.archivedAt, '2026-12-01T01:00:00.000Z');
  archiveAccount(a, false);
  assert.equal(a.archivedAt, undefined);
  assert.equal(a.enabled, false);
  assert.equal(a.block, 'uncertain');
  assert.equal(a.identityId, before.identityId);
  assert.deepEqual(a.history, before.history);
});
test('restoring an account that was never archived does not disable it', () => {
  const a = seedState().accounts[0];
  archiveAccount(a, false);
  assert.equal(a.enabled, true);
});
test('archived accounts cannot enter any batch or be verified', async () => {
  const state = seedState();
  archiveAccount(state.accounts[0], true);
  const ids: string[] = [];
  const scheduler = new Scheduler(
    { state, save() {} },
    {
      execute: async (a) => {
        ids.push(a.id);
        return { status: 'success', message: 'ok' };
      },
      verify: async () => null,
    },
  );
  for (const mode of ['all', 'healthy', 'selected', 'scheduled'] as const) {
    scheduler.start(mode, ['alice']);
    await scheduler.completion;
  }
  assert.equal(ids.includes('alice'), false);
  assert.equal(
    state.batches.some((b) => b.items.some((i) => i.accountId === 'alice')),
    false,
  );
  await assert.rejects(() => scheduler.verify('alice'), /归档/);
});
test('tray migration preserves prior preferences and scheduling', () => {
  const state = seedState();
  delete state.settings.closeToTray;
  delete state.settings.scheduledAlerts;
  const previous = state.settings.runAt;
  migrateState(state);
  assert.equal(state.settings.closeToTray, true);
  assert.equal(state.settings.scheduledAlerts, true);
  assert.equal(state.settings.runAt, previous);
  state.settings.closeToTray = false;
  state.settings.scheduledAlerts = false;
  migrateState(state);
  assert.equal(state.settings.closeToTray, false);
  assert.equal(state.settings.scheduledAlerts, false);
});
test('morning schedules move to 12:05 and existing afternoon schedules keep their time and enablement', () => {
  const state = seedState();
  assert.equal(state.settings.runAt, '12:05');
  for (const scheduled of [true, false]) {
    state.settings.scheduled = scheduled;
    for (const [before, after] of [
      ['00:00', '12:05'],
      ['11:59', '12:05'],
      ['12:00', '12:00'],
      ['19:35', '19:35'],
    ]) {
      state.settings.runAt = before;
      migrateState(state);
      assert.equal(state.settings.runAt, after);
      assert.equal(state.settings.scheduled, scheduled);
    }
  }
});
test('recovery instructions prioritize uncertain mutation over logged-in appearance', () => {
  const state = seedState();
  const a = state.accounts[0];
  a.block = 'uncertain';
  const site = state.sites![0];
  assert.match(nextAccountAction(a, site, false), /自动重试保持暂停/);
  archiveAccount(a, true);
  assert.match(nextAccountAction(a, site, false), /恢复账号/);
});

test('account backup restores profile relationships, archive state, and check-in history', () => {
  const source = seedState();
  const work = source.profiles.find((profile) => profile.name === '工作')!;
  const [personal] = source.profiles;
  const custom = addSite(source, {
    name: '另一个站点',
    url: 'https://service.example//console?access_token=fixture-secret',
    kind: 'new-api',
    timezone: 'UTC',
  });
  const first = createAccount(source, {
    name: '工作账号',
    siteId: 'anyrouter',
    identityId: work.id,
    loginMethod: 'github',
  });
  Object.assign(first, {
    remoteUserId: '101',
    block: 'uncertain',
    message: 'fixture-secret',
    cookie: 'fixture-secret',
    manualOnly: true,
    history: [{ key: '2026-12-04', outcome: 'unknown', at: '2026-12-04T05:00:00Z' }],
  });
  const second = createAccount(source, {
    name: '工作备用账号',
    siteId: custom.id,
    identityId: work.id,
    loginMethod: 'linuxdo',
    checkin: { method: 'refresh', refreshCount: 5 },
  });
  const third = createAccount(source, {
    name: '个人账号',
    siteId: 'anyrouter',
    identityId: personal.id,
    loginMethod: 'manual',
  });
  third.remoteUserId = '202';
  archiveAccount(third, true);
  const backup = JSON.stringify(exportAccountBackup(source));
  assert.ok(!backup.includes('fixture-secret'));
  assert.ok(!backup.includes('local-demo'));
  const target = seedState();
  const { state, result } = mergeAccountBackup(target, JSON.parse(backup));
  assert.deepEqual(result, { added: 3, skipped: 0, siteConflicts: 0 });
  const restored = state.accounts.find((account) => account.id === first.id)!;
  const otherSite = state.accounts.find((account) => account.id === second.id)!;
  assert.equal(restored.identityId, work.id);
  assert.equal(otherSite.identityId, work.id);
  assert.equal(state.profiles.find((profile) => profile.id === work.id)?.name, '工作（2）');
  assert.equal(
    siteEntryUrl(state.sites!.find((site) => site.id === otherSite.siteId)!),
    'https://service.example//console',
  );
  assert.deepEqual(otherSite.checkin, second.checkin);
  assert.equal(restored.remoteUserId, '101');
  assert.equal(restored.manualOnly, true);
  assert.equal(restored.needsBinding, true);
  assert.equal(restored.block, 'uncertain');
  assert.equal(canRecordManualCheckin(restored, '2026-12-04', false), false);
  assert.deepEqual(JSON.parse(JSON.stringify(restored.history)), first.history);
  assert.equal(
    state.accounts.find((account) => account.id === third.id)?.archivedAt,
    third.archivedAt,
  );
  assert.equal(target.accounts.length, 6);
  assert.deepEqual(mergeAccountBackup(state, JSON.parse(backup)).result, {
    added: 0,
    skipped: 3,
    siteConflicts: 0,
  });
});

test('account import keeps local remote-user bindings and reports incompatible site definitions', () => {
  const source = seedState();
  const target = seedState();
  const remote = createAccount(source, {
    name: '备用账号',
    siteId: 'anyrouter',
    loginMethod: 'github',
  });
  remote.remoteUserId = '101';
  const existing = createAccount(target, {
    name: '当前账号',
    siteId: 'anyrouter',
    loginMethod: 'manual',
  });
  existing.remoteUserId = '101';
  existing.block = null;
  const mirror = addSite(source, {
    name: '通用站点',
    url: 'https://service.example/console',
    kind: 'new-api',
    timezone: 'Asia/Shanghai',
  });
  addSite(target, {
    name: mirror.name,
    url: siteEntryUrl(mirror),
    kind: 'manual',
    timezone: mirror.timezone,
  });
  createAccount(source, {
    name: '通用账号',
    siteId: mirror.id,
    loginMethod: 'manual',
  });
  const { state, result } = mergeAccountBackup(target, exportAccountBackup(source));
  assert.deepEqual(result, { added: 0, skipped: 1, siteConflicts: 1 });
  assert.deepEqual(state, target);
});

test('account import accepts an equivalent site time zone without changing the local site', () => {
  const source = seedState();
  const target = seedState();
  const settings = {
    name: '通用站点',
    url: 'https://service.example/console',
    kind: 'new-api',
  } as const;
  const exportedSite = addSite(source, { ...settings, timezone: 'America/New_York' });
  const localSite = addSite(target, { ...settings, timezone: 'US/Eastern' });
  const original = createAccount(source, {
    name: '通用账号',
    siteId: exportedSite.id,
    loginMethod: 'manual',
  });

  const { state, result } = mergeAccountBackup(target, exportAccountBackup(source));
  assert.deepEqual(result, { added: 1, skipped: 0, siteConflicts: 0 });
  assert.equal(state.accounts.find((account) => account.id === original.id)?.siteId, localSite.id);
  assert.deepEqual(state.sites, target.sites);
  assert.equal(localSite.timezone, 'US/Eastern');
});

test('a later invalid account leaves the destination entirely intact', () => {
  const source = seedState();
  const target = seedState();
  for (const siteId of ['anyrouter', 'superapi']) {
    createAccount(source, { name: '账号', siteId, loginMethod: 'manual' });
  }
  const backup = exportAccountBackup(source);
  backup.accounts[1].history = [
    { key: '2026-02-30', outcome: 'success', at: '2026-02-28T07:00:00Z' },
  ];
  const before = structuredClone(target);
  assert.throws(() => mergeAccountBackup(target, backup), /第 2 个账号无效/);
  assert.deepEqual(target, before);
});
