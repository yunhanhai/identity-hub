import { _electron } from 'playwright';
import electron from 'electron';
import { startLoginFixture, startProviderFixture } from '../tests/provider-fixture.mjs';
import { mkdtemp, mkdir, rm, writeFile, stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { resolve, relative, isAbsolute } from 'node:path';
import assert from 'node:assert/strict';

const repo = resolve('.');
const scratch = resolve('../scratch');
await mkdir(scratch, { recursive: true });
const data = await mkdtemp(resolve(scratch, 'provider-e2e-'));
const fixture = await startProviderFixture();
const second = await startProviderFixture(0, 'localhost');
const provider = await startLoginFixture(
  [fixture.origin, second.origin].map((origin) => origin + '/oauth/github'),
);
fixture.oauthTarget = second.oauthTarget = provider.url;
const env = {
  ...process.env,
  IDENTITY_HUB_E2E: '1',
  IDENTITY_HUB_DATA_DIR: data,
  IDENTITY_HUB_DEMO_PORT: '48766',
};
delete env.ELECTRON_RUN_AS_NODE;
let app = await _electron.launch({ executablePath: electron, args: [repo], cwd: repo, env });
let page = await app.firstWindow();
const checks = [];
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const state = () => page.evaluate(() => window.hub.snapshot());
async function waitFor(check, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error('condition timed out');
}
async function run(id, timeout) {
  await page.evaluate((id) => window.hub.run('selected', [id]), id);
  await waitFor(async () => !(await state()).busy, timeout);
}
async function note(label, fn) {
  await fn();
  checks.push(label);
  console.log('PASS ' + label);
}
async function reopen() {
  app = await _electron.launch({ executablePath: electron, args: [repo], cwd: repo, env });
  page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.getByRole('heading', { name: '账号工作台', exact: true }).waitFor();
}
async function waitForSite(id, origin) {
  await waitFor(() =>
    app.evaluate(
      (_, { id, origin }) => {
        const web = globalThis.__hubTest.remote.windows.get(id)?.web;
        return web && web.getURL().startsWith(origin + '/') && !web.isLoadingMainFrame();
      },
      { id, origin },
    ),
  );
}
async function openLogin(id, user) {
  await page.evaluate((id) => window.hub.openIdentity(id), id);
  await waitForSite(id, fixture.origin);
  await app.evaluate(
    async (_, { id, user }) => {
      const hub = globalThis.__hubTest;
      const web = hub.remote.windows.get(id).web;
      await web.executeJavaScript(
        `document.querySelector('${user === '101' ? '#a' : '#b'}').click()`,
      );
    },
    { id, user },
  );
  await waitFor(() => app.evaluate((_, id) => globalThis.__hubTest.remote.proofs.has(id), id));
}
async function closeIdentity(id) {
  await app.evaluate((_, id) => {
    const hub = globalThis.__hubTest;
    hub.remote.windows.get(id).window.close();
  }, id);
  await waitFor(() => app.evaluate((_, id) => !globalThis.__hubTest.remote.windows.has(id), id));
}
async function authorize(id, profileName, siteName, user, promptExpected, origin) {
  await waitForSite(id, origin);
  await app.evaluate(async (_, id) => {
    const entry = globalThis.__hubTest.remote.windows.get(id);
    for (const child of entry.popups) child.close();
    globalThis.__hubTest.remote.proofs.delete(id);
    await entry.web.executeJavaScript("document.querySelector('#authorize').click()", true);
  }, id);
  if (promptExpected) {
    await waitFor(() =>
      app.evaluate(
        (_, { id, url }) =>
          [...globalThis.__hubTest.remote.windows.get(id).popups].some((w) =>
            w.webContents.getURL().startsWith(url),
          ),
        { id, url: provider.url },
      ),
    );
    const title = await app.evaluate(
      async (_, { id, user }) => {
        const win = [...globalThis.__hubTest.remote.windows.get(id).popups][0];
        const web = win.webContents;
        await web.executeJavaScript("document.title = '外部页面标题'");
        const title = win.getTitle();
        await web.executeJavaScript(`document.querySelector('#u${user}').click()`, true);
        return title;
      },
      { id, user },
    );
    assert.ok(title.startsWith(`【${profileName}】${siteName} · 授权窗口`), title);
  }
  await waitFor(() =>
    app.evaluate(
      (_, { id, user, origin }) => {
        const proof = globalThis.__hubTest.remote.proofs.get(id);
        return proof?.user.id === user && proof.origin === origin;
      },
      { id, user, origin },
    ),
  );
  const result = await app.evaluate(async (_, id) => {
    const entry = globalThis.__hubTest.remote.windows.get(id);
    const child = [...entry.popups][0];
    return {
      browser: child.webContents.session === entry.web.session,
      remoteBridge: await child.webContents.executeJavaScript('typeof window.hub'),
      title: child.getTitle(),
    };
  }, id);
  assert.equal(result.browser, true);
  assert.equal(result.remoteBridge, 'undefined');
  assert.ok(result.title.startsWith(`【${profileName}】${siteName} · 授权窗口`));
}
try {
  await page.getByRole('heading', { name: '账号工作台', exact: true }).waitFor();
  let siteId, a, b, workSecond;
  await note('create site from UI, then create two independent accounts', async () => {
    await page.getByRole('button', { name: '添加站点', exact: true }).click();
    await page.getByLabel('站点名称', { exact: true }).fill('协议测试站点');
    await page.getByLabel('网站地址', { exact: true }).fill(fixture.origin + '/console');
    await page.getByRole('button', { name: '保存站点', exact: true }).click();
    await waitFor(async () =>
      Boolean((await state()).sites.find((s) => s.origin === fixture.origin)),
    );
    siteId = (await state()).sites.find((s) => s.origin === fixture.origin).id;
    for (const [name, profile] of [
      ['真实流程 A', '工作'],
      ['真实流程 B', '财务'],
    ]) {
      await page.getByRole('button', { name: '添加账号', exact: true }).click();
      await page.getByLabel('浏览器身份', { exact: true }).selectOption({ label: profile });
      await page.getByLabel('账号备注', { exact: true }).fill(name);
      if (profile === '财务') {
        await page.getByLabel('签到方式', { exact: true }).selectOption('refresh');
        await page.getByLabel('刷新次数', { exact: true }).selectOption('5');
      }
      await page.getByRole('button', { name: '关联账号', exact: true }).click();
      if (profile === '财务') {
        assert.equal(
          await page.getByRole('dialog').getByLabel('刷新次数', { exact: true }).inputValue(),
          '5',
        );
        await page.getByRole('dialog').getByLabel('签到方式', { exact: true }).selectOption('api');
        await page.getByRole('status').getByText('签到方式已保存。').waitFor();
      }
      await page.getByRole('button', { name: '关闭账号详情', exact: true }).click();
    }
    const accounts = (await state()).accounts.filter((a) => a.siteId === siteId);
    assert.equal(accounts.length, 2);
    [a, b] = accounts;
    assert.notEqual(a.identityId, b.identityId);
  });
  await note(
    'binding saves the browser session, allows retry after a write failure, and rejects duplicates',
    async () => {
      await openLogin(a.id, '101');
      await page.getByRole('button', { name: '真实流程 A详情', exact: true }).press('Enter');
      const dialog = page.getByRole('dialog');
      const bind = dialog.getByRole('button', { name: '核验并绑定账号' });
      await app.evaluate((_, id) => {
        const cookies = globalThis.__hubTest.remote.windows.get(id).web.session.cookies;
        const nativeFlush = cookies.flushStore.bind(cookies);
        cookies.flushStore = async () => {
          cookies.flushStore = nativeFlush;
          throw new Error('fixture write failure');
        };
      }, a.id);
      await bind.press('Enter');
      await dialog
        .getByRole('alert')
        .getByText(/浏览器会话保存失败/)
        .waitFor();
      assert.equal((await state()).accounts.find((x) => x.id === a.id).remoteUserId, '');
      await bind.press('Enter');
      await dialog.getByRole('status').getByText('账号身份已核验并绑定。').waitFor();
      await page.keyboard.press('Escape');
      await closeIdentity(a.id);
      await openLogin(b.id, '101');
      await page.getByRole('button', { name: '真实流程 B详情', exact: true }).press('Enter');
      await bind.press('Enter');
      const failedBind = dialog.getByRole('alert');
      await failedBind.waitFor();
      assert.match(await failedBind.innerText(), /已经绑定/);
      await waitFor(() => failedBind.evaluate((el) => document.activeElement === el));
      assert.equal((await state()).accounts.find((x) => x.id === b.id).remoteUserId, '');
      await page.keyboard.press('Escape');
      await app.evaluate((_, id) => globalThis.__hubTest.remote.proofs.delete(id), b.id);
      await app.evaluate(async (_, id) => {
        const hub = globalThis.__hubTest;
        await hub.remote.windows
          .get(id)
          .web.executeJavaScript("document.querySelector('#b').click()");
      }, b.id);
      await waitFor(() =>
        app.evaluate(
          (_, id) => globalThis.__hubTest.remote.proofs.get(id)?.user.id === '202',
          b.id,
        ),
      );
      const accountRow = page.locator(`[data-account="${b.id}"]`);
      await accountRow.getByRole('button', { name: '核验并绑定账号', exact: true }).press('Enter');
      await page.getByRole('status').getByText('账号身份已核验并绑定。').waitFor();
      await closeIdentity(b.id);
      assert.equal((await state()).accounts.find((x) => x.id === a.id).remoteUserId, '101');
      assert.equal((await state()).accounts.find((x) => x.id === b.id).remoteUserId, '202');
    },
  );
  await note('HTML verification does not submit a mutation', async () => {
    fixture.mode = 'html';
    await run(a.id);
    assert.equal(fixture.attempts.get('101'), undefined);
    assert.equal((await state()).accounts.find((x) => x.id === a.id).block, 'verification');
    fixture.mode = 'normal';
    await page.evaluate((id) => window.hub.verify(id), a.id);
  });
  await note(
    'an open bound page refreshes exactly three times at the requested interval and stops for the day without claiming success',
    async () => {
      await page.evaluate(
        (id) => window.hub.setCheckin(id, { method: 'refresh', refreshCount: 3 }),
        a.id,
      );
      await page.evaluate((id) => window.hub.openIdentity(id), a.id);
      await waitForSite(a.id, fixture.origin);
      await app.evaluate(
        async (_, { id, origin }) => {
          await globalThis.__hubTest.remote.windows.get(id).web.loadURL(origin + '/console/log');
        },
        { id: a.id, origin: fixture.origin },
      );
      fixture.requests.length = 0;
      await run(a.id, 65000);
      const refreshed = (await state()).accounts.find((x) => x.id === a.id);
      assert.equal(refreshed.today, 'refreshed', refreshed.message);
      assert.equal(refreshed.lastSuccessAt, null);
      const requests = fixture.requests.filter((r) => r.path === '/console/log');
      assert.equal(requests.length, 3);
      assert.ok(requests.slice(1).every((r, i) => r.at - requests[i].at >= 9900));
      assert.equal(
        await app.evaluate(
          (_, id) =>
            globalThis.__hubTest.remote.windows
              .get(id)
              .web.executeJavaScript("performance.getEntriesByType('navigation')[0].type"),
          a.id,
        ),
        'reload',
      );
      assert.ok(fixture.requests.every((r) => r.method === 'GET' && r.path !== '/api/user/logout'));
      await run(a.id);
      assert.equal(fixture.requests.filter((r) => r.path === '/console/log').length, 3);
      await closeIdentity(a.id);
      await page.evaluate(
        (id) => window.hub.setCheckin(id, { method: 'api', refreshCount: 3 }),
        a.id,
      );
      assert.equal((await state()).accounts.find((x) => x.id === b.id).checkin.method, 'api');
    },
  );
  await note(
    'a closed account uses its saved console page and only a verified site response confirms refresh check-in',
    async () => {
      fixture.mode = 'refresh-confirm';
      fixture.requests.length = 0;
      await page.evaluate(
        (id) => window.hub.setCheckin(id, { method: 'refresh', refreshCount: 5 }),
        b.id,
      );
      await run(b.id);
      assert.equal((await state()).accounts.find((x) => x.id === b.id).today, 'success');
      assert.equal(fixture.requests.filter((r) => r.path === '/console').length, 2);
      assert.equal(fixture.requests.filter((r) => r.path === '/fixture-reload-confirm').length, 1);
      assert.ok(fixture.requests.every((r) => r.method === 'GET' && r.path !== '/api/user/logout'));
      fixture.mode = 'normal';
      fixture.checked.delete('202');
      await app.evaluate((_, id) => {
        const a = globalThis.__hubTest.store.state.accounts.find((x) => x.id === id);
        a.history = [];
        a.lastSuccessAt = null;
      }, b.id);
      await page.evaluate(
        (id) => window.hub.setCheckin(id, { method: 'api', refreshCount: 5 }),
        b.id,
      );
    },
  );
  await note(
    'a slow optional page resource does not prevent a valid identity readback',
    async () => {
      fixture.mode = 'slow-resource';
      const before = Date.now();
      await page.evaluate((id) => window.hub.verify(id), a.id);
      assert.equal((await state()).accounts.find((x) => x.id === a.id).block, null);
      assert.ok(Date.now() - before < 12000);
      const opening = Date.now();
      await page.evaluate((id) => window.hub.openIdentity(id), a.id);
      await page.evaluate((id) => window.hub.openIdentity(id), b.id);
      assert.ok(
        Date.now() - opening < 12000,
        'another identity can open while the first page is loading',
      );
      assert.deepEqual(new Set((await state()).openAccountIds), new Set([a.id, b.id]));
      await closeIdentity(a.id);
      await closeIdentity(b.id);
      fixture.mode = 'normal';
    },
  );
  await note('rate limit honors cooldown and then retries safely', async () => {
    fixture.mode = 'rate';
    await run(a.id);
    const before = fixture.attempts.get('101');
    await run(a.id);
    assert.equal(fixture.attempts.get('101'), before);
    fixture.mode = 'normal';
    await new Promise((r) => setTimeout(r, 1100));
    await run(a.id);
    assert.equal((await state()).accounts.find((x) => x.id === a.id).today, 'success');
  });
  await note(
    'AnyRouter remains protected until the user records the site result, which survives restart',
    async () => {
      await app.evaluate((_, id) => {
        globalThis.__hubTest.store.state.sites.find((s) => s.id === id).kind = 'anyrouter';
      }, siteId);
      fixture.mode = 'unknown';
      await run(b.id);
      const submitted = await state();
      const batchId = submitted.batches.at(-1).id;
      assert.equal(submitted.accounts.find((x) => x.id === b.id).block, 'uncertain');
      await page.getByRole('button', { name: /执行记录/ }).click();
      const row = page.locator(
        `[data-history-batch="${batchId}"] [data-history-account="${b.id}"]`,
      );
      await row.getByText(/请在本站查看签到结果/).waitFor();
      assert.equal(await row.getByRole('button', { name: '补签此账号' }).count(), 0);
      assert.equal(await row.getByRole('button', { name: '核实签到状态' }).count(), 0);
      const before = fixture.attempts.get('202');
      await row.getByRole('button', { name: '打开身份', exact: true }).press('Enter');
      await waitForSite(b.id, fixture.origin);
      await closeIdentity(b.id);
      await assert.rejects(
        () => page.evaluate((id) => window.hub.verify(id), b.id),
        /此站点暂不支持自动核实/,
      );
      await page.evaluate((id) => window.hub.bindAccount(id), b.id);
      assert.equal((await state()).accounts.find((x) => x.id === b.id).block, 'uncertain');
      await run(b.id);
      assert.equal(fixture.attempts.get('202'), before);
      assert.ok(fixture.checked.has('202'));

      await app.evaluate(() => {
        globalThis.__hubTest.main.setContentSize(360, 720);
      });
      await page.waitForFunction(() => innerWidth === 360);
      const action = row.getByRole('button', { name: '记录原站核实结果', exact: true });
      await action.press('Enter');
      const dialog = page.getByRole('dialog');
      const choice = dialog.getByRole('combobox', { name: '原站显示' });
      const save = dialog.getByRole('button', { name: '保存核实结果' });
      assert.ok(await choice.evaluate((el) => el === document.activeElement));
      assert.ok(await save.isDisabled());
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await action.evaluate((el) => el === document.activeElement));

      await action.press('Enter');
      await page.keyboard.press('ArrowDown');
      assert.equal(await choice.inputValue(), 'checked');
      assert.ok(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
        'manual check dialog should fit the narrow window',
      );
      await page.screenshot({ path: resolve('.impeccable/review/manual-checkin-360.png') });
      await page.keyboard.press('Tab');
      assert.ok(await save.evaluate((el) => el === document.activeElement));
      await page.keyboard.press('Enter');
      const saved = dialog.getByRole('status').getByText('原站核实结果已保存。');
      await saved.waitFor();
      await waitFor(() => saved.evaluate((el) => el === document.activeElement));
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await row.evaluate((el) => el === document.activeElement));
      await row.getByText('本周期已签到（人工核实）').waitFor();
      assert.equal(
        (await state()).batches.find((batch) => batch.id === batchId).items[0].status,
        'unknown',
      );
      assert.equal(fixture.attempts.get('202'), before);

      await app.close();
      await reopen();
      const restored = (await state()).accounts.find((x) => x.id === b.id);
      assert.equal(restored.todayManualCheck, 'checked');
      assert.equal(restored.today, 'success');
      assert.equal(restored.block, null);
      assert.equal(restored.remoteUserId, '202');
      await run(b.id);
      assert.equal(fixture.attempts.get('202'), before);
    },
  );
  await note(
    'manual negative confirmation saves without resubmitting and permits explicit retry',
    async () => {
      await app.evaluate((_, id) => {
        const { scheduler, store } = globalThis.__hubTest;
        const account = store.state.accounts.find((a) => a.id === id);
        account.history = account.history.filter((cycle) => cycle.key !== scheduler.today(account));
        scheduler.persist();
      }, b.id);
      fixture.checked.delete('202');
      fixture.mode = 'unknown-unchecked';
      await run(b.id);
      const started = await state();
      const batchId = started.batches.at(-1).id;
      const account = started.accounts.find((x) => x.id === b.id);
      const attempts = fixture.attempts.get('202');
      assert.equal(account.block, 'uncertain');
      assert.equal(fixture.checked.has('202'), false);
      await assert.rejects(
        () =>
          page.evaluate((id) => window.hub.recordManualCheckin(id, '2000-01-01', 'checked'), b.id),
        /签到周期已更新/,
      );
      await page.getByRole('button', { name: /执行记录/ }).click();
      const row = page.locator(
        `[data-history-batch="${batchId}"] [data-history-account="${b.id}"]`,
      );
      await row.getByRole('button', { name: '记录原站核实结果', exact: true }).press('Enter');
      const dialog = page.getByRole('dialog');
      const choice = dialog.getByRole('combobox', { name: '原站显示' });
      const save = dialog.getByRole('button', { name: '保存核实结果' });
      await choice.selectOption('unchecked');
      await save.press('Enter');
      await dialog.getByRole('status').getByText('原站核实结果已保存。').waitFor();
      assert.equal(fixture.attempts.get('202'), attempts);
      assert.equal(
        (await state()).accounts.find((x) => x.id === b.id).todayManualCheck,
        'unchecked',
      );
      await page.keyboard.press('Escape');
      await row.getByText('人工核实为未签到，可补签').waitFor();
      fixture.mode = 'normal';
      await row.getByRole('button', { name: '补签此账号', exact: true }).press('Enter');
      await waitFor(async () => {
        const snapshot = await state();
        return !snapshot.busy && snapshot.batches.at(-1).id !== batchId;
      });
      const completed = await state();
      assert.equal(fixture.attempts.get('202'), attempts + 1);
      assert.equal(completed.accounts.find((x) => x.id === b.id).today, 'success');
      assert.equal(
        completed.batches.find((batch) => batch.id === batchId).items[0].status,
        'unknown',
      );
    },
  );
  await note(
    'AgentRouter fresh login proof confirms account without trusting stale localStorage',
    async () => {
      await app.evaluate(
        (_, ids) => {
          const h = globalThis.__hubTest;
          h.store.state.sites.find((s) => s.id === ids.site).kind = 'agentrouter';
          const a = h.store.state.accounts.find((a) => a.id === ids.account);
          a.block = null;
          a.history = [];
        },
        { site: siteId, account: b.id },
      );
      await openLogin(b.id, '202');
      await page.evaluate((id) => window.hub.bindAccount(id), b.id);
      await closeIdentity(b.id);
      assert.equal((await state()).accounts.find((x) => x.id === b.id).today, 'success');
      await app.evaluate((_, id) => {
        const a = globalThis.__hubTest.store.state.accounts.find((a) => a.id === id);
        a.history = [];
        a.block = 'uncertain';
      }, b.id);
      await page.evaluate((id) => window.hub.bindAccount(id), b.id);
      assert.equal((await state()).accounts.find((x) => x.id === b.id).block, 'uncertain');
    },
  );
  await note(
    'profile overview links a second site, supports custom names and exposes account details',
    async () => {
      const secondId = await page.evaluate(
        (url) =>
          window.hub.addSite({
            name: '第二个测试站点',
            url,
            kind: 'new-api',
            timezone: 'Asia/Shanghai',
          }),
        second.origin,
      );
      await page.getByRole('button', { name: '浏览器身份', exact: true }).click();
      await page.getByRole('button', { name: '新建身份', exact: true }).press('Enter');
      const name = page.getByLabel('身份名称', { exact: true });
      await name.press('Enter');
      await page.getByRole('alert').getByText('请填写身份名称。').waitFor();
      await name.fill('工作');
      await name.press('Enter');
      await page.getByText(/已有同名浏览器身份/).waitFor();
      assert.ok(
        await name.evaluate(
          (el) =>
            el.value === '工作' &&
            el === document.activeElement &&
            el.getAttribute('aria-invalid') === 'true' &&
            document
              .getElementById(el.getAttribute('aria-describedby'))
              ?.textContent.includes('同名'),
        ),
      );
      await name.fill('研发');
      assert.equal(await name.getAttribute('aria-invalid'), null);
      await name.press('Enter');
      await page.getByRole('heading', { name: '研发', exact: true }).waitFor();
      await page.getByRole('button', { name: /工作\s*1 个站点/ }).click();
      await page.getByRole('button', { name: '关联站点', exact: true }).click();
      assert.ok(
        await page
          .getByLabel('关联站点', { exact: true })
          .locator(`option[value="${siteId}"]`)
          .isDisabled(),
      );
      await page.getByLabel('关联站点', { exact: true }).selectOption(secondId);
      await page.getByLabel('账号备注', { exact: true }).fill('工作备用站');
      await page.getByLabel('登录方式', { exact: true }).selectOption('github');
      await page.getByRole('button', { name: '关联账号', exact: true }).click();
      await page.getByRole('dialog').getByText('第二个测试站点', { exact: true }).waitFor();
      await page.keyboard.press('Escape');
      workSecond = (await state()).accounts.find((x) => x.siteId === secondId);
      assert.ok(
        await page
          .locator(`[data-detail-id="${workSecond.id}"]`)
          .evaluate((el) => el === document.activeElement),
      );
      assert.equal(workSecond.identityId, a.identityId);
      const screenshots = resolve('.impeccable/review');
      await page.screenshot({ path: resolve(screenshots, 'profiles.png'), fullPage: true });
      await app.evaluate(() => {
        const w = globalThis.__hubTest.main;
        w.restore();
        w.show();
        if (w.isMaximized()) w.unmaximize();
        w.setContentSize(390, 844);
      });
      await page.waitForFunction(() => window.innerWidth <= 400, undefined, { polling: 100 });
      await page.screenshot({ path: resolve(screenshots, 'profiles-narrow.png'), fullPage: true });
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      );
      await app.evaluate(() => {
        const w = globalThis.__hubTest.main;
        w.setContentSize(1360, 880);
        w.setMinimumSize(360, 640);
      });
    },
  );
  await note('third-party login windows share only their selected browser identity', async () => {
    const profiles = [
      { id: a.identityId, name: '工作' },
      { id: b.identityId, name: '财务' },
    ];
    const providers = [
      { id: 'github', name: 'GitHub', url: 'https://github.com/login' },
      { id: 'linuxdo', name: 'Linux DO', url: 'https://linux.do/login' },
    ];
    await app.evaluate((_, profiles) => {
      const { remote } = globalThis.__hubTest;
      for (const { id } of profiles) {
        remote.session({ identityId: id }).protocol.handle(
          'https',
          () =>
            new Response('<title>本地登录测试</title>', {
              headers: { 'Content-Type': 'text/html' },
            }),
        );
      }
    }, profiles);
    try {
      for (const profile of profiles) {
        await page
          .getByRole('button', { name: new RegExp(`^${profile.name}\\s+\\d+ 个站点`) })
          .click();
        for (const { id, name, url } of providers) {
          const action = page.getByRole('button', { name: `${name} 登录`, exact: true });
          await waitFor(() => action.isEnabled());
          await action.press('Enter');
          await waitFor(() =>
            app.evaluate(
              (_, { identityId, provider, url }) => {
                const window = globalThis.__hubTest.remote.providerWindows
                  .get(identityId)
                  ?.get(provider);
                return (
                  window?.webContents.getURL() === url && !window.webContents.isLoadingMainFrame()
                );
              },
              { identityId: profile.id, provider: id, url },
            ),
          );
        }
      }
      const details = await app.evaluate(
        async (_, { profiles, providers }) => {
          const { remote } = globalThis.__hubTest;
          const detail = [];
          for (const [index, profile] of profiles.entries()) {
            const session = remote.session({ identityId: profile.id });
            for (const { id, url } of providers) {
              const window = remote.providerWindows.get(profile.id).get(id);
              const web = window.webContents;
              detail.push({
                id: window.id,
                sameSession: web.session === session && session.isPersistent(),
                url: web.getURL(),
                title: window.getTitle(),
                bridge: await web.executeJavaScript('typeof window.hub'),
              });
              await session.cookies.set({ url, name: 'login_fixture', value: String(index) });
            }
          }
          return detail;
        },
        { profiles, providers },
      );
      assert.equal(new Set(details.map((entry) => entry.id)).size, 4);
      for (const [index, entry] of details.entries()) {
        const { name, url } = providers[index % providers.length];
        const profile = profiles[Math.floor(index / providers.length)];
        assert.equal(entry.sameSession, true);
        assert.equal(entry.url, url);
        assert.equal(entry.title, `【${profile.name}】${name} · ${new URL(url).host}`);
        assert.equal(entry.bridge, 'undefined');
      }
      assert.equal(
        await app.evaluate(
          async (_, { profileId, provider, originalWindow }) => {
            const { remote } = globalThis.__hubTest;
            await remote.openProviderLogin(profileId, provider);
            return remote.providerWindows.get(profileId).get(provider).id === originalWindow;
          },
          { profileId: profiles[0].id, provider: providers[0].id, originalWindow: details[0].id },
        ),
        true,
      );
      const cookies = await app.evaluate(
        async (_, { profiles, providers }) => {
          const { remote } = globalThis.__hubTest;
          return Promise.all(
            profiles.map(({ id }) =>
              Promise.all(
                providers.map(async ({ url }) =>
                  (
                    await remote
                      .session({ identityId: id })
                      .cookies.get({ url, name: 'login_fixture' })
                  ).map(({ value }) => value),
                ),
              ),
            ),
          );
        },
        { profiles, providers },
      );
      assert.deepEqual(cookies, [
        [['0'], ['0']],
        [['1'], ['1']],
      ]);
      const snap = await state();
      assert.deepEqual(new Set(snap.openIdentityIds), new Set(profiles.map(({ id }) => id)));
      assert.deepEqual(snap.openAccountIds, []);
      const issue = await app.evaluate((_, accountId) => {
        const { remote, store } = globalThis.__hubTest;
        return remote.windowIssue(store.state.accounts.find(({ id }) => id === accountId));
      }, a.id);
      assert.match(issue, /关闭该浏览器身份的第三方登录窗口/);
      await page.getByRole('button', { name: /工作\s*2 个站点/ }).click();
    } finally {
      await app.evaluate(
        async (_, { profiles, providers }) => {
          const { remote } = globalThis.__hubTest;
          for (const { id } of profiles) {
            for (const window of remote.providerWindows.get(id)?.values() ?? []) window.destroy();
            const session = remote.session({ identityId: id });
            session.protocol.unhandle('https');
            for (const { url } of providers) await session.cookies.remove(url, 'login_fixture');
          }
        },
        { profiles, providers },
      );
    }
    assert.deepEqual((await state()).openIdentityIds, []);
  });
  await note(
    'two open sites reuse work provider login, concurrent finance sign-in and per-account proofs stay isolated',
    async () => {
      const beforeSecond = (await state()).accounts.find((x) => x.id === workSecond.id);
      assert.equal(beforeSecond.remoteUserId, '');
      assert.equal(beforeSecond.history.length, 0);
      for (const name of ['协议测试站点', '第二个测试站点']) {
        await page.getByRole('button', { name: `打开 ${name}`, exact: true }).click();
        await page.getByRole('button', { name: `返回 ${name}`, exact: true }).waitFor();
      }
      await page.evaluate((id) => window.hub.openIdentity(id), b.id);
      await Promise.all([
        waitForSite(a.id, fixture.origin),
        waitForSite(workSecond.id, second.origin),
        waitForSite(b.id, fixture.origin),
      ]);
      const windows = await app.evaluate(
        (_, ids) =>
          ids.map((id) => {
            const entry = globalThis.__hubTest.remote.windows.get(id);
            return {
              title: entry.window.getTitle(),
              origin: new URL(entry.web.getURL()).origin,
              window: entry.window.id,
            };
          }),
        [a.id, workSecond.id, b.id],
      );
      assert.deepEqual(
        windows.map((w) => w.origin),
        [fixture.origin, second.origin, fixture.origin],
      );
      assert.equal(new Set(windows.map((w) => w.window)).size, 3);
      assert.ok(windows[0].title.includes('【工作】协议测试站点'));
      assert.ok(windows[2].title.includes('【财务】协议测试站点'));
      const snap = await state();
      assert.deepEqual(new Set(snap.openIdentityIds), new Set([a.identityId, b.identityId]));
      assert.deepEqual(new Set(snap.openAccountIds), new Set([a.id, workSecond.id, b.id]));
      await authorize(a.id, '工作', '协议测试站点', '101', true, fixture.origin);
      await authorize(b.id, '财务', '协议测试站点', '202', true, fixture.origin);
      assert.equal(provider.prompts, 2);
      await authorize(workSecond.id, '工作', '第二个测试站点', '101', false, second.origin);
      assert.equal(provider.prompts, 2);
      await page.evaluate((id) => window.hub.bindAccount(id), workSecond.id);
      const linked = (await state()).accounts.find((x) => x.id === workSecond.id);
      assert.equal(linked.remoteUserId, '101');
      assert.equal(linked.today, 'pending');
      await closeIdentity(workSecond.id);
      await assert.rejects(
        () => page.evaluate((id) => window.hub.bindAccount(id), workSecond.id),
        /所有站点窗口/,
      );
      const report = await page.evaluate((id) => window.hub.diagnoseAccount(id), workSecond.id);
      assert.match(report.nextAction, /其他站点/);
      assert.equal((await state()).checkinSkips[workSecond.id]?.reason, 'window');
      await run(workSecond.id);
      assert.equal((await state()).batches.at(-1).items[0].status, 'skipped');
      assert.equal(second.attempts.size, 0);
      await closeIdentity(a.id);
      await run(workSecond.id);
      assert.equal(second.attempts.get('101'), 1);
      assert.equal((await state()).accounts.find((x) => x.id === workSecond.id).today, 'success');
      await closeIdentity(b.id);
    },
  );
  await note(
    'global all, healthy-only and selected retry process two sites and two profiles without replay or demo items',
    async () => {
      fixture.mode = second.mode = 'normal';
      const yesterday = new Date(Date.now() - 86400000).toISOString();
      const cycle = {
        key: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(
          new Date(yesterday),
        ),
        at: yesterday,
        outcome: 'success',
      };
      async function prepareCycle() {
        fixture.checked.clear();
        second.checked.clear();
        fixture.attempts.clear();
        second.attempts.clear();
        await app.evaluate(
          (_, { ids, site, cycle }) => {
            const h = globalThis.__hubTest;
            h.store.state.sites.find((s) => s.id === site).kind = 'new-api';
            for (const id of ids) {
              const account = h.store.state.accounts.find((a) => a.id === id);
              account.block = null;
              account.retryAt = null;
              account.quarantined = id === ids[2];
              account.history = [{ ...cycle, outcome: account.quarantined ? 'failed' : 'success' }];
            }
            h.scheduler.persist();
          },
          { ids: [b.id, workSecond.id, a.id], site: siteId, cycle },
        );
      }
      async function clickBatch(pattern) {
        const prior = (await state()).batches.at(-1)?.id;
        await page.getByRole('button', { name: pattern }).click();
        await waitFor(async () => {
          const snap = await state();
          return !snap.busy && snap.batches.at(-1)?.id !== prior;
        });
        return (await state()).batches.at(-1);
      }
      await prepareCycle();
      await page.getByRole('button', { name: '全部站点', exact: true }).click();
      assert.equal(await page.locator('[data-account]').count(), 3);
      const all = await clickBatch(/一键签到所有身份/);
      assert.equal(all.scope, 'all-real-sites');
      assert.equal(all.mode, 'all');
      assert.deepEqual(
        new Set(all.items.map((i) => i.accountId)),
        new Set([a.id, b.id, workSecond.id]),
      );
      assert.ok(all.items.every((i) => i.status === 'success'));
      const last = all.items.find((i) => i.accountId === a.id);
      assert.equal(last.phase, 'quarantined');
      assert.ok(
        all.items.filter((i) => i.phase === 'healthy').every((i) => i.finishedAt <= last.startedAt),
      );
      assert.deepEqual(
        all.items.map((i) => i.accountId),
        [b.id, workSecond.id, a.id],
      );
      assert.ok(all.items.slice(1).every((item, i) => item.startedAt >= all.items[i].finishedAt));
      assert.deepEqual(
        [fixture.attempts.get('101'), fixture.attempts.get('202'), second.attempts.get('101')],
        [1, 1, 1],
      );
      assert.ok(await page.getByRole('button', { name: /一键签到所有身份/ }).isDisabled());
      const repeatedId = await page.evaluate(() => window.hub.run('all', [], 'all-real-sites'));
      await waitFor(async () => !(await state()).busy);
      const repeated = (await state()).batches.find((batch) => batch.id === repeatedId);
      assert.ok(repeated.items.every((i) => i.status === 'skipped'));
      assert.deepEqual(
        [fixture.attempts.get('101'), fixture.attempts.get('202'), second.attempts.get('101')],
        [1, 1, 1],
      );
      await prepareCycle();
      const healthy = await clickBatch(/仅签到正常账号/);
      assert.equal(healthy.mode, 'healthy');
      assert.deepEqual(
        new Set(healthy.items.map((i) => i.accountId)),
        new Set([b.id, workSecond.id]),
      );
      assert.ok(healthy.items.every((i) => i.status === 'success'));
      assert.ok(!fixture.attempts.has('101'));
      await page.getByRole('button', { name: /查看可签到（1）/ }).click();
      const row = page.locator(`[data-account="${a.id}"]`);
      assert.equal(await page.locator('[data-account]').count(), 1);
      await row.getByRole('checkbox').check();
      const retry = await clickBatch(/签到选中账号（1）/);
      assert.equal(retry.mode, 'selected');
      assert.deepEqual(
        retry.items.map((i) => [i.accountId, i.status]),
        [[a.id, 'success']],
      );
      assert.deepEqual(
        [fixture.attempts.get('101'), fixture.attempts.get('202'), second.attempts.get('101')],
        [1, 1, 1],
      );
      await page
        .getByRole('group', { name: '账号状态筛选' })
        .getByRole('button', { name: /^全部账号/ })
        .click();
      await page.screenshot({ path: resolve('.impeccable/review/all-sites.png'), fullPage: true });
      await page.getByRole('button', { name: /执行记录/ }).click();
      const batchDetails = page.locator('.history-panel details').first();
      assert.match(await batchDetails.innerText(), /全部站点/);
      assert.match(await batchDetails.innerText(), /协议测试站点 · 工作/);
      await app.evaluate((_, id) => {
        globalThis.__hubTest.store.state.sites.find((s) => s.id === id).kind = 'agentrouter';
      }, siteId);
    },
  );
  await note(
    'Air Outer stops on failed logout and confirms ordered logout and same-user OAuth login without a check-in POST',
    async () => {
      fixture.loginChecked = true;
      await app.evaluate((_, id) => {
        const hub = globalThis.__hubTest;
        const a = hub.store.state.accounts.find((x) => x.id === id);
        a.block = null;
        a.history = [];
        a.loginMethod = 'github';
        hub.remote
          .session(a)
          .webRequest.onBeforeRequest(
            { urls: ['https://github.com/login/oauth/authorize*'] },
            (_details, callback) =>
              callback({ redirectURL: 'http://127.0.0.1:48765/oauth/github?id=101' }),
          );
      }, a.id);
      fixture.requests.length = 0;
      await run(a.id);
      assert.equal((await state()).batches.at(-1).items[0].status, 'skipped');
      assert.ok(!fixture.requests.some((r) => r.path === '/api/user/logout'));
      await page.getByRole('button', { name: /协议测试站点.*个账号/ }).click();
      await page.getByRole('button', { name: '真实流程 A详情', exact: true }).click();
      await page
        .getByRole('dialog')
        .getByLabel('签到方式', { exact: true })
        .selectOption('relogin');
      await page.getByRole('dialog').getByRole('status').getByText('签到方式已保存。').waitFor();
      await page.keyboard.press('Escape');
      const reloginFilter = page.getByRole('button', { name: '将退出并重新登录 1 个' });
      await reloginFilter.press('Enter');
      assert.equal(await reloginFilter.getAttribute('aria-pressed'), 'true');
      assert.deepEqual(
        await page
          .locator('[data-account]')
          .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-account'))),
        [a.id],
      );
      await page.getByRole('button', { name: '清除预览筛选' }).click();
      for (const mode of ['logout-refused', 'logout-error']) {
        fixture.mode = mode;
        fixture.requests.length = 0;
        await run(a.id);
        assert.ok(fixture.requests.some((req) => req.path === '/api/user/logout'));
        assert.equal(
          fixture.requests.some((req) => req.path.startsWith('/api/oauth/')),
          false,
        );
        const failed = (await state()).batches.at(-1).items[0];
        assert.equal(failed.status, mode === 'logout-error' ? 'deferred' : 'blocked');
        await app.evaluate((_, id) => {
          const account = globalThis.__hubTest.store.state.accounts.find((a) => a.id === id);
          account.block = null;
          account.retryAt = null;
        }, a.id);
      }
      fixture.mode = 'normal';
      fixture.requests.length = 0;
      await run(a.id);
      assert.equal((await state()).accounts.find((x) => x.id === a.id).today, 'success');
      const paths = fixture.requests.map((req) => req.path);
      const expected = [
        '/api/user/logout',
        '/api/oauth/state',
        '/api/oauth/github',
        '/api/user/self',
      ];
      assert.deepEqual(
        paths.filter((path) => expected.includes(path)),
        expected,
      );
      assert.equal(
        paths.some((path) => ['/api/user/checkin', '/api/user/sign_in'].includes(path)),
        false,
      );
    },
  );
  await note(
    'Air Outer unconfirmed login stays unknown and a different OAuth user cannot replace the binding',
    async () => {
      fixture.loginChecked = false;
      await app.evaluate((_, id) => {
        globalThis.__hubTest.store.state.accounts.find((x) => x.id === id).history = [];
      }, a.id);
      await run(a.id);
      assert.equal((await state()).accounts.find((x) => x.id === a.id).block, 'uncertain');
      fixture.requests.length = 0;
      await run(a.id);
      assert.equal(
        fixture.requests.some((req) => req.path === '/api/user/logout'),
        false,
      );
      fixture.loginChecked = true;
      await app.evaluate((_, id) => {
        const hub = globalThis.__hubTest;
        const a = hub.store.state.accounts.find((x) => x.id === id);
        a.history = [];
        a.block = null;
        hub.remote
          .session(a)
          .webRequest.onBeforeRequest(
            { urls: ['https://github.com/login/oauth/authorize*'] },
            (_details, callback) =>
              callback({ redirectURL: 'http://127.0.0.1:48765/oauth/github?id=202' }),
          );
      }, a.id);
      await run(a.id);
      assert.equal((await state()).accounts.find((x) => x.id === a.id).block, 'identity');
      assert.equal((await state()).accounts.find((x) => x.id === a.id).remoteUserId, '101');
    },
  );
  await note(
    'new session authentication renews privately and confirms standard check-in',
    async () => {
      fixture.mode = 'session';
      fixture.checked.delete('202');
      await app.evaluate(
        (_, ids) => {
          const h = globalThis.__hubTest;
          h.store.state.sites.find((s) => s.id === ids.site).kind = 'new-api-session';
          const a = h.store.state.accounts.find((x) => x.id === ids.account);
          a.block = null;
          a.history = [];
          a.loginMethod = 'manual';
        },
        { site: siteId, account: b.id },
      );
      await page.evaluate((id) => window.hub.bindAccount(id), b.id);
      await run(b.id);
      assert.equal((await state()).accounts.find((x) => x.id === b.id).today, 'success');
      const stateText = await app.evaluate(() => JSON.stringify(globalThis.__hubTest.store.state));
      assert.equal(stateText.includes('ephemeral-'), false);
    },
  );
  await note('preset site switching and creation form are usable', async () => {
    await page.getByRole('button', { name: /AnyRouter.*个账号/ }).click();
    await page.getByRole('button', { name: '添加账号', exact: true }).click();
    await page.screenshot({ path: resolve('.impeccable/review/connect.png'), fullPage: true });
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: /SuperAPI.*个账号/ }).click();
    await page.screenshot({ path: resolve('.impeccable/review/superapi.png'), fullPage: true });
    assert.equal((await state()).sites.find((s) => s.id === 'superapi').kind, 'new-api-session');
  });
  await note(
    'ChatFlows AI opens its dedicated page and saves a user-confirmed daily result',
    async () => {
      const url = 'https://ai.chatflowsai.com/custom/daily-checkin';
      await page.getByRole('button', { name: /ChatFlows AI.*个账号/ }).click();
      await page.getByRole('button', { name: '添加账号', exact: true }).click();
      await page.getByLabel('浏览器身份', { exact: true }).selectOption({ label: '普通' });
      await page.getByLabel('账号备注', { exact: true }).fill('专用签到测试');
      assert.equal(await page.getByLabel('签到方式', { exact: true }).count(), 0);
      await page.getByRole('button', { name: '关联账号', exact: true }).click();
      await page.getByRole('button', { name: '关闭账号详情', exact: true }).click();
      const { id, identityId } = (await state()).accounts.find(
        (account) => account.siteId === 'chatflows',
      );
      await app.evaluate(
        (_, { identityId, url }) => {
          const session = globalThis.__hubTest.remote.session({ identityId });
          session.protocol.handle('https', (request) =>
            request.url === url
              ? new Response('<title>专用签到测试</title>', {
                  headers: { 'Content-Type': 'text/html' },
                })
              : new Response(null, { status: 404 }),
          );
        },
        { identityId, url },
      );
      try {
        const row = page.locator(`[data-account="${id}"]`);
        await row.getByText(/每天 12:00 后/).waitFor();
        assert.ok(await row.getByRole('checkbox').isDisabled());
        await row.getByRole('button', { name: '打开签到页', exact: true }).press('Enter');
        await waitForSite(id, new URL(url).origin);
        const opened = await app.evaluate(
          (_, { id, identityId }) => {
            const { remote } = globalThis.__hubTest;
            const web = remote.windows.get(id).web;
            return {
              url: web.getURL(),
              sameSession: web.session === remote.session({ identityId }),
            };
          },
          { id, identityId },
        );
        assert.deepEqual(opened, { url, sameSession: true });
        await closeIdentity(id);
        await run(id);
        const [item] = (await state()).batches.at(-1).items;
        assert.equal(item.status, 'skipped');
        assert.equal(item.skipReason, 'site-page');

        const cycle = (await state()).accounts.find((account) => account.id === id).cycleKey;
        const mark = row.getByRole('button', { name: '标记今日已签到', exact: true });
        const pending = page.getByRole('button', { name: /^待处理 1$/, exact: true }).first();
        await pending.press('Enter');
        await mark.press('Enter');
        await row.waitFor({ state: 'hidden' });
        const results = page.getByRole('region', { name: '签到账号筛选结果' });
        assert.ok(await results.evaluate((el) => el === document.activeElement));
        const undoFromNotice = page
          .getByRole('status')
          .getByRole('button', { name: '撤回', exact: true });
        await undoFromNotice.press('Enter');
        await mark.waitFor();
        await page.getByText('已撤回今日的手动标记。', { exact: true }).waitFor();
        assert.equal((await state()).checkinSkips[id].reason, 'site-page');
        assert.equal(
          (await state()).accounts.find((account) => account.id === id).history.length,
          0,
        );
        await mark.press('Enter');
        await row.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: /^全部账号/ }).click();
        await row.getByText('已签到（手动标记）', { exact: true }).waitFor();
        assert.equal(await mark.count(), 0);
        const undo = row.getByRole('button', { name: '撤回今日标记', exact: true });
        await undo.waitFor();
        const saved = (await state()).accounts.find((account) => account.id === id);
        assert.equal(saved.todayManualCheck, 'checked');
        assert.deepEqual(
          saved.history.map(({ key, outcome }) => [key, outcome]),
          [[cycle, 'success']],
        );
        await page.evaluate(
          ({ id, cycle }) => window.hub.recordManualCheckin(id, cycle, 'checked'),
          {
            id,
            cycle,
          },
        );
        assert.deepEqual(
          (await state()).accounts.find((account) => account.id === id).history,
          saved.history,
        );
        await app.evaluate(() => {
          const { scheduler } = globalThis.__hubTest;
          const now = scheduler.now.bind(scheduler);
          scheduler.now = () => new Date(now().getTime() + 86400000);
          scheduler.persist();
        });
        await mark.waitFor();
        assert.equal(await undo.count(), 0);
        await assert.rejects(
          () =>
            page.evaluate(({ id, cycle }) => window.hub.recordManualCheckin(id, cycle, 'checked'), {
              id,
              cycle,
            }),
          /站点签到周期已更新/,
        );
        await assert.rejects(
          () =>
            page.evaluate(({ id, cycle }) => window.hub.undoSitePageCheckin(id, cycle), {
              id,
              cycle,
            }),
          /站点签到周期已更新/,
        );
        assert.deepEqual(
          (await state()).accounts.find((account) => account.id === id).history,
          saved.history,
        );
      } finally {
        await app.evaluate((_, identityId) => {
          globalThis.__hubTest.remote.session({ identityId }).protocol.unhandle('https');
        }, identityId);
      }
    },
  );
  await note('new accounts and site definitions survive restart', async () => {
    await app.evaluate(() => globalThis.__hubTest.store.save());
    await app.close();
    await reopen();
    const dataText = await app.evaluate(() => JSON.stringify(globalThis.__hubTest.store.state));
    assert.equal(dataText.includes('ephemeral-'), false);
    assert.equal(JSON.parse(dataText).accounts.filter((x) => x.siteId === siteId).length, 2);
    const chatflows = JSON.parse(dataText).accounts.find((x) => x.siteId === 'chatflows');
    assert.equal(chatflows.history[0].outcome, 'success');
    assert.equal(chatflows.history[0].manualCheck, 'checked');
    await page.getByRole('button', { name: /ChatFlows AI.*个账号/ }).click();
    const chatflowsRow = page.locator(`[data-account="${chatflows.id}"]`);
    await chatflowsRow.getByRole('button', { name: '撤回今日标记', exact: true }).press('Enter');
    await chatflowsRow.getByRole('button', { name: '标记今日已签到', exact: true }).waitFor();
    assert.equal((await state()).checkinSkips[chatflows.id].reason, 'site-page');
    await page.evaluate((id) => window.hub.archiveAccount(id, true), chatflows.id);
    assert.equal(JSON.parse(dataText).sites.find((s) => s.id === siteId).origin, fixture.origin);
    assert.equal(
      JSON.parse(dataText).accounts.find((x) => x.id === a.id).checkin.method,
      'relogin',
    );
    await page.evaluate((id) => window.hub.verify(id), b.id);
    assert.equal((await state()).accounts.find((x) => x.id === b.id).today, 'success');
    assert.equal((await state()).accounts.find((x) => x.id === b.id).block, null);
  });
  await note(
    'full restart preserves provider sessions in both profiles and the second site binding',
    async () => {
      await page.evaluate((id) => window.hub.openIdentity(id), workSecond.id);
      await authorize(workSecond.id, '工作', '第二个测试站点', '101', false, second.origin);
      await page.evaluate((id) => window.hub.openIdentity(id), b.id);
      await authorize(b.id, '财务', '协议测试站点', '202', false, fixture.origin);
      assert.equal(provider.prompts, 2);
      assert.equal(
        (await state()).accounts.find((x) => x.id === workSecond.id).identityId,
        a.identityId,
      );
      await closeIdentity(workSecond.id);
      await closeIdentity(b.id);
    },
  );
  await note(
    'connection diagnosis neither renews nor submits and preserves unknown outcomes',
    async () => {
      await app.evaluate((_, id) => {
        const a = globalThis.__hubTest.store.state.accounts.find((x) => x.id === id);
        a.block = 'uncertain';
      }, b.id);
      const before = JSON.stringify((await state()).accounts.find((x) => x.id === b.id).history);
      fixture.requests.length = 0;
      const report = await page.evaluate((id) => window.hub.diagnoseAccount(id), b.id);
      assert.ok(report.checks.some((c) => c.label === '登录会话' && c.status === 'info'));
      assert.match(report.nextAction, /自动重试保持暂停/);
      assert.equal(
        fixture.requests.some(
          (r) =>
            r.method !== 'GET' || ['/api/user/checkin', '/api/user/auth/refresh'].includes(r.path),
        ),
        false,
      );
      assert.equal((await state()).accounts.find((x) => x.id === b.id).block, 'uncertain');
      assert.equal(
        JSON.stringify((await state()).accounts.find((x) => x.id === b.id).history),
        before,
      );
    },
  );
  await note(
    'account rename and archive are reversible without clearing bindings or cookies',
    async () => {
      await page.getByRole('button', { name: /协议测试站点.*个账号/ }).click();
      await page.getByRole('button', { name: '真实流程 B详情', exact: true }).click();
      await page.getByRole('button', { name: '修改账号备注', exact: true }).click();
      await page.getByLabel('修改账号备注', { exact: true }).fill('长期使用账号');
      await page.getByRole('button', { name: '保存备注', exact: true }).click();
      await waitFor(
        async () => (await state()).accounts.find((x) => x.id === b.id).name === '长期使用账号',
      );
      await page.getByRole('button', { name: '运行连接诊断', exact: true }).click();
      await waitFor(async () => !(await state()).busy);
      await page.screenshot({
        path: resolve('.impeccable/review/diagnostics.png'),
        fullPage: true,
      });
      await page.getByRole('button', { name: '归档此账号', exact: true }).click();
      await waitFor(async () =>
        Boolean((await state()).accounts.find((x) => x.id === b.id).archivedAt),
      );
      await page.getByRole('button', { name: '关闭账号详情', exact: true }).click();
      assert.equal(await page.locator(`[data-account="${b.id}"]`).count(), 0);
      await page.evaluate((site) => window.hub.run('all', undefined, site), siteId);
      await waitFor(async () => !(await state()).busy);
      assert.equal(
        (await state()).batches.at(-1).items.some((i) => i.accountId === b.id),
        false,
      );
      await page.getByRole('button', { name: /已归档/ }).click();
      await page.screenshot({ path: resolve('.impeccable/review/archived.png'), fullPage: true });
      await page.getByRole('button', { name: '长期使用账号详情', exact: true }).click();
      await page.getByRole('button', { name: '恢复账号（保持暂停）', exact: true }).click();
      await waitFor(async () => !(await state()).accounts.find((x) => x.id === b.id).archivedAt);
      const restored = (await state()).accounts.find((x) => x.id === b.id);
      assert.equal(restored.enabled, false);
      assert.equal(restored.remoteUserId, '202');
      assert.equal(restored.block, 'uncertain');
      await page.getByRole('button', { name: '关闭账号详情', exact: true }).click();
      await page.evaluate((id) => window.hub.bindAccount(id), b.id);
      assert.equal((await state()).accounts.find((x) => x.id === b.id).remoteUserId, '202');
      assert.equal((await state()).accounts.find((x) => x.id === b.id).block, 'uncertain');
    },
  );
  await note(
    'a version 0.3 account reopens its existing partition with the saved provider login, history and pending outcome',
    async () => {
      const original = await app.evaluate((_, id) => {
        const { remote, store } = globalThis.__hubTest;
        const account = store.state.accounts.find((x) => x.id === id);
        return { account, path: remote.session(account).storagePath };
      }, b.id);
      assert.ok((await stat(original.path)).isDirectory());
      await app.close();
      // Recreate the on-disk 0.3 shape in this test's private runtime after Electron exits.
      const db = new DatabaseSync(resolve(data, 'hub.sqlite'));
      try {
        const saved = JSON.parse(db.prepare('SELECT payload FROM state WHERE id=1').get().payload);
        delete saved.profiles;
        for (const account of saved.accounts) delete account.checkin;
        saved.schemaVersion = 3;
        saved.accounts = saved.accounts.filter((account) => account.id !== workSecond.id);
        saved.batches = saved.batches.filter(
          (batch) => !batch.items.some((item) => item.accountId === workSecond.id),
        );
        db.prepare('UPDATE state SET payload=? WHERE id=1').run(JSON.stringify(saved));
      } finally {
        db.close();
      }
      await reopen();
      const recovered = await app.evaluate((_, id) => {
        const { remote, store } = globalThis.__hubTest;
        const account = store.state.accounts.find((x) => x.id === id);
        return {
          account,
          path: remote.session(account).storagePath,
          profile: store.state.profiles.find((p) => p.id === account.identityId),
          schema: store.state.schemaVersion,
        };
      }, b.id);
      assert.deepEqual(
        { ...recovered.account, checkin: original.account.checkin },
        original.account,
      );
      assert.equal(recovered.account.checkin, undefined);
      assert.equal(recovered.path, original.path);
      assert.equal(recovered.schema, 4);
      assert.equal(recovered.profile.id, original.account.identityId);
      assert.equal(recovered.profile.name, original.account.name);
      await page.evaluate((id) => window.hub.openIdentity(id), b.id);
      await authorize(b.id, recovered.profile.name, '协议测试站点', '202', false, fixture.origin);
      assert.equal(provider.prompts, 2);
      await closeIdentity(b.id);
    },
  );
  await note(
    'late binding catches up in the original scheduled batch and reminds only once',
    async () => {
      fixture.mode = 'normal';
      fixture.attempts.clear();
      fixture.checked.clear();
      await app.evaluate(
        (_, { siteId, pending, manual }) => {
          const { scheduler, store } = globalThis.__hubTest;
          store.state.sites.find((site) => site.id === siteId).kind = 'new-api';
          const first = store.state.accounts.find((account) => account.id === pending);
          const secondAccount = store.state.accounts.find((account) => account.id === manual);
          Object.assign(first, {
            remoteUserId: '',
            block: 'verification',
            history: [],
            retryAt: null,
            quarantined: false,
          });
          Object.assign(secondAccount, {
            enabled: true,
            block: null,
            history: [],
            retryAt: null,
            quarantined: false,
          });
          const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(
            new Date(),
          );
          scheduler.now = () => new Date(day + 'T13:05:00+08:00');
          scheduler.persist();
        },
        { siteId, pending: a.id, manual: b.id },
      );
      await page.getByRole('button', { name: '全部站点', exact: true }).click();
      await page.getByRole('button', { name: '长期使用账号详情', exact: true }).click();
      const dialog = page.getByRole('dialog');
      const manualOnly = dialog.getByRole('checkbox', { name: '仅手动签到' });
      await manualOnly.press('Space');
      await dialog.getByRole('status').getByText('定时签到设置已保存。').waitFor();
      assert.equal(
        (await state()).accounts.find((account) => account.id === b.id).manualOnly,
        true,
      );
      await page.keyboard.press('Escape');

      const stillPending = await page.evaluate(async (origin) => {
        const snapshot = await window.hub.snapshot();
        return window.hub.addAccount({
          siteId: snapshot.sites.find((site) => site.origin === origin).id,
          identityId: snapshot.profiles[0].id,
          name: '等待登录的测试账号',
          loginMethod: 'manual',
        });
      }, second.origin);
      const preview = page.getByRole('region', { name: '全部签到预览' });
      await preview.getByText(/可执行 1 个/).waitFor();
      const filter = preview.getByRole('button', { name: '待网站验证 1 个' });
      await filter.press('Enter');
      assert.equal(await filter.getAttribute('aria-pressed'), 'true');
      assert.deepEqual(
        await page
          .locator('[data-account]')
          .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-account'))),
        [a.id],
      );
      await app.evaluate(() => globalThis.__hubTest.main.setContentSize(390, 760));
      await page.waitForFunction(() => innerWidth < 410);
      assert.ok(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await page.screenshot({ path: resolve('.impeccable/review/checkin-preview.png') });
      await preview.getByRole('button', { name: '清除预览筛选' }).press('Enter');
      assert.equal(
        await preview.getByRole('status').evaluate((el) => document.activeElement === el),
        true,
      );
      await app.evaluate(() => globalThis.__hubTest.main.setContentSize(1360, 880));

      await app.evaluate(async () => {
        const h = globalThis.__hubTest;
        const { scheduler, store, main, desktopTray } = h;
        h.balloons = [];
        desktopTray.tray.displayBalloon = (options) => h.balloons.push(options);
        main.close();
        store.state.settings.scheduled = true;
        store.state.settings.runAt = '12:05';
        store.state.lastScheduledDay = null;
        scheduler.tick();
        await scheduler.completion;
      });
      const batchId = (await state()).batches.at(-1).id;
      assert.deepEqual(
        (await state()).batches.at(-1).items.map((item) => item.status),
        ['skipped', 'skipped', 'skipped'],
      );
      assert.equal(fixture.attempts.size, 0);
      assert.equal(await app.evaluate(() => globalThis.__hubTest.main.isVisible()), false);
      assert.deepEqual(
        await app.evaluate(() => globalThis.__hubTest.balloons.map((options) => options.title)),
        ['Identity Hub 仍在运行'],
      );
      await app.evaluate(() => globalThis.__hubTest.desktopTray.tray.emit('balloon-click'));
      await page.getByRole('heading', { name: '账号工作台', exact: true }).waitFor();
      assert.ok(await app.evaluate(() => globalThis.__hubTest.main.isVisible()));
      assert.deepEqual(await app.evaluate(() => globalThis.__hubTest.balloons[1]), {
        title: 'Identity Hub 定时签到',
        content: '2 个账号需要处理。点击查看执行记录。',
        noSound: true,
        respectQuietTime: true,
      });
      await app.evaluate(() => {
        globalThis.__hubTest.main.hide();
        globalThis.__hubTest.desktopTray.tray.emit('balloon-click');
      });
      await page.getByRole('heading', { name: '执行记录', exact: true }).waitFor();
      const batchEntry = page.locator(`[data-history-batch="${batchId}"]`);
      const focused = batchEntry.locator(':focus');
      await waitFor(async () => (await focused.getAttribute('data-history-account')) === a.id);
      assert.ok(await app.evaluate(() => globalThis.__hubTest.main.isVisible()));

      await openLogin(a.id, '101');
      await page.evaluate((id) => window.hub.bindAccount(id), a.id);
      await app.evaluate(() => globalThis.__hubTest.scheduler.tick());
      assert.equal((await state()).checkinSkips[a.id]?.reason, 'window');
      assert.equal(fixture.attempts.size, 0);
      await closeIdentity(a.id);
      await app.evaluate(async () => {
        const { scheduler } = globalThis.__hubTest;
        scheduler.tick();
        await scheduler.completion;
        scheduler.tick();
      });
      const caughtUp = (await state()).batches.at(-1);
      assert.equal(caughtUp.id, batchId);
      assert.equal(caughtUp.items.find((item) => item.accountId === a.id).status, 'success');
      assert.equal(
        caughtUp.items.find((item) => item.accountId === b.id).message,
        '此账号仅手动签到',
      );
      assert.equal(
        caughtUp.items.find((item) => item.accountId === stillPending).skipReason,
        'login',
      );
      assert.equal(caughtUp.reviewNotified, true);
      await app.evaluate(() => globalThis.__hubTest.scheduler.persist());
      assert.equal(await app.evaluate(() => globalThis.__hubTest.balloons.length), 2);
      assert.deepEqual([...fixture.attempts], [['101', 1]]);

      await page.getByRole('button', { name: '账号工作台', exact: true }).click();
      const all = page.getByRole('button', { name: /一键签到所有身份/ });
      await all.click();
      await waitFor(
        async () => !(await state()).busy && (await state()).batches.at(-1).mode === 'all',
      );
      assert.deepEqual(
        [...fixture.attempts],
        [
          ['101', 1],
          ['202', 1],
        ],
      );
      assert.ok(await all.isDisabled());
      await page.evaluate((id) => window.hub.setManualOnly(id, false), b.id);
      await page.evaluate((id) => window.hub.archiveAccount(id, true), stillPending);

      for (const target of [
        { batchId, accountId: 'missing-account' },
        { batchId: 'missing-batch', accountId: 'missing-account' },
      ]) {
        const shown = await app.evaluate((_, target) => {
          const tray = globalThis.__hubTest.desktopTray;
          const shown = tray.notifyScheduledReview(1, target);
          tray.tray.emit('balloon-click');
          return shown;
        }, target);
        assert.ok(shown);
        const fallback =
          target.batchId === batchId
            ? batchEntry.locator('summary')
            : page.getByRole('heading', { name: '执行记录', exact: true });
        await waitFor(() => fallback.evaluate((el) => el === document.activeElement));
      }

      await page.getByRole('button', { name: '签到设置', exact: true }).click();
      await page.getByRole('checkbox', { name: /提醒处理定时签到异常/ }).press('Space');
      await page.getByRole('button', { name: '保存设置', exact: true }).click();
      await page.getByText('签到设置已保存', { exact: true }).waitFor();
      await app.evaluate(async (_, id) => {
        const { scheduler, store } = globalThis.__hubTest;
        const account = store.state.accounts.find((a) => a.id === id);
        account.block = 'verification';
        account.history = [];
        store.state.lastScheduledDay = null;
        scheduler.tick();
        await scheduler.completion;
      }, a.id);
      const muted = (await state()).batches.at(-1);
      assert.equal(muted.items.find((item) => item.accountId === a.id).skipReason, 'verification');
      assert.equal(muted.reviewNotified, undefined);
      assert.equal(await app.evaluate(() => globalThis.__hubTest.balloons.length), 4);
      await page.getByRole('button', { name: '账号工作台', exact: true }).click();
    },
  );
  await note(
    'pausing during a site gap survives restart, permits manual work, and resumes the original wait',
    async () => {
      fixture.mode = 'normal';
      fixture.checked.clear();
      fixture.attempts.clear();
      await app.evaluate((_, id) => {
        globalThis.__hubTest.store.state.sites.find((s) => s.id === id).kind = 'new-api';
      }, siteId);
      await openLogin(a.id, '101');
      await page.evaluate((id) => window.hub.bindAccount(id), a.id);
      await closeIdentity(a.id);
      await app.evaluate(
        (_, ids) => {
          const h = globalThis.__hubTest;
          const { scheduler, store, desktopTray } = h;
          const setToolTip = desktopTray.tray.setToolTip.bind(desktopTray.tray);
          desktopTray.tray.setToolTip = (text) => {
            h.testTrayTooltip = text;
            setToolTip(text);
          };
          for (const id of ids) {
            const account = store.state.accounts.find((a) => a.id === id);
            Object.assign(account, {
              enabled: true,
              block: null,
              retryAt: null,
              history: [],
              quarantined: false,
            });
          }
          const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(
            new Date(),
          );
          scheduler.now = () => new Date(day + 'T13:05:00+08:00');
          store.state.settings.scheduled = true;
          store.state.settings.runAt = '12:05';
          store.state.lastScheduledDay = null;
          scheduler.tick();
        },
        [a.id, b.id],
      );
      await waitFor(async () => Boolean((await state()).batches.at(-1).nextStartAt));
      await page.getByText(/同站间隔中，最早北京时间/).waitFor();
      const batch = (await state()).batches.at(-1);
      const first = batch.items.find((i) => i.status === 'success');
      assert.ok(
        first,
        JSON.stringify(batch.items.map(({ status, message }) => ({ status, message }))),
      );
      const interval = Date.parse(batch.nextStartAt) - Date.parse(first.finishedAt);
      assert.ok(interval >= 60000 && interval <= 180000);
      const requestsAtPause = [...fixture.attempts];

      await app.evaluate(() => globalThis.__hubTest.main.setContentSize(360, 760));
      await page.waitForFunction(() => innerWidth === 360);
      const pause = page.getByRole('button', { name: '暂停今日计划', exact: true });
      await pause.press('Enter');
      const resume = page.getByRole('button', { name: '恢复今日计划', exact: true });
      await resume.waitFor();
      await waitFor(async () => (await resume.getAttribute('aria-disabled')) === null);
      assert.ok(
        await resume.evaluate(
          (el) => el === document.activeElement && el.matches(':focus-visible'),
        ),
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const paused = await state();
      assert.equal(paused.scheduledPausedToday, true);
      assert.equal(paused.settings.scheduled, true);
      assert.equal(paused.batches.at(-1).id, batch.id);
      assert.deepEqual(
        paused.batches
          .at(-1)
          .items.map((i) => i.status)
          .sort(),
        ['queued', 'success'],
      );
      assert.match(
        await app.evaluate(() => globalThis.__hubTest.testTrayTooltip),
        /今日签到计划已暂停/,
      );
      await page.screenshot({ path: resolve('.impeccable/review/schedule-paused-360.png') });
      await page.evaluate(() => window.hub.run('selected', ['alice'], 'local-demo'));
      await waitFor(async () => !(await state()).busy);
      assert.equal((await state()).batches.at(-1).items[0].status, 'success');
      assert.deepEqual([...fixture.attempts], requestsAtPause);

      await app.close();
      app = undefined;
      await reopen();
      assert.equal((await state()).scheduledPausedToday, true);
      await app.evaluate((_, finishedAt) => {
        const { scheduler } = globalThis.__hubTest;
        scheduler.now = () => new Date(finishedAt);
        scheduler.tick();
      }, first.finishedAt);
      assert.equal((await state()).busy, false);
      assert.deepEqual([...fixture.attempts], requestsAtPause);
      await page.getByRole('button', { name: '签到设置', exact: true }).click();
      await page.getByRole('button', { name: '恢复今日计划', exact: true }).press('Enter');
      await page.getByRole('button', { name: '暂停今日计划', exact: true }).waitFor();
      await waitFor(async () => {
        const snapshot = await state();
        return (
          !snapshot.scheduledPausedToday &&
          snapshot.batches.at(-1).nextStartAt === batch.nextStartAt
        );
      });
      assert.equal((await state()).batches.at(-1).id, batch.id);
      assert.deepEqual([...fixture.attempts], requestsAtPause);

      const closed = app.waitForEvent('close', { timeout: 15000 });
      await app.evaluate(() => {
        setTimeout(() => {
          const tray = globalThis.__hubTest.desktopTray;
          tray.quitting = true;
          tray.quit();
        }, 20);
      });
      await closed;
      app = undefined;
      const db = new DatabaseSync(resolve(data, 'hub.sqlite'), { readOnly: true });
      try {
        const stored = JSON.parse(db.prepare('SELECT payload FROM state WHERE id=1').get().payload);
        const stopped = stored.batches.at(-1);
        assert.equal(stored.scheduledPausedDay, undefined);
        assert.equal(stopped.id, batch.id);
        assert.equal(stopped.status, 'interrupted');
        assert.deepEqual(stopped.items.map((i) => i.status).sort(), ['queued', 'success']);
        assert.equal(stopped.siteReadyAt[siteId], Date.parse(batch.nextStartAt));
        assert.equal(
          [...fixture.attempts.values()].reduce((sum, n) => sum + n, 0),
          1,
        );
      } finally {
        db.close();
      }
    },
  );
  assert.deepEqual(errors, []);
  const artifacts = resolve(repo, '../artifacts');
  await mkdir(artifacts, { recursive: true });
  await writeFile(
    resolve(artifacts, 'providers-verification.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        checks,
        errors,
        scope: 'Local protocol fixture; no logged-in live provider mutation.',
      },
      null,
      2,
    ),
  );
} finally {
  await app?.close();
  await fixture.close();
  await second.close();
  await provider.close();
  const rel = relative(scratch, data);
  if (rel && !rel.startsWith('..') && !isAbsolute(rel))
    await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
