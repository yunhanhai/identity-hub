import assert from 'node:assert/strict';
import { _electron } from 'playwright';
import electron from 'electron';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { startProviderFixture } from '../tests/provider-fixture.mjs';

const repo = resolve('.');
const scratch = resolve('../scratch');
const output = resolve('../artifacts/balance-overview');
await mkdir(scratch, { recursive: true });
await mkdir(output, { recursive: true });
const data = await mkdtemp(resolve(scratch, 'balances-e2e-'));
const fixture = await startProviderFixture(0);
const sessionFixture = await startProviderFixture(0);
sessionFixture.mode = 'session';
const env = {
  ...process.env,
  IDENTITY_HUB_DATA_DIR: data,
  IDENTITY_HUB_DEMO_PORT: '48768',
  IDENTITY_HUB_E2E: '1',
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
let page;
let releaseRead;
const errors = [];
const checks = [];
const launch = async () => {
  app = await _electron.launch({ executablePath: electron, args: [repo], cwd: repo, env });
  page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.getByRole('heading', { name: '全部站点', exact: true }).waitFor();
};
try {
  await launch();
  const overview = () => page.getByRole('region', { name: '余额总览', exact: true });
  assert.match(await overview().innerText(), /暂无余额数据/);
  const ids = await page.evaluate(async (origin) => {
    const snapshot = await window.hub.snapshot();
    const profile = snapshot.profiles[0];
    const site = await window.hub.addSite({
      name: '余额协议测试站',
      url: origin + '/console',
      kind: 'new-api',
      timezone: 'Asia/Shanghai',
    });
    const a = await window.hub.addAccount({
      siteId: site,
      identityId: profile.id,
      name: '工作余额',
      loginMethod: 'manual',
    });
    const b = await window.hub.addAccount({
      siteId: site,
      newProfileName: '财务余额身份',
      name: '财务余额',
      loginMethod: 'manual',
    });
    const c = await window.hub.addAccount({
      siteId: site,
      newProfileName: '未登录身份',
      name: '待绑定余额',
      loginMethod: 'manual',
    });
    const manual = await window.hub.addAccount({
      siteId: 'chatflows',
      newProfileName: '人工签到身份',
      name: '原站手动账号',
      loginMethod: 'manual',
    });
    return { site, a, b, c, manual };
  }, fixture.origin);
  await app.evaluate(async (_, ids) => {
    const h = globalThis.__hubTest;
    for (const [id, user] of [
      [ids.a, '101'],
      [ids.b, '202'],
    ]) {
      const a = h.store.state.accounts.find((a) => a.id === id);
      a.remoteUserId = user;
      a.needsBinding = true;
      await h.remote.session(a).cookies.set({
        url: h.store.state.sites.find((s) => s.id === ids.site).origin,
        name: 'fixture_user',
        value: user,
        httpOnly: true,
        expirationDate: Math.floor(Date.now() / 1000) + 3600,
      });
    }
  }, ids);
  await page.evaluate(async (ids) => {
    await window.hub.bindAccount(ids.a);
    await window.hub.bindAccount(ids.b);
  }, ids);
  await app.evaluate((_, ids) => {
    const h = globalThis.__hubTest;
    const a = h.store.state.accounts.find((a) => a.id === ids.a);
    const b = h.store.state.accounts.find((a) => a.id === ids.b);
    a.balanceUpdatedAt = new Date(Date.now() - 3600000).toISOString();
    a.block = 'uncertain';
    a.enabled = false;
    a.history = [{ key: '2026-12-17', outcome: 'unknown', at: new Date().toISOString() }];
    b.quota = 0;
    h.store.save();
    h.main.webContents.send('hub:changed');
  }, ids);
  await overview()
    .getByRole('button', { name: /2 个站点/ })
    .click();
  const row = page
    .locator('.balance-site')
    .filter({ has: page.getByRole('button', { name: '余额协议测试站', exact: true }) });
  await row.getByText('额度单位设置', { exact: true }).click();
  await row.getByRole('spinbutton', { name: '余额协议测试站换算比例', exact: true }).fill('500000');
  await row.getByRole('button', { name: '保存换算', exact: true }).click();
  await row.getByRole('status').filter({ hasText: '换算设置已保存' }).waitFor();
  assert.match(await overview().innerText(), /1\.00/);
  checks.push(
    'last-known subtotal, stale count, zero balance and missing coverage are visible with an explicit unit',
  );
  await overview()
    .getByRole('button', { name: /待刷新/ })
    .click();
  assert.equal(await page.locator('[data-account]').count(), 1);
  assert.ok(await page.locator(`[data-account="${ids.a}"]`).isVisible());
  await overview()
    .getByRole('button', { name: /无数据/ })
    .click();
  assert.equal(await page.locator('[data-account]').count(), 2);
  await overview()
    .getByRole('button', { name: /有读数/ })
    .click();
  assert.equal(await page.locator('[data-account]').count(), 2);
  await overview().getByRole('button', { name: '隐藏余额', exact: true }).click();
  assert.ok(!(await overview().innerText()).includes('1.00'));
  await overview().getByRole('button', { name: '显示余额', exact: true }).click();
  await overview()
    .getByRole('button', { name: /收起明细/ })
    .click();
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({ path: resolve(output, 'desktop.png') });
  checks.push(
    'coverage buttons filter accounts and the privacy control hides total and site amounts',
  );
  const preserved = await app.evaluate((_, id) => {
    const a = globalThis.__hubTest.store.state.accounts.find((a) => a.id === id);
    return { block: a.block, enabled: a.enabled, history: a.history, message: a.message };
  }, ids.a);
  fixture.quotas.set('101', 750000);
  fixture.quotas.set('202', 0);
  const start = fixture.requests.length;
  await overview().getByRole('button', { name: '刷新余额', exact: true }).click();
  await page
    .getByRole('status')
    .getByText(/余额刷新：更新 2 个，失败 0 个，跳过 2 个/)
    .waitFor();
  assert.equal(fixture.attempts.size, 0);
  assert.ok(fixture.requests.slice(start).every((r) => r.method === 'GET'));
  const after = await app.evaluate((_, id) => {
    const a = globalThis.__hubTest.store.state.accounts.find((a) => a.id === id);
    return { block: a.block, enabled: a.enabled, history: a.history, message: a.message };
  }, ids.a);
  assert.deepEqual(after, preserved);
  checks.push(
    'read-only refresh stays within isolated sessions and preserves pause, unknown check-in and history',
  );
  const prior = (await page.evaluate(() => window.hub.snapshot())).accounts.find(
    (a) => a.id === ids.a,
  );
  fixture.mode = 'wrong';
  await page.evaluate((ids) => window.hub.refreshBalances([ids.a]), ids);
  const failed = (await page.evaluate(() => window.hub.snapshot())).accounts.find(
    (a) => a.id === ids.a,
  );
  assert.equal(failed.quota, prior.quota);
  assert.equal(failed.balanceUpdatedAt, prior.balanceUpdatedAt);
  assert.equal(failed.balanceRefresh.status, 'error');
  assert.equal(failed.block, 'uncertain');
  fixture.mode = 'normal';
  fixture.quotas.set('101', null);
  await page.evaluate((ids) => window.hub.refreshBalances([ids.a]), ids);
  const missing = (await page.evaluate(() => window.hub.snapshot())).accounts.find(
    (a) => a.id === ids.a,
  );
  assert.equal(missing.quota, prior.quota);
  assert.equal(missing.balanceUpdatedAt, prior.balanceUpdatedAt);
  checks.push(
    'wrong identity and missing quota preserve the exact last value and original observation time',
  );
  await overview()
    .getByRole('button', { name: /查看明细/ })
    .click();
  await row.locator('.balance-account-details > summary').click();
  const accountRows = () =>
    page.getByRole('list', { name: '余额协议测试站账号余额明细', exact: true });
  const accountA = () =>
    accountRows()
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: '查看工作余额账号详情', exact: true }) });
  assert.match(await accountA().innerText(), /未返回有效余额/);
  const singleStart = fixture.requests.length;
  fixture.quotas.set('101', 5);
  await accountRows().getByRole('button', { name: '刷新工作余额余额', exact: true }).click();
  await page
    .getByRole('status')
    .getByText(/余额刷新：更新 1 个/)
    .waitFor();
  assert.match(await accountA().innerText(), /<.*0\.0001/);
  assert.ok(
    fixture.requests
      .slice(singleStart)
      .filter((r) => r.path === '/api/user/self')
      .every((r) => r.user === '101'),
  );
  await overview().screenshot({ path: resolve(output, 'accounts.png') });
  await overview().getByRole('button', { name: '隐藏余额', exact: true }).click();
  const detailTrigger = accountA().getByRole('button', {
    name: '查看工作余额账号详情',
    exact: true,
  });
  await detailTrigger.focus();
  await detailTrigger.press('Enter');
  const detail = page.getByRole('dialog');
  assert.match(await detail.innerText(), /站点剩余额度：.*••••••/);
  assert.ok(!(await detail.innerText()).includes('0.0001'));
  await page.screenshot({ path: resolve(output, 'account-hidden.png') });
  await page.keyboard.press('Escape');
  await detail.waitFor({ state: 'hidden' });
  assert.ok(await detailTrigger.evaluate((element) => document.activeElement === element));
  await page.getByRole('button', { name: '模型测试', exact: true }).click();
  await page.getByRole('button', { name: '账号工作台', exact: true }).click();
  assert.ok(await overview().getByRole('button', { name: '显示余额', exact: true }).isVisible());
  await overview().getByRole('button', { name: '显示余额', exact: true }).click();
  checks.push(
    'account-level errors offer one-account retry, tiny non-zero values stay visible and hidden balances survive navigation and account details',
  );
  const beforeStop = (await page.evaluate(() => window.hub.snapshot())).accounts.find(
    (a) => a.id === ids.b,
  );
  fixture.balanceReadGate = new Promise((resolve) => {
    releaseRead = resolve;
  });
  fixture.quotas.set('101', 750000);
  const stoppedStart = fixture.requests.length;
  // The network gate holds the first real read while the UI exposes progress and stop.
  await overview().getByRole('button', { name: '刷新余额', exact: true }).click();
  await overview()
    .getByRole('status')
    .filter({ hasText: /已完成 0 \/ 4/ })
    .waitFor();
  await overview().getByRole('button', { name: '停止后续刷新', exact: true }).click();
  await overview().getByRole('status').filter({ hasText: '已请求停止' }).waitFor();
  await overview().screenshot({ path: resolve(output, 'stopping.png') });
  releaseRead();
  fixture.balanceReadGate = null;
  await page
    .getByRole('status')
    .getByText(/已停止，3 个尚未刷新/)
    .waitFor();
  const afterStop = (await page.evaluate(() => window.hub.snapshot())).accounts.find(
    (a) => a.id === ids.b,
  );
  assert.deepEqual(afterStop, beforeStop);
  assert.equal(
    fixture.requests.slice(stoppedStart).filter((r) => r.path === '/api/user/self').length,
    1,
  );
  assert.equal((await page.evaluate(() => window.hub.snapshot())).balanceRefresh, undefined);
  checks.push(
    'progress and stop save the in-flight read while leaving all later accounts untouched',
  );
  fixture.quotas.set('101', 750000);
  await page.evaluate((ids) => window.hub.openIdentity(ids.a), ids);
  await page.evaluate((ids) => window.hub.refreshBalances([ids.a]), ids);
  assert.match(
    (await page.evaluate(() => window.hub.snapshot())).accounts.find((a) => a.id === ids.a)
      .balanceRefresh.message,
    /关闭/,
  );
  await app.evaluate((_, id) => globalThis.__hubTest.remote.windows.get(id).window.close(), ids.a);
  await overview()
    .getByRole('button', { name: /查看明细/ })
    .click();
  await row.locator('.balance-account-details > summary').click();
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setMinimumSize(360, 640);
    w.setContentSize(360, 844);
  });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: resolve(output, 'narrow.png'), fullPage: true });
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setMinimumSize(320, 640);
    w.setContentSize(320, 844);
  });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  checks.push(
    'open identity blocks background reads and 360px / 320px controls have no page overflow',
  );
  await app.close();
  app = undefined;
  await launch();
  const restored = (await page.evaluate(() => window.hub.snapshot())).sites.find(
    (s) => s.id === ids.site,
  );
  assert.deepEqual(restored.balanceUnit, { currency: 'USD', quotaPerUnit: 500000 });
  assert.equal(
    (await page.evaluate(() => window.hub.snapshot())).accounts.find((a) => a.id === ids.a).quota,
    750000,
  );
  assert.deepEqual(errors, []);
  checks.push('unit settings and last-known data survive a full restart without renderer errors');
  const persistedCookie = await app.evaluate(async (_, id) => {
    const h = globalThis.__hubTest;
    const a = h.store.state.accounts.find((a) => a.id === id);
    const cookies = await h.remote.session(a).cookies.get({ name: 'fixture_user' });
    return cookies[0]?.value;
  }, ids.a);
  assert.equal(persistedCookie, '101');
  const sessionIds = await page.evaluate(async (origin) => {
    const siteId = await window.hub.addSite({
      name: '续期余额测试站',
      url: origin + '/dashboard',
      kind: 'new-api-session',
      timezone: 'Asia/Shanghai',
    });
    const a = await window.hub.addAccount({
      siteId,
      newProfileName: '续期工作身份',
      name: '续期余额 A',
      loginMethod: 'manual',
    });
    const b = await window.hub.addAccount({
      siteId,
      newProfileName: '续期财务身份',
      name: '续期余额 B',
      loginMethod: 'manual',
    });
    return [a, b];
  }, sessionFixture.origin);
  await app.evaluate(
    async (_, { ids, origin }) => {
      const h = globalThis.__hubTest;
      for (const [i, id] of ids.entries()) {
        const a = h.store.state.accounts.find((a) => a.id === id);
        a.remoteUserId = i === 0 ? '101' : '202';
        a.needsBinding = true;
        await h.remote.session(a).cookies.set({
          url: origin,
          name: 'fixture_user',
          value: a.remoteUserId,
          httpOnly: true,
        });
      }
    },
    { ids: sessionIds, origin: sessionFixture.origin },
  );
  await page.evaluate(async (ids) => {
    for (const id of ids) await window.hub.bindAccount(id);
  }, sessionIds);
  sessionFixture.quotas.set('101', 400000);
  sessionFixture.quotas.set('202', 600000);
  const sessionStart = sessionFixture.requests.length;
  const renewed = await page.evaluate((ids) => window.hub.refreshBalances(ids), sessionIds);
  assert.deepEqual(renewed, { updated: 2, failed: 0, skipped: 0 });
  const renewedAccounts = (await page.evaluate(() => window.hub.snapshot())).accounts.filter((a) =>
    sessionIds.includes(a.id),
  );
  assert.deepEqual(
    renewedAccounts.map((a) => a.quota),
    [400000, 600000],
  );
  assert.ok(
    sessionFixture.requests
      .slice(sessionStart)
      .filter((r) => r.method === 'POST')
      .every((r) => r.path === '/api/user/auth/refresh'),
  );
  assert.equal(sessionFixture.attempts.size, 0);
  checks.push(
    'session-authenticated sites renew each isolated identity before reading, with no sign-in or reward submission',
  );
  const queuedBeforeQuit = (await page.evaluate(() => window.hub.snapshot())).accounts.find(
    (a) => a.id === ids.b,
  );
  fixture.quotas.set('101', 900000);
  fixture.balanceReadGate = new Promise((resolve) => {
    releaseRead = resolve;
  });
  const quitStart = fixture.requests.length;
  // Start through the real IPC, but keep its promise separate so tray exit can run.
  const refreshing = page
    .evaluate((ids) => window.hub.refreshBalances([ids.a, ids.b]), ids)
    .then(
      (result) => ({ result }),
      (error) => ({ error: error.message }),
    );
  await overview()
    .getByRole('status')
    .filter({ hasText: /已完成 0 \/ 2/ })
    .waitFor();
  const closed = app.waitForEvent('close', { timeout: 15000 });
  const quitting = await app.evaluate(() => {
    const h = globalThis.__hubTest;
    h.desktopTray.quit();
    return h.desktopTray.quitting;
  });
  assert.equal(quitting, true);
  assert.equal(
    await app.evaluate(() => globalThis.__hubTest.scheduler.busy),
    true,
    'tray exit must wait for the current balance read',
  );
  releaseRead();
  fixture.balanceReadGate = null;
  await closed;
  app = undefined;
  // Closing the app may dispose the renderer before the IPC result is delivered.
  const exitResult = await refreshing;
  if (exitResult.error)
    assert.match(exitResult.error, /Target page, context or browser has been closed/);
  else assert.deepEqual(exitResult.result, { updated: 1, failed: 0, skipped: 0, remaining: 1 });
  const exitReads = fixture.requests.slice(quitStart).filter((r) => r.path === '/api/user/self');
  assert.deepEqual(
    exitReads.map((r) => r.user),
    ['101'],
  );
  await launch();
  const persistedAfterQuit = await page.evaluate(() => window.hub.snapshot());
  assert.equal(persistedAfterQuit.accounts.find((a) => a.id === ids.a).quota, 900000);
  assert.deepEqual(
    persistedAfterQuit.accounts.find((a) => a.id === ids.b),
    queuedBeforeQuit,
  );
  assert.equal(persistedAfterQuit.balanceRefresh, undefined);
  assert.equal(persistedAfterQuit.busy, false);
  assert.deepEqual(errors, []);
  checks.push(
    'tray exit during a balance refresh saves the current read, skips queued accounts and restores a usable app on restart',
  );
  await writeFile(
    resolve(output, 'verification.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        checks,
        scope: 'Local protocol fixture with disposable profiles; no real accounts accessed',
      },
      null,
      2,
    ),
  );
  console.log(`PASS ${checks.length} balance overview integration scenarios`);
} finally {
  releaseRead?.();
  fixture.balanceReadGate = null;
  await app?.close();
  await fixture.close();
  await sessionFixture.close();
  const child = relative(scratch, data);
  if (child && !child.startsWith('..') && !isAbsolute(child))
    await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
