import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { startProviderFixture } from '../tests/provider-fixture.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = resolve(repo, '../scratch');
await mkdir(scratch, { recursive: true });
const data = await mkdtemp(resolve(scratch, 'e2e-'));
const shots = resolve(repo, '.impeccable/review');
await mkdir(shots, { recursive: true });
const env = {
  ...process.env,
  IDENTITY_HUB_DATA_DIR: data,
  IDENTITY_HUB_DEMO_PORT: '48764',
  IDENTITY_HUB_E2E: '1',
};
delete env.ELECTRON_RUN_AS_NODE;
const checks = [];
let app;
let page;
let backupSite;
const pageErrors = [];
let settledBatches = 0;
async function launch(dataDir = data) {
  app = await electron.launch({
    executablePath: electronPath,
    args: [repo],
    cwd: repo,
    env: { ...env, IDENTITY_HUB_DATA_DIR: dataDir },
    timeout: 30000,
  });
  app.process().stderr.on('data', (chunk) => {
    if (/Error|error:/.test(String(chunk))) process.stderr.write(chunk);
  });
  page = await app.firstWindow();
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.getByRole('heading', { name: '账号工作台', exact: true }).waitFor({ timeout: 20000 });
}
async function snapshot() {
  return page.evaluate(() => window.hub.snapshot());
}
async function settle() {
  const deadline = Date.now() + 20000;
  do {
    const s = await snapshot();
    if (!s.busy && s.batches.length > settledBatches) {
      settledBatches = s.batches.length;
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error('Batch did not settle within 20 seconds');
}
async function capture(name) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: resolve(shots, name), fullPage: true });
}
async function record(label, fn) {
  await fn();
  checks.push(label);
  console.log(`PASS ${label}`);
}

