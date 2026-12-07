import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = resolve(repo, '../scratch');
const [executable, onlineCheck] = process.argv.slice(2);
if (!executable || (onlineCheck !== undefined && onlineCheck !== '--check-update')) {
  throw new Error('Usage: node scripts/packaged-smoke.mjs <Identity Hub.exe> [--check-update]');
}
const executablePath = resolve(executable);
await access(executablePath);
await mkdir(scratch, { recursive: true });
const scratchPath = await realpath(scratch);
const testRoot = await mkdtemp(resolve(scratchPath, 'packaged-smoke-'));
const dataRoot = resolve(testRoot, 'runtime');

const listener = createServer();
await new Promise((done, reject) => {
  listener.once('error', reject);
  listener.listen(0, '127.0.0.1', done);
});
const { port } = listener.address();
await new Promise((done) => listener.close(done));

const env = { ...process.env, IDENTITY_HUB_DEMO_PORT: String(port) };
delete env.ELECTRON_RUN_AS_NODE;
delete env.IDENTITY_HUB_E2E;

let instance;
let page;
const pageErrors = [];
async function launch(packaged, runtime) {
  instance = await _electron.launch({
    executablePath: packaged ? executablePath : electronPath,
    args: packaged ? [] : [repo],
    cwd: testRoot,
    artifactsDir: testRoot,
    env: { ...env, IDENTITY_HUB_DATA_DIR: runtime },
  });
  assert.equal(await instance.evaluate(({ app }) => app.isPackaged), packaged);
  if (packaged) {
    assert.match(
      await instance.evaluate(({ app }) => app.getAppPath()),
      /resources[\\/]app\.asar$/,
    );
  }
  assert.equal(
    await instance.evaluate(({ app }) => app.getPath('sessionData')),
    resolve(runtime, 'browser'),
  );
  page = await instance.firstWindow();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.getByRole('heading', { name: '账号工作台', exact: true }).waitFor();
}

try {
  const freshRoot = resolve(testRoot, 'fresh');
  await launch(true, freshRoot);
  await access(resolve(freshRoot, 'hub.sqlite'));
  await instance.close();
  instance = undefined;
  console.log('PASS packaged renderer and fresh runtime creation');

  await launch(false, dataRoot);
  await access(resolve(dataRoot, 'hub.sqlite'));
  const profileName = '安装版测试身份';
  const profileId = await page.evaluate((name) => window.hub.addProfile(name), profileName);
  const scenario = { profileId, url: `http://127.0.0.1:${port}/`, value: 'retained' };
  await instance.evaluate(async ({ session }, { profileId, url, value }) => {
    await session.fromPartition(`persist:${profileId}`).cookies.set({
      url,
      name: 'test_session',
      value,
      expirationDate: Math.floor(Date.now() / 1000) + 3600,
    });
  }, scenario);
  await instance.close();
  instance = undefined;

  await launch(true, dataRoot);
  const snapshot = await page.evaluate(() => window.hub.snapshot());
  assert.equal(snapshot.profiles.find((profile) => profile.id === profileId)?.name, profileName);
  assert.notEqual(snapshot.update.status, 'unavailable');
  assert.deepEqual(
    await instance.evaluate(async ({ session }, { profileId, url }) => {
      const cookies = await session
        .fromPartition(`persist:${profileId}`)
        .cookies.get({ url, name: 'test_session' });
      return cookies.map((cookie) => cookie.value);
    }, scenario),
    [scenario.value],
  );
  if (onlineCheck) {
    await page.evaluate(() => window.hub.checkForAppUpdate());
    const { update } = await page.evaluate(() => window.hub.snapshot());
    assert.ok(['current', 'available'].includes(update.status), JSON.stringify(update));
    console.log(`PASS GitHub update check (${update.status})`);
  }
  assert.deepEqual(pageErrors, []);
  console.log('PASS packaged app opens existing source-build SQLite and browser session');
} finally {
  if (instance) await instance.close();
  const actualTestRoot = await realpath(testRoot);
  const subpath = relative(scratchPath, actualTestRoot);
  if (subpath.startsWith('packaged-smoke-') && !isAbsolute(subpath)) {
    await rm(actualTestRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}
