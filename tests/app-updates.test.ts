import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { AppUpdates } from '../src/electron/app-updates.ts';
import type { AppUpdate } from '../src/core/types.ts';

function fixture() {
  const events = new EventEmitter();
  const actions: string[] = [];
  const states: AppUpdate[] = [];
  const updater = Object.assign(events, {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    async checkForUpdates() {
      actions.push('check');
      return {
        isUpdateAvailable: true,
        updateInfo: { version: '0.8.1' },
      };
    },
    async downloadUpdate() {
      actions.push('download');
      events.emit('download-progress', { percent: 48.8 });
      return ['fixture.exe'];
    },
    quitAndInstall() {
      actions.push('install');
    },
  });
  const updates = new AppUpdates(updater, () => states.push(updates.state));
  return { updater, updates, states, actions };
}

test('updates check, download and install only after explicit requests and data save', async () => {
  const { updater, updates, states, actions } = fixture();
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  await updates.download();
  await updates.install(async () => {
    actions.push('save');
  });
  assert.equal(actions.length, 0);
  await Promise.all([updates.check(), updates.check()]);
  assert.deepEqual(updates.state, { status: 'available', version: '0.8.1' });
  assert.deepEqual(actions, ['check']);
  await updates.download();
  assert.ok(states.some((state) => state.status === 'downloading' && state.percent === 48));
  assert.deepEqual(updates.state, { status: 'ready', version: '0.8.1' });
  await assert.rejects(
    updates.install(async () => {
      throw new Error('save failed');
    }),
    /save failed/,
  );
  assert.deepEqual(actions, ['check', 'download']);
  await updates.install(async () => {
    actions.push('save');
  });
  assert.deepEqual(actions, ['check', 'download', 'save', 'install']);
  updater.emit('error', new Error('unable to start fixture installer'));
  assert.equal(updates.state.status, 'error');
});

test('download failure is recoverable and development builds offer no updates', async () => {
  const { updater, updates } = fixture();
  await updates.check();
  updater.downloadUpdate = async () => {
    throw new Error('network error');
  };
  await updates.download();
  assert.equal(updates.state.status, 'error');
  await updates.check();
  assert.equal(updates.state.status, 'available');

  const development = new AppUpdates(undefined, () => assert.fail('update should be unavailable'));
  await development.check();
  assert.equal(development.state.status, 'unavailable');
});