try {
  await launch();
  await page.getByRole('heading', { name: '全部站点', exact: true }).waitFor();
  assert.ok(await page.getByRole('button', { name: /一键签到所有身份/ }).isDisabled());
  await page.getByRole('button', { name: /本地模拟站点.*个账号/ }).click();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 900),
  );
  await capture('desktop.png');
  await record(
    'narrow account rows retain their actions and keyboard focus returns to the opener',
    async () => {
      const longName = '项目结算工作账号 · NorthwindEngineering2026RegionalPrivateLedger';
      const original = (await snapshot()).accounts.find((a) => a.id === 'alice').name;
      await page.evaluate((name) => window.hub.renameAccount('alice', name), longName);
      const row = page.locator('[data-account="alice"]');
      const detailButton = row.getByRole('button', { name: longName + '详情', exact: true });
      for (const width of [900, 390]) {
        await app.evaluate(
          (_, width) => globalThis.__hubTest.main.setContentSize(width, 760),
          width,
        );
        await page.waitForFunction((width) => innerWidth === width, width);
        assert.ok(
          await row.evaluate((el) => {
            const table = el.closest('.account-table');
            const action = el
              .querySelector('.row-actions button:last-child')
              .getBoundingClientRect();
            return (
              table.scrollWidth === table.clientWidth &&
              action.right <= document.documentElement.clientWidth
            );
          }),
        );
      }
      const checkbox = row.getByRole('checkbox');
      await checkbox.focus();
      await page.keyboard.press('Space');
      assert.ok(await checkbox.isChecked());
      assert.ok(
        await page
          .getByRole('checkbox', { name: '选择当前列表可签到账号' })
          .evaluate((el) => el.indeterminate),
      );
      await page.keyboard.press('Space');
      await page.keyboard.press('Tab');
      assert.ok(await row.locator('.account-name').evaluate((el) => el === document.activeElement));
      await page.keyboard.press('Tab');
      const checkin = row.getByRole('button', { name: '签到此账号', exact: true });
      assert.ok(await checkin.evaluate((el) => el === document.activeElement));
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      assert.ok(
        await detailButton.evaluate(
          (el) => el === document.activeElement && el.matches(':focus-visible'),
        ),
      );
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: longName, exact: true });
      await dialog.waitFor();
      const close = dialog.getByRole('button', { name: '关闭账号详情' });
      assert.ok(await close.evaluate((el) => document.activeElement === el));
      await page.keyboard.press('Shift+Tab');
      assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)));
      await page.keyboard.press('Tab');
      assert.ok(await close.evaluate((el) => el === document.activeElement));
      await page.evaluate(() => document.querySelector('nav button').focus());
      assert.ok(await close.evaluate((el) => el === document.activeElement));
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await detailButton.evaluate((el) => el === document.activeElement));
      await page.evaluate((name) => window.hub.renameAccount('alice', name), original);
      await app.evaluate(() => globalThis.__hubTest.main.setContentSize(1440, 900));
    },
  );
  await record('same-origin Cookie, LocalStorage and IndexedDB are isolated', async () => {
    const proof = await app.evaluate(async ({ BrowserWindow }) => {
      const hub = globalThis.__hubTest;
      const result = [];
      for (const id of ['alice', 'bob']) {
        const a = hub.store.state.accounts.find((a) => a.id === id);
        const win = new BrowserWindow({
          show: false,
          webPreferences: {
            session: hub.identities.session(a),
            sandbox: true,
            nodeIntegration: false,
            contextIsolation: true,
          },
        });
        await win.loadURL(`${hub.demo.origin}/?account=${id}`);
        await win.webContents.executeJavaScript(
          `new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(localStorage.getItem('demo-user')){clearInterval(t);resolve();}else if(++n>100){clearInterval(t);reject(Error('storage timeout'));}},20);})`,
        );
        const values = await win.webContents.executeJavaScript(
          `(async()=>{const self=await (await fetch('/api/self')).json();const stored=await new Promise((resolve,reject)=>{const r=indexedDB.open('identity-proof',1);r.onerror=reject;r.onsuccess=()=>{const db=r.result;const t=db.transaction('state');const q=t.objectStore('state').get('user');q.onsuccess=()=>resolve(q.result);q.onerror=reject;t.oncomplete=()=>db.close();};});return {user:self.id,local:localStorage.getItem('demo-user'),db:stored,node:typeof window.require};})()`,
        );
        if (id === 'alice')
          await win.webContents.executeJavaScript(`localStorage.setItem('only-alice','present')`);
        values.other = await win.webContents.executeJavaScript(
          `localStorage.getItem('only-alice')`,
        );
        await hub.identities.session(a).cookies.flushStore();
        win.destroy();
        result.push(values);
      }
      return result;
    });
    assert.deepEqual(proof, [
      { user: 'alice', local: 'alice', db: 'alice', node: 'undefined', other: 'present' },
      { user: 'bob', local: 'bob', db: 'bob', node: 'undefined', other: null },
    ]);
  });
  await record('healthy-only button completes two healthy accounts', async () => {
    await page.getByRole('button', { name: /仅签到正常账号/ }).click();
    await settle();
    const state = await snapshot();
    assert.equal(state.accounts.filter((a) => a.today === 'success').length, 2);
    assert.deepEqual(
      state.batches.at(-1).items.map((i) => i.accountId),
      ['alice', 'bob'],
    );
  });
  await record('all mode processes new and failed accounts after normal phase', async () => {
    await page.getByRole('button', { name: /签到全部/ }).click();
    await settle();
    const state = await snapshot();
    const batch = state.batches.at(-1);
    await page.getByText('本批次有账号需要处理', { exact: true }).waitFor();
    assert.match(
      await page.locator('[data-account="dora"] .failure-reason').innerText(),
      /签到失败/,
    );
    assert.equal(state.accounts.find((a) => a.id === 'erin').today, 'success');
    assert.equal(state.accounts.find((a) => a.id === 'dora').today, 'failed');
    assert.equal(batch.items.find((i) => i.accountId === 'frank').status, 'skipped');
    const timings = batch.items.filter((i) => i.startedAt);
    assert.ok(
      timings.find((i) => i.accountId === 'carol').startedAt >=
        timings.find((i) => i.accountId === 'erin').finishedAt,
    );
    const rows = page.locator('[data-account]');
    const rowIds = () => rows.evaluateAll((items) => items.map((item) => item.dataset.account));
    const ready = page.getByRole('button', { name: /查看可签到（2）/ });
    await ready.press('Enter');
    assert.deepEqual(await rowIds(), ['carol', 'dora']);
    const results = page.getByRole('region', { name: '签到账号筛选结果' });
    assert.ok(await results.evaluate((el) => el === document.activeElement));
    const pending = page.getByRole('button', { name: '待处理 1', exact: true }).first();
    await pending.press('Enter');
    assert.deepEqual(await rowIds(), ['frank']);
    await page.getByRole('button', { name: /^全部账号/ }).click();
  });
  await record(
    'history recovery works by keyboard at 360px and preserves the failed result',
    async () => {
      const originalBatch = (await snapshot()).batches.at(-1);
      const longName = '项目结算测试账号 · NorthwindEngineering2026RegionalPrivateLedger';
      await page.evaluate((name) => window.hub.renameAccount('dora', name), longName);
      await page.getByRole('button', { name: /执行记录/ }).click();
      const entry = page.locator(`[data-history-batch="${originalBatch.id}"]`);
      const row = entry.locator('[data-history-account="dora"]');
      const details = row.getByRole('button', { name: longName + '详情', exact: true });
      const retry = row.getByRole('button', { name: '补签此账号', exact: true });
      await row.getByText(longName, { exact: true }).waitFor();
      await capture('history-recovery.png');
      for (const width of [900, 360]) {
        await app.evaluate(
          (_, width) => globalThis.__hubTest.main.setContentSize(width, 760),
          width,
        );
        await page.waitForFunction((width) => innerWidth === width, width);
        const layout = await row.evaluate((el) => {
          const panel = el.closest('.history-panel');
          const { clientWidth, scrollWidth } = document.documentElement;
          return {
            pageOverflow: scrollWidth - clientWidth,
            panelOverflow: panel.scrollWidth - panel.clientWidth,
            actionRight: Math.ceil(
              Math.max(
                ...[...el.querySelectorAll('button')].map(
                  (button) => button.getBoundingClientRect().right,
                ),
              ),
            ),
            clientWidth,
          };
        });
        assert.ok(
          layout.pageOverflow <= 0 &&
            layout.panelOverflow <= 0 &&
            layout.actionRight <= layout.clientWidth,
          `History layout at ${width}px: ${JSON.stringify(layout)}`,
        );
      }
      await capture('history-recovery-narrow.png');
      await details.focus();
      await page.keyboard.press('Shift+Tab');
      assert.ok(
        await retry.evaluate((el) => el === document.activeElement && el.matches(':focus-visible')),
      );
      await page.keyboard.press('Tab');
      assert.ok(await details.evaluate((el) => el === document.activeElement));
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog');
      await capture('detail.png');
      await page.keyboard.press('Shift+Tab');
      assert.ok(
        await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))),
      );
      await page.getByRole('button', { name: '将模拟响应恢复正常' }).click();
      await page
        .getByRole('dialog')
        .getByRole('status')
        .getByText('模拟响应已恢复正常；核实后可补签。')
        .waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await details.evaluate((el) => el === document.activeElement));
      await retry.press('Enter');
      await settle();
      const state = await snapshot();
      const latest = state.batches.at(-1);
      assert.equal(latest.mode, 'selected');
      assert.equal(latest.scope, 'local-demo');
      assert.deepEqual(
        latest.items.map((i) => [i.accountId, i.status]),
        [['dora', 'success']],
      );
      const retried = page.locator(
        `[data-history-batch="${latest.id}"] [data-history-account="dora"]`,
      );
      await retried.getByText('签到成功', { exact: true }).waitFor();
      assert.equal(await retried.getByRole('status').textContent(), '签到成功');
      assert.ok(await retried.evaluate((el) => el === document.activeElement));
      await row.getByText('本周期已签到', { exact: false }).waitFor();
      assert.equal(await retry.count(), 0);
      assert.deepEqual(
        state.batches.find((batch) => batch.id === originalBatch.id),
        originalBatch,
      );
      const a = state.accounts.find((a) => a.id === 'dora');
      assert.equal(a.health, 'healthy');
      assert.equal(a.today, 'success');
      assert.equal(a.failureStreak, 0);
      await page.evaluate(() => window.hub.renameAccount('dora', '测试账号'));
      await app.evaluate(() => globalThis.__hubTest.main.setContentSize(1440, 900));
      await page.getByRole('button', { name: /本地模拟站点.*个账号/ }).click();
    },
  );
  await record('unknown submission is blocked from replay and reconciles', async () => {
    await page.evaluate(() => window.hub.setBehavior('carol', 'uncertain'));
    const accountRow = page.locator('[data-account="carol"]');
    const retry = accountRow.getByRole('button', { name: '补签此账号', exact: true });
    await page.getByRole('button', { name: /^查看可签到/ }).click();
    await retry.press('Enter');
    await settle();
    const uncertainBatch = (await snapshot()).batches.at(-1);
    assert.equal(uncertainBatch.mode, 'selected');
    assert.equal(uncertainBatch.scope, 'local-demo');
    assert.deepEqual(
      uncertainBatch.items.map((item) => [item.accountId, item.status]),
      [['carol', 'unknown']],
    );
    await accountRow.waitFor({ state: 'hidden' });
    const results = page.getByRole('region', { name: '签到账号筛选结果' });
    assert.ok(await results.evaluate((el) => el === document.activeElement));
    await page
      .getByRole('button', { name: /^待处理 2$/, exact: true })
      .first()
      .press('Enter');
    await accountRow.getByRole('button', { name: '核实签到状态', exact: true }).waitFor();
    assert.equal(await retry.count(), 0);
    let a = (await snapshot()).accounts.find((a) => a.id === 'carol');
    assert.equal(a.block, 'uncertain');
    await page.evaluate(() => window.hub.run('selected', ['carol']));
    await settle();
    assert.equal((await snapshot()).batches.at(-1).items[0].status, 'skipped');
    await page.getByRole('button', { name: /执行记录/ }).click();
    const entry = page.locator(`[data-history-batch="${uncertainBatch.id}"]`);
    if (!(await entry.evaluate((el) => el.open))) await entry.locator('summary').press('Enter');
    const row = entry.locator('[data-history-account="carol"]');
    assert.equal(await row.getByRole('button', { name: '补签此账号', exact: true }).count(), 0);
    const verify = row.getByRole('button', { name: '核实签到状态', exact: true });
    await app.evaluate(() => {
      const { adapter } = globalThis.__hubTest.scheduler;
      const original = adapter.verify;
      adapter.verify = async () => {
        adapter.verify = original;
        throw new Error('模拟核实请求失败，请重试。');
      };
    });
    await verify.press('Enter');
    const error = row.getByRole('alert');
    await error.waitFor();
    assert.equal(await error.textContent(), '模拟核实请求失败，请重试。');
    assert.ok(await row.evaluate((el) => el === document.activeElement));
    await verify.press('Enter');
    await row.getByText('本周期已签到', { exact: false }).waitFor();
    assert.equal(await error.count(), 0);
    assert.equal(await row.locator('.history-result').textContent(), '待核实');
    a = (await snapshot()).accounts.find((a) => a.id === 'carol');
    assert.equal(a.today, 'success');
    assert.equal(a.block, null);
    await page.getByRole('button', { name: /本地模拟站点.*个账号/ }).click();
  });
  await record('login recovery uses an isolated browser view without manager IPC', async () => {
    const row = page.locator('[data-account="frank"]');
    const verify = row.getByRole('button', { name: '核实签到状态', exact: true });
    await app.evaluate(() => globalThis.__hubTest.main.setContentSize(360, 760));
    await page.waitForFunction(() => innerWidth === 360);
    await row.getByRole('button', { name: '重新登录', exact: true }).press('Enter');
    await page.waitForFunction(
      () => document.querySelector('[data-account="frank"] .row-next-action')?.disabled,
    );
    const proof = await app.evaluate(async () => {
      const hub = globalThis.__hubTest;
      const win = hub.identities.windows.get('identity-frank');
      const web = win.contentView.children[0].webContents;
      const access = await web.executeJavaScript(
        `({hub:typeof window.hub,node:typeof window.require})`,
      );
      await web.executeJavaScript(`document.querySelector('#login').click()`);
      await web.executeJavaScript(
        `new Promise((resolve,reject)=>{let n=0;const t=setInterval(()=>{if(localStorage.getItem('demo-user')==='frank'){clearInterval(t);resolve();}else if(++n>100){clearInterval(t);reject(Error('login timeout'));}},20);})`,
      );
      win.close();
      return access;
    });
    assert.deepEqual(proof, { hub: 'undefined', node: 'undefined' });
    await verify.click();
    await row.getByRole('button', { name: '签到此账号', exact: true }).waitFor();
    assert.ok(await row.locator('.account-name').evaluate((el) => el === document.activeElement));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.equal((await snapshot()).accounts.find((a) => a.id === 'frank').block, null);
    await app.evaluate(() => globalThis.__hubTest.main.setContentSize(1440, 900));
  });
  await record('identity mismatch stops mutation; pause is respected by all mode', async () => {
    await page.evaluate(() => window.hub.setBehavior('frank', 'wrong_identity'));
    await page.evaluate(() => window.hub.run('selected', ['frank']));
    await settle();
    assert.equal((await snapshot()).accounts.find((a) => a.id === 'frank').block, 'identity');
    await page.evaluate(() => window.hub.setBehavior('frank', 'success'));
    await page.evaluate(() => window.hub.verify('frank'));
    await page.evaluate(() => window.hub.setEnabled('frank', false));
    await page.evaluate(() => window.hub.run('all'));
    await settle();
    const state = await snapshot();
    assert.equal(state.accounts.find((a) => a.id === 'frank').health, 'paused');
    assert.equal(state.batches.at(-1).items.find((i) => i.accountId === 'frank').status, 'skipped');
  });
  await capture('after-checkin.png');
  await page.getByRole('button', { name: /执行记录/ }).click();
  await capture('history.png');
  await page.getByRole('button', { name: '签到设置', exact: true }).click();
  const dailyTime = page.getByLabel('执行时间（北京时间）', { exact: true });
  const alerts = page.getByRole('checkbox', { name: /提醒处理定时签到异常/ });
  assert.ok(await alerts.isChecked());
  await alerts.press('Space');
  assert.equal(await dailyTime.inputValue(), '12:05');
  await dailyTime.fill('09:00');
  assert.ok(await page.getByRole('button', { name: '保存设置' }).isDisabled());
  assert.match(await page.getByRole('alert').innerText(), /12:00 至 23:59/);
  await assert.rejects(
    () =>
      page.evaluate(async () => {
        const { settings } = await window.hub.snapshot();
        await window.hub.settings({ ...settings, runAt: '09:00' });
      }),
    /12:00 至 23:59/,
  );
  await dailyTime.fill('15:30');
  await page.getByRole('button', { name: '保存设置' }).click();
  assert.equal((await snapshot()).settings.runAt, '15:30');
  assert.equal((await snapshot()).settings.scheduledAlerts, false);
  await capture('settings.png');
  await page.getByRole('button', { name: '账号工作台', exact: true }).click();
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setMinimumSize(390, 640);
    w.setContentSize(390, 844);
  });
  const mobileSite = page.getByLabel('当前站点', { exact: true });
  await mobileSite.selectOption('anyrouter');
  await page.getByRole('heading', { name: 'AnyRouter', exact: true }).waitFor();
  await mobileSite.selectOption('local-demo');
  await page.getByRole('heading', { name: '本地模拟站点', exact: true }).waitFor();
  await capture('mobile.png');
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'page has horizontal overflow',
  );
  await record(
    'tray exit saves an open identity and restart restores its data and SQLite results',
    async () => {
      await page.evaluate(() => window.hub.openIdentity('alice'));
      const flushed = resolve(data, 'cookie-flush-completed');
      const closed = app.waitForEvent('close', { timeout: 15000 });
      await app.evaluate(async (_, markerPath) => {
        const { desktopTray, identities } = globalThis.__hubTest;
        const web = identities.windows.get('identity-alice').contentView.children[0].webContents;
        await web.executeJavaScript(`document.cookie = 'recent-login=present; Max-Age=3600; Path=/';
        localStorage.setItem('recent-login-state', 'present');`);
        const cookies = web.session.cookies;
        const nativeFlush = cookies.flushStore.bind(cookies);
        cookies.flushStore = async () => {
          await new Promise((resolve) => setTimeout(resolve, 350));
          await nativeFlush();
          process.getBuiltinModule('node:fs').writeFileSync(markerPath, 'completed');
        };
        setTimeout(() => desktopTray.quit(), 20);
      }, flushed);
      await closed;
      app = undefined;
      assert.equal(await readFile(flushed, 'utf8'), 'completed');
      await launch();
      assert.equal((await snapshot()).accounts.find((a) => a.id === 'alice').today, 'success');
      assert.equal((await snapshot()).settings.scheduledAlerts, false);
      const proof = await app.evaluate(async ({ BrowserWindow }) => {
        const hub = globalThis.__hubTest;
        const a = hub.store.state.accounts.find((a) => a.id === 'alice');
        const win = new BrowserWindow({
          show: false,
          webPreferences: {
            session: hub.identities.session(a),
            sandbox: true,
            contextIsolation: true,
          },
        });
        await win.loadURL(`${hub.demo.origin}/?account=alice`);
        const [recentCookie] = await win.webContents.session.cookies.get({
          url: hub.demo.origin,
          name: 'recent-login',
        });
        const recentStorage = await win.webContents.executeJavaScript(
          "localStorage.getItem('recent-login-state')",
        );
        const result = await win.webContents.executeJavaScript(
          `(async()=>({self:await (await fetch('/api/self')).json(),marker:localStorage.getItem('only-alice'),db:await new Promise((resolve,reject)=>{const r=indexedDB.open('identity-proof',1);r.onerror=reject;r.onsuccess=()=>{const db=r.result;const t=db.transaction('state');const q=t.objectStore('state').get('user');q.onsuccess=()=>resolve(q.result);q.onerror=reject;t.oncomplete=()=>db.close();};})}))()`,
        );
        win.destroy();
        return { ...result, recentCookie: recentCookie?.value, recentStorage };
      });
      assert.equal(proof.self.id, 'alice');
      assert.equal(proof.marker, 'present');
      assert.equal(proof.db, 'alice');
      assert.equal(proof.recentCookie, 'present');
      assert.equal(proof.recentStorage, 'present');
    },
  );
  await record(
    'closing to tray keeps scheduling alive and tray action restores the window',
    async () => {
      const tray = await app.evaluate(() => globalThis.__hubTest.desktopTray.available);
      assert.equal(tray, true, 'Windows tray must be available for background mode');
      await page.evaluate(async () => {
        const s = await window.hub.snapshot();
        await window.hub.settings({ ...s.settings, closeToTray: true });
      });
      await app.evaluate(() => globalThis.__hubTest.main.close());
      assert.equal(await app.evaluate(() => globalThis.__hubTest.main.isVisible()), false);
      const result = await app.evaluate(async () => {
        const h = globalThis.__hubTest;
        h.store.state.settings.scheduled = true;
        h.store.state.settings.runAt = '12:05';
        h.store.state.lastScheduledDay = null;
        const originalClock = h.scheduler.now;
        h.scheduler.now = () => new Date('2026-12-02T05:00:00Z');
        h.scheduler.tick();
        await h.scheduler.completion;
        h.scheduler.now = originalClock;
        return {
          hidden: !h.main.isVisible(),
          mode: h.store.state.batches.at(-1).mode,
          status: h.store.state.batches.at(-1).status,
        };
      });
      assert.deepEqual(result, { hidden: true, mode: 'scheduled', status: 'done' });
      await app.evaluate(() => globalThis.__hubTest.desktopTray.tray.emit('click'));
      assert.equal(await app.evaluate(() => globalThis.__hubTest.main.isVisible()), true);
      await page.evaluate(async () => {
        const s = await window.hub.snapshot();
        await window.hub.settings({ ...s.settings, scheduled: false });
      });
    },
  );
  await record('disabling close-to-tray makes window close exit the app', async () => {
    await page.evaluate(async () => {
      const s = await window.hub.snapshot();
      await window.hub.settings({ ...s.settings, closeToTray: false });
    });
    const closed = app.waitForEvent('close', { timeout: 10000 });
    await app.evaluate(() => {
      setTimeout(() => globalThis.__hubTest.main.close(), 50);
    });
    await closed;
    app = undefined;
  });
  await record('explicit tray exit waits for a running task to finish', async () => {
    await launch();
    await app.evaluate(() => {
      const h = globalThis.__hubTest;
      const a = h.store.state.accounts.find((a) => a.id === 'alice');
      a.history = [];
      h.scheduler.start('selected', ['alice']);
    });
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
    await launch();
    const state = await snapshot();
    assert.equal(state.batches.at(-1).status, 'done');
    assert.equal(state.accounts.find((a) => a.id === 'alice').today, 'success');
  });
  await record(
    'bulk account export and import work in a clean database and survive restart',
    async () => {
      backupSite = await startProviderFixture(0);
      const ids = await page.evaluate(async (origin) => {
        const { profiles } = await window.hub.snapshot();
        const work = profiles.find((profile) => profile.name === '工作');
        const finance = profiles.find((profile) => profile.name === '财务');
        const custom = await window.hub.addSite({
          name: '备份测试站点',
          url: origin + '/console',
          kind: 'new-api',
          timezone: 'UTC',
        });
        const first = await window.hub.addAccount({
          siteId: 'anyrouter',
          identityId: work.id,
          name: '工作签到',
          loginMethod: 'github',
        });
        const second = await window.hub.addAccount({
          siteId: custom,
          identityId: work.id,
          name: '工作备用',
          loginMethod: 'linuxdo',
          checkin: { method: 'refresh', refreshCount: 5 },
        });
        const third = await window.hub.addAccount({
          siteId: 'anyrouter',
          identityId: finance.id,
          name: '财务账号',
          loginMethod: 'manual',
        });
        await window.hub.archiveAccount(third, true);
        return { first, second, third, work: work.id, finance: finance.id };
      }, backupSite.origin);
      await app.evaluate(async (_, id) => {
        const { remote, scheduler, store } = globalThis.__hubTest;
        const account = store.state.accounts.find((candidate) => candidate.id === id);
        const site = store.state.sites.find((candidate) => candidate.id === account.siteId);
        account.remoteUserId = '101';
        account.block = null;
        await remote.session(account).cookies.set({
          url: site.origin,
          name: 'fixture_user',
          value: '101',
        });
        scheduler.persist();
      }, ids.second);
      const file = resolve(data, '所有测试账号.json');
      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      }, file);
      await app.evaluate(() => globalThis.__hubTest.main.setContentSize(360, 760));
      await page.waitForFunction(() => innerWidth === 360);
      const transfer = page.getByRole('group', { name: '账号导入导出' });
      const exportButton = transfer.getByRole('button', { name: '导出全部账号' });
      const importButton = transfer.getByRole('button', { name: '导入账号' });
      const checkin = page.getByRole('button', { name: /一键签到所有身份/ });
      const [checkinBox, transferBox] = await Promise.all([
        checkin.boundingBox(),
        transfer.boundingBox(),
      ]);
      assert.ok(checkinBox.y + checkinBox.height < transferBox.y);
      await exportButton.focus();
      await page.keyboard.press('Tab');
      assert.ok(await importButton.evaluate((el) => el === document.activeElement));
      await page.keyboard.press('Shift+Tab');
      assert.ok(
        await exportButton.evaluate(
          (el) => el === document.activeElement && el.matches(':focus-visible'),
        ),
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.keyboard.press('Enter');
      await page
        .getByRole('status')
        .getByText(/已将 3 个账号导出/)
        .waitFor();
      assert.ok(await exportButton.evaluate((el) => el === document.activeElement));
      await capture('account-transfer-360.png');
      const json = JSON.parse(await readFile(file, 'utf8'));
      assert.deepEqual(
        json.accounts.map((account) => account.id),
        [ids.first, ids.second, ids.third],
      );
      assert.equal(json.accounts[1].remoteUserId, '101');
      assert.ok(!JSON.stringify(json).includes('fixture_user'));

      await app.close();
      app = undefined;
      const restoredData = resolve(data, 'restore');
      await launch(restoredData);
      const invalid = resolve(data, '损坏的账号文件.json');
      const conflict = resolve(data, '站点配置冲突.json');
      await writeFile(invalid, '{');
      const conflictingSite = json.sites.find((site) => site.id === json.accounts[1].siteId);
      await writeFile(
        conflict,
        JSON.stringify({
          ...json,
          sites: [{ ...conflictingSite, timezone: 'Asia/Shanghai' }],
          profiles: [{ id: 'conflicting-profile', name: '冲突测试身份' }],
          accounts: [
            {
              ...json.accounts[1],
              id: 'conflicting-account',
              identityId: 'conflicting-profile',
              remoteUserId: '',
            },
          ],
        }),
      );
      await app.evaluate(
        ({ dialog }, paths) => {
          const selections = [
            null,
            paths.invalid,
            paths.file,
            paths.conflict,
            paths.conflict,
            paths.file,
            paths.file,
          ];
          dialog.showOpenDialog = async () => {
            const path = selections.shift();
            return { canceled: !path, filePaths: path ? [path] : [] };
          };
          const preview = { count: 0, options: null, respond: null };
          globalThis.__accountFilePreview = preview;
          dialog.showMessageBox = (parent, options) =>
            new Promise((resolve) => {
              preview.count++;
              preview.options = { ...options, hasParent: parent === globalThis.__hubTest.main };
              preview.respond = (response) => {
                preview.options = null;
                preview.respond = null;
                resolve({ response, checkboxChecked: false });
              };
            });
        },
        { invalid, file, conflict },
      );
      const restoredImport = page.getByRole('button', { name: '导入账号', exact: true });
      const before = await snapshot();
      const persisted = () =>
        app.evaluate(() =>
          globalThis.__hubTest.store.db.prepare('SELECT payload FROM state').get(),
        );
      const beforeImport = await persisted();
      const getPreview = async () => {
        const deadline = Date.now() + 5000;
        do {
          const options = await app.evaluate(() => globalThis.__accountFilePreview.options);
          if (options) return options;
          await new Promise((resolve) => setTimeout(resolve, 50));
        } while (Date.now() < deadline);
        throw new Error('Account import preview did not open');
      };
      const respond = (response) =>
        app.evaluate((_, choice) => globalThis.__accountFilePreview.respond(choice), response);
      await restoredImport.press('Enter');
      await page.waitForFunction(
        () =>
          document
            .querySelector('.account-transfer-actions button:last-child')
            ?.getAttribute('aria-disabled') === 'false',
      );
      assert.deepEqual((await snapshot()).accounts, before.accounts);
      await restoredImport.press('Enter');
      await page
        .getByRole('alert')
        .getByText(/JSON 内容无法读取/)
        .waitFor();
      const afterError = await snapshot();
      assert.deepEqual(afterError.accounts, before.accounts);
      assert.deepEqual(afterError.profiles, before.profiles);
      assert.deepEqual(afterError.sites, before.sites);
      assert.ok(await restoredImport.evaluate((el) => el === document.activeElement));
      assert.equal(await app.evaluate(() => globalThis.__accountFilePreview.count), 0);

      await restoredImport.press('Enter');
      const preview = await getPreview();
      assert.equal(preview.title, '账号导入预览');
      assert.equal(preview.hasParent, true);
      assert.match(preview.detail, /所有测试账号\.json/);
      assert.match(preview.detail, /将新增 3 个账号\n已有账号 0 个.*\n站点配置冲突 0 个/);
      assert.deepEqual(preview.buttons, ['取消', '确认导入']);
      assert.equal(preview.cancelId, 0);
      assert.equal(preview.defaultId, 0);
      const duringPreview = await snapshot();
      assert.deepEqual(duringPreview.accounts, before.accounts);
      assert.deepEqual(duringPreview.profiles, before.profiles);
      assert.deepEqual(duringPreview.sites, before.sites);
      assert.deepEqual(await persisted(), beforeImport);
      await respond(0);
      await page.waitForFunction(
        () => document.activeElement?.getAttribute('aria-disabled') === 'false',
      );
      assert.ok(await restoredImport.evaluate((el) => el === document.activeElement));
      assert.deepEqual((await snapshot()).accounts, before.accounts);
      assert.deepEqual(await persisted(), beforeImport);

      await restoredImport.press('Enter');
      const stalePreview = await getPreview();
      assert.match(stalePreview.detail, /将新增 1 个账号/);
      await page.evaluate(
        (site) => window.hub.addSite({ ...site, name: '本机测试站点' }),
        conflictingSite,
      );
      const afterSiteAdded = await persisted();
      await respond(1);
      await page
        .getByRole('alert')
        .getByText(/账号或站点在预览期间发生变化/)
        .waitFor();
      assert.deepEqual(await persisted(), afterSiteAdded);

      await restoredImport.press('Enter');
      const conflictPreview = await getPreview();
      assert.deepEqual(conflictPreview.buttons, ['关闭']);
      assert.match(conflictPreview.detail, /将新增 0 个账号\n已有账号 0 个.*\n站点配置冲突 1 个/);
      await respond(0);
      await page
        .getByRole('status')
        .getByText('1 个账号因本机站点配置不同而跳过。', { exact: true })
        .waitFor();
      assert.deepEqual(await persisted(), afterSiteAdded);

      await restoredImport.press('Enter');
      assert.deepEqual(await getPreview(), preview);
      await respond(1);
      await page.getByRole('status').getByText('已导入 3 个账号。', { exact: true }).waitFor();
      const imported = await snapshot();
      assert.equal(imported.checkinSkips[ids.first].reason, 'login');
      assert.equal(
        imported.accounts.find((account) => account.id === ids.second).identityId,
        ids.work,
      );
      assert.equal(
        imported.accounts.find((account) => account.id === ids.second).checkin.refreshCount,
        5,
      );
      assert.equal(
        imported.accounts.find((account) => account.id === ids.third).identityId,
        ids.finance,
      );
      assert.ok(imported.accounts.find((account) => account.id === ids.third).archivedAt);
      assert.deepEqual(imported.settings, before.settings);
      const afterImport = await persisted();
      await restoredImport.press('Enter');
      const duplicatePreview = await getPreview();
      assert.deepEqual(duplicatePreview.buttons, ['关闭']);
      assert.match(duplicatePreview.detail, /将新增 0 个账号\n已有账号 3 个/);
      await respond(0);
      await page.getByRole('status').getByText('跳过 3 个已有账号。', { exact: true }).waitFor();
      assert.deepEqual(await persisted(), afterImport);
      await app.close();
      app = undefined;
      await launch(restoredData);
      assert.deepEqual(
        JSON.parse(JSON.stringify((await snapshot()).accounts)),
        JSON.parse(JSON.stringify(imported.accounts)),
      );

      const credentialsRestored = await app.evaluate(async (_, id) => {
        const { remote, store } = globalThis.__hubTest;
        const account = store.state.accounts.find((candidate) => candidate.id === id);
        const site = store.state.sites.find((candidate) => candidate.id === account.siteId);
        const cookies = remote.session(account).cookies;
        const before = await cookies.get({ url: site.origin, name: 'fixture_user' });
        await cookies.set({ url: site.origin, name: 'fixture_user', value: '101' });
        return before.length > 0;
      }, ids.second);
      assert.equal(credentialsRestored, false);

      backupSite.mode = 'wrong';
      await assert.rejects(
        () => page.evaluate((id) => window.hub.bindAccount(id), ids.second),
        /与已绑定用户 ID 不一致/,
      );
      let restored = (await snapshot()).accounts.find((account) => account.id === ids.second);
      assert.equal(restored.remoteUserId, '101');
      assert.equal(restored.needsBinding, true);
      backupSite.mode = 'normal';
      await page.evaluate((id) => window.hub.bindAccount(id), ids.second);
      const bound = await snapshot();
      restored = bound.accounts.find((account) => account.id === ids.second);
      assert.equal(restored.needsBinding, undefined);
      assert.equal(restored.block, null);
      assert.equal(bound.checkinSkips[ids.second], undefined);
      assert.equal(backupSite.attempts.size, 0);
    },
  );
  assert.deepEqual(pageErrors, []);
  const artifacts = resolve(repo, '../artifacts');
  await mkdir(artifacts, { recursive: true });
  await writeFile(
    resolve(artifacts, 'verification.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        checks,
        pageErrors,
        scope: 'Local mock only. No real provider accounts used.',
      },
      null,
      2,
    ),
  );
  console.log(`PASS ${checks.length} Electron integration scenarios; no renderer exceptions.`);
} catch (error) {
  if (page && !page.isClosed()) await capture('failure.png').catch(() => {});
  throw error;
} finally {
  if (app) await app.close();
  await backupSite?.close();
  const rel = relative(scratch, data);
  if (rel && !rel.startsWith('..') && !isAbsolute(rel))
    await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
