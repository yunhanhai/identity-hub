import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = resolve(repo, '../scratch');
const [executable, ...options] = process.argv.slice(2);
const onlineCheck = options.includes('--check-update');
const previousIndex = options.indexOf('--previous');
const previousExecutable = previousIndex < 0 ? undefined : options[previousIndex + 1];
if (
  !executable ||
  options.some(
    (option, index) =>
      option !== '--check-update' &&
      option !== '--previous' &&
      !(previousIndex >= 0 && index === previousIndex + 1),
  ) ||
  (previousIndex >= 0 && (!previousExecutable || previousExecutable.startsWith('--')))
) {
  throw new Error(
    'Usage: node scripts/packaged-smoke.mjs <Identity Hub.exe> [--check-update] [--previous <older Identity Hub.exe>]',
  );
}
const executablePath = resolve(executable);
await access(executablePath);
if (previousExecutable) await access(resolve(previousExecutable));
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
async function launch(packaged, runtime, target = executablePath) {
  instance = await _electron.launch({
    executablePath: packaged ? target : electronPath,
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

  await launch(
    Boolean(previousExecutable),
    dataRoot,
    previousExecutable && resolve(previousExecutable),
  );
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
  const previousAccount = await page.evaluate(
    (identityId) =>
      window.hub.addAccount({
        identityId,
        siteId: 'anyrouter',
        name: '升级保留账号',
        loginMethod: 'manual',
      }),
    profileId,
  );
  await instance.close();
  instance = undefined;

  await launch(true, dataRoot);
  const snapshot = await page.evaluate(() => window.hub.snapshot());
  assert.equal(snapshot.profiles.find((profile) => profile.id === profileId)?.name, profileName);
  assert.equal(
    snapshot.accounts.find((account) => account.id === previousAccount)?.identityId,
    profileId,
  );
  assert.notEqual(snapshot.update.status, 'unavailable');
  await page.getByRole('region', { name: '余额总览', exact: true }).waitFor();
  await page.getByRole('button', { name: '模型测试', exact: true }).click();
  await page.getByRole('heading', { name: '模型测试', exact: true }).waitFor();
  const prompts = page.getByRole('combobox', { name: '测试提示词', exact: true });
  await prompts.selectOption('json');
  assert.match(
    await page.getByRole('textbox', { name: '将发送的提示词', exact: true }).inputValue(),
    /合法 JSON/,
  );
  const runner = page.getByRole('combobox', { name: '测试方式', exact: true });
  await runner.selectOption('claude-cli');
  assert.match(await page.locator('.model-request-preview').innerText(), /Anthropic Messages/);
  await runner.selectOption('codex-cli');
  assert.match(await page.locator('.model-request-preview').innerText(), /OpenAI Responses/);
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
  console.log(
    `PASS packaged app opens existing ${previousExecutable ? 'older installed-version' : 'source-build'} SQLite, account and browser session`,
  );
  console.log('PASS packaged balance overview, selectable prompts and native CLI protocol presets');
} finally {
  if (instance) await instance.close();
  const actualTestRoot = await realpath(testRoot);
  const subpath = relative(scratchPath, actualTestRoot);
  if (subpath.startsWith('packaged-smoke-') && !isAbsolute(subpath)) {
    await rm(actualTestRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}
