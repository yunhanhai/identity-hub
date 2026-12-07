import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { resolveDataRoot } from '../src/electron/data-path.ts';

const appPath = resolve('identity-hub', 'repo');
const appDataPath = resolve('user', 'AppData', 'Roaming');

test('a source checkout uses its existing sibling runtime directory', () => {
  assert.equal(
    resolveDataRoot({ appPath, appDataPath, isPackaged: false }),
    resolve(appPath, '..', 'runtime'),
  );
});

test('a packaged app uses the same user runtime across installation locations', () => {
  const expected = resolve(appDataPath, 'Identity Hub', 'runtime');
  for (const installDir of ['Program Files', 'Programs']) {
    assert.equal(
      resolveDataRoot({
        appPath: resolve(installDir, 'Identity Hub', 'resources', 'app.asar'),
        appDataPath,
        isPackaged: true,
      }),
      expected,
    );
  }
});

test('an explicit runtime directory takes precedence in both source and installed builds', () => {
  const existing = resolve(appPath, '..', 'runtime');
  for (const isPackaged of [false, true]) {
    assert.equal(
      resolveDataRoot({ appPath, appDataPath, isPackaged, override: existing }),
      existing,
    );
  }
});
