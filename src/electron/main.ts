import { app, BrowserWindow, ipcMain, dialog, powerMonitor, session, type Session } from 'electron';
import { basename, extname, resolve, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { autoUpdater } from 'electron-updater';
import { SqliteRepository } from '../core/store.ts';
import { Scheduler } from '../core/scheduler.ts';
import { allRealSites } from '../core/batch-scope.ts';
import { itemNeedsReview, skipNeedsReview } from '../core/batch-review.ts';
import { validDailyTime } from '../core/schedule-time.ts';
import { isChatflowsSite } from '../core/chatflows.ts';
import {
  dayKey,
  finalizeHealth,
  recordManualCheckin,
  recordSitePageCheckin,
  undoSitePageCheckin,
  view,
} from '../core/health.ts';
import type {
  Batch,
  BatchMode,
  Behavior,
  Settings,
  Snapshot,
  SiteInput,
  AccountInput,
  LoginMethod,
  CheckinPreference,
} from '../core/types.ts';
import { addSite, createAccount, createProfile, siteFor } from '../core/sites.ts';
import { RemoteIdentities } from './remote-identities.ts';
import { DemoSite } from './demo-site.ts';
import { Identities } from './identities.ts';
import { DesktopTray } from './tray.ts';
import { flushSessionStorage } from './session-storage.ts';
import { diagnoseConnection } from './diagnostics.ts';
import { renameAccount, archiveAccount } from '../core/account-management.ts';
import { setCheckinPreference } from '../core/checkin-method.ts';
import { exportAccountBackup, mergeAccountBackup } from '../core/account-backup.ts';
import { readAccountFile, writeAccountFile } from './account-files.ts';
import { AppUpdates } from './app-updates.ts';
import { resolveDataRoot } from './data-path.ts';
import { findModelClis, ModelTester } from './model-testing.ts';
import type { ModelTestInput } from '../core/model-testing.ts';
import { refreshBalances, validateBalanceUnit } from '../core/balances.ts';
import type { BalanceUnit, BalanceRefreshProgress } from '../core/types.ts';

const dataRoot = resolveDataRoot({
  appPath: app.getAppPath(),
  appDataPath: app.getPath('appData'),
  isPackaged: app.isPackaged,
  override: process.env.IDENTITY_HUB_DATA_DIR,
});
mkdirSync(join(dataRoot, 'browser'), { recursive: true });
app.setPath('userData', join(dataRoot, 'browser'));
app.setPath('sessionData', join(dataRoot, 'browser'));
app.commandLine.appendSwitch('disk-cache-size', '33554432');
const port = Number(process.env.IDENTITY_HUB_DEMO_PORT ?? 48763);
let store: SqliteRepository | undefined;
let demo: DemoSite | undefined;
let scheduler: Scheduler | undefined;
let timer: NodeJS.Timeout | undefined;
let quitStage: 'waiting-for-tasks' | 'saving-sessions' | 'ready' | undefined;
let desktopTray: DesktopTray | undefined;
let mainWindow: BrowserWindow | undefined;
const modelTester = new ModelTester();
let balanceStop: AbortController | undefined;
let balanceProgress: BalanceRefreshProgress | undefined;
const persistentSessions = new Set<Session>();
app.on('session-created', (browserSession) => {
  if (browserSession.isPersistent()) persistentSessions.add(browserSession);
});
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!desktopTray?.quitting) desktopTray?.show();
  });
  void app
    .whenReady()
    .then(async () => {
      store = new SqliteRepository(join(dataRoot, 'hub.sqlite'));
      demo = new DemoSite(
        store.db,
        () => store!.state.accounts.filter((a) => a.siteId === 'local-demo'),
        port,
      );
      await demo.start();
      const updateTray = () =>
        desktopTray?.update(scheduler?.busy ?? false, scheduler?.isScheduledPaused() ?? false);
      const changed = () => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('hub:changed');
        updateTray();
      };
      let preparingUpdate = false;
      const updates = new AppUpdates(
        app.isPackaged && process.platform === 'win32' ? autoUpdater : undefined,
        () => {
          if (updates.state.status !== 'installing') preparingUpdate = false;
          changed();
        },
      );
      const identities = new Identities(demo, changed);
      store.state.sites!.find((site) => site.id === 'local-demo')!.origin = demo.origin;
      await identities.initialize(store.state.accounts.filter((a) => a.siteId === 'local-demo'));
      const main = new BrowserWindow({
        width: 1360,
        height: 880,
        minWidth: 360,
        minHeight: 640,
        title: 'Identity Hub',
        autoHideMenuBar: true,
        backgroundColor: '#f3f6f6',
        webPreferences: {
          preload: join(__dirname, 'preload.cjs'),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
        },
      });
      const url = pathToFileURL(resolve(__dirname, '../dist/index.html')).href;
      mainWindow = main;
      desktopTray = new DesktopTray(
        main,
        () => store!.state.settings,
        () => app.quit(),
      );
      main.on('close', (event) => {
        if (!event.defaultPrevented && !desktopTray?.quitting) {
          event.preventDefault();
          app.quit();
        }
      });
      const remote = new RemoteIdentities(store, changed);
      scheduler = new Scheduler(
        store,
        {
          execute: (a, signal) =>
            a.siteId === 'local-demo' ? identities.execute(a) : remote.execute(a, signal),
          verify: (a) => (a.siteId === 'local-demo' ? identities.verify(a) : remote.verify(a)),
          windowIssue: (a) =>
            a.siteId === 'local-demo' ? identities.windowIssue(a) : remote.windowIssue(a),
        },
        changed,
      );
      scheduler.onBatchCompleted = (batch: Batch) => {
        if (
          batch.mode !== 'scheduled' ||
          batch.reviewNotified ||
          !store!.state.settings.scheduledAlerts
        )
          return;
        const current = new Map(store!.state.accounts.map((a) => [a.id, a]));
        const items = batch.items.filter((item) => {
          const a = current.get(item.accountId);
          if (!a || a.manualOnly || !itemNeedsReview(item)) return false;
          const skip = scheduler!.skipReason(a);
          return !skip || skipNeedsReview(skip.reason);
        });
        if (
          items.length &&
          desktopTray!.notifyScheduledReview(items.length, {
            batchId: batch.id,
            accountId: items[0].accountId,
          })
        ) {
          batch.reviewNotified = true;
          store!.save();
        }
      };
      const account = (id: unknown) => {
        if (typeof id !== 'string') throw new Error('无效账号');
        const a = store!.state.accounts.find((a) => a.id === id);
        if (!a) throw new Error('账号不存在');
        return a;
      };
      const idle = () => {
        if (scheduler!.busy) throw new Error('请等待当前批次完成后再操作。');
      };
      let transferringAccounts = false;
      const transferAccounts = async <T>(transfer: () => Promise<T>): Promise<T> => {
        idle();
        if (transferringAccounts) throw new Error('请先完成当前的账号导入或导出。');
        transferringAccounts = true;
        try {
          return await transfer();
        } finally {
          transferringAccounts = false;
        }
      };
      const accountFileFilters = [{ name: 'Identity Hub 账号文件', extensions: ['json'] }];
      const handle = (name: string, fn: (...args: any[]) => unknown) =>
        ipcMain.handle(name, (event, ...args) => {
          if (
            event.sender !== main.webContents ||
            event.senderFrame !== main.webContents.mainFrame ||
            event.senderFrame.url !== url
          )
            throw new Error('不受信任的操作来源');
          if (desktopTray?.quitting && name !== 'hub:snapshot')
            throw new Error('应用正在保存数据并退出。');
          if (preparingUpdate && name !== 'hub:snapshot') throw new Error('应用正在准备安装更新。');
          return fn(...args);
        });
      handle('hub:snapshot', (): Snapshot => {
        const now = scheduler!.now();
        const today = dayKey(now);
        for (const a of store!.state.accounts)
          finalizeHealth(a, scheduler!.today(a), store!.state.settings.failureThreshold);
        const checkinSkips: Snapshot['checkinSkips'] = {};
        for (const a of store!.state.accounts) {
          const skip = scheduler!.skipReason(a);
          if (skip) checkinSkips[a.id] = skip;
        }
        return {
          sites: store!.state.sites!,
          profiles: store!.state.profiles,
          activeSiteId: allRealSites,
          accounts: store!.state.accounts.map((a) => view(a, scheduler!.today(a))),
          checkinSkips,
          batches: store!.state.batches,
          settings: store!.state.settings,
          today,
          scheduledPausedToday: scheduler!.isScheduledPaused(today),
          busy: scheduler!.busy,
          balanceRefresh: balanceProgress,
          siteUrl: demo!.origin,
          demo: false,
          trayAvailable: desktopTray?.available ?? false,
          trayAlertsAvailable: desktopTray?.alertsAvailable ?? false,
          appVersion: app.getVersion(),
          update: updates.state,
          openIdentityIds: [
            ...new Set([...identities.windows.keys(), ...remote.openIdentityIds()]),
          ],
          openAccountIds: store!.state.accounts
            .filter((a) =>
              a.siteId === 'local-demo'
                ? identities.windows.has(a.identityId)
                : remote.windows.has(a.id),
            )
            .map((a) => a.id),
          verifiableAccountIds: store!.state.accounts
            .filter((a) => !a.needsBinding && (a.siteId === 'local-demo' || remote.canVerify(a)))
            .map((a) => a.id),
        };
      });
      handle('hub:update-check', () => updates.check());
      handle('hub:update-download', () => updates.download());
      handle('hub:update-install', () => {
        idle();
        if (modelTester.busy) throw new Error('请先完成或取消模型测试。');
        if (transferringAccounts) throw new Error('请先完成当前的账号导入或导出。');
        return updates.install(async () => {
          preparingUpdate = true;
          try {
            store!.save();
            await Promise.all([...persistentSessions].map(flushSessionStorage));
          } catch {
            throw new Error('无法保存本地数据，请检查磁盘空间和文件权限后重试。');
          }
          if (desktopTray?.quitting) throw new Error('应用正在退出，请重新打开后安装更新。');
        });
      });
      handle('hub:model-clis', () => findModelClis());
      handle('hub:model-test-cancel', () => modelTester.cancel());
      handle('hub:model-test', async (input: ModelTestInput) => {
        if (modelTester.busy) throw new Error('已有模型测试正在执行，请等待或取消。');
        if (input?.accountId) {
          const linked = account(input.accountId);
          if (linked.archivedAt || linked.siteId === 'local-demo')
            throw new Error('请选择未归档的真实账号。');
        }
        // API keys use an ephemeral, account-scoped session and never enter the browser login session.
        const testSession = session.fromPartition(`model-test:${input?.accountId ?? 'standalone'}`);
        try {
          return await modelTester.run(
            input,
            resolve(dataRoot, '../scratch'),
            (requestUrl, init) => testSession.fetch(requestUrl, init),
            (text) => {
              if (!main.isDestroyed()) main.webContents.send('hub:model-text', text);
            },
          );
        } finally {
          await testSession.clearStorageData();
        }
      });
      handle('hub:export-accounts', () =>
        transferAccounts(async () => {
          const { canceled, filePath } = await dialog.showSaveDialog(main, {
            title: '导出全部账号',
            defaultPath: join(dataRoot, `Identity-Hub-accounts-${dayKey()}.json`),
            filters: accountFileFilters,
          });
          if (canceled || !filePath || desktopTray?.quitting) return null;
          if (extname(filePath).toLowerCase() !== '.json') throw new Error('请使用 .json 文件名。');
          idle();
          const backup = exportAccountBackup(store!.state);
          if (!backup.accounts.length) throw new Error('添加账号后即可导出。');
          await writeAccountFile(filePath, backup);
          return { fileName: basename(filePath), accountCount: backup.accounts.length };
        }),
      );
      handle('hub:import-accounts', () =>
        transferAccounts(async () => {
          const { canceled, filePaths } = await dialog.showOpenDialog(main, {
            title: '导入账号',
            defaultPath: dataRoot,
            filters: accountFileFilters,
            properties: ['openFile'],
          });
          if (canceled || !filePaths[0] || desktopTray?.quitting) return null;
          const payload = await readAccountFile(filePaths[0]);
          if (desktopTray?.quitting) return null;
          idle();
          const allowLocal = process.env.IDENTITY_HUB_E2E === '1';
          const current = store!.state;
          const { state: proposed, result: preview } = mergeAccountBackup(
            current,
            payload,
            allowLocal,
          );
          const previewIds = proposed.accounts
            .slice(current.accounts.length)
            .map((account) => account.id);
          const { response } = await dialog.showMessageBox(main, {
            type: 'info',
            title: '账号导入预览',
            message: preview.added ? '确认导入账号？' : '没有可新增的账号',
            detail: [
              basename(filePaths[0]),
              '',
              `将新增 ${preview.added} 个账号`,
              `已有账号 ${preview.skipped} 个（跳过）`,
              `站点配置冲突 ${preview.siteConflicts} 个账号（跳过）`,
            ].join('\n'),
            buttons: preview.added ? ['取消', '确认导入'] : ['关闭'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          });
          if (desktopTray?.quitting) return null;
          if (!preview.added) return preview;
          if (response !== 1) return null;
          idle();

          const previous = store!.state;
          const { state, result } = mergeAccountBackup(previous, payload, allowLocal);
          if (
            result.added !== preview.added ||
            result.skipped !== preview.skipped ||
            result.siteConflicts !== preview.siteConflicts ||
            previewIds.some(
              (id, index) => state.accounts[previous.accounts.length + index].id !== id,
            )
          )
            throw new Error('账号或站点在预览期间发生变化，请重新选择文件查看导入结果。');
          store!.state = state;
          try {
            store!.save();
          } catch {
            store!.state = previous;
            throw new Error('无法保存导入的账号，请检查磁盘空间和文件权限。');
          }
          changed();
          return result;
        }),
      );
      handle('hub:run', (mode: unknown, ids: unknown, scope: unknown) => {
        if (!['healthy', 'all', 'selected'].includes(String(mode))) throw new Error('无效签到模式');
        if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')))
          throw new Error('无效账号列表');
        if (
          scope !== undefined &&
          scope !== allRealSites &&
          !store!.state.sites!.some((site) => site.id === scope)
        )
          throw new Error('未知站点');
        return scheduler!.start(
          mode as BatchMode,
          ids as string[] | undefined,
          scope as string | undefined,
        );
      });
      handle('hub:open', (id: unknown) => {
        idle();
        const a = account(id);
        if (a.archivedAt) throw new Error('请先恢复已归档账号');
        return a.siteId === 'local-demo' ? identities.open(a) : remote.open(a);
      });
      handle('hub:open-provider-login', (identityId: unknown, provider: unknown) => {
        idle();
        if (typeof identityId !== 'string' || (provider !== 'github' && provider !== 'linuxdo'))
          throw new Error('请选择有效的浏览器身份和登录服务。');
        return remote.openProviderLogin(identityId, provider);
      });
      handle('hub:verify', (id: unknown) => scheduler!.verify(account(id).id));
      handle(
        'hub:record-manual-checkin',
        (id: unknown, expectedCycle: unknown, result: unknown) => {
          idle();
          if (result !== 'checked' && result !== 'unchecked' && result !== 'undo')
            throw new Error('请选择原站签到状态。');
          const a = account(id);
          const now = scheduler!.now();
          const cycle = dayKey(now, scheduler!.timezone(a));
          if (expectedCycle !== cycle)
            throw new Error('站点签到周期已更新，请重新查看原站再记录。');
          const prior = { ...a };
          if (isChatflowsSite(siteFor(store!.state, a))) {
            if (result === 'unchecked') throw new Error('请在原站确认今日签到成功后再标记。');
            const recorded =
              result === 'undo'
                ? undoSitePageCheckin(a, cycle)
                : recordSitePageCheckin(a, cycle, now);
            if (!recorded) return;
          } else {
            if (result === 'undo') throw new Error('此账号没有可撤回的手动标记。');
            if (a.siteId === 'local-demo' || remote.canVerify(a))
              throw new Error('此账号可自动核实，请使用“核实签到状态”。');
            recordManualCheckin(a, cycle, result, now);
          }
          try {
            store!.save();
          } catch {
            Object.assign(a, prior);
            if (!prior.sitePageCheckinUndo) delete a.sitePageCheckinUndo;
            throw new Error('保存核实结果失败，请检查磁盘后重试。');
          }
          changed();
        },
      );
      handle('hub:enabled', (id: unknown, enabled: unknown) => {
        idle();
        if (typeof enabled !== 'boolean') throw new Error('无效设置');
        const a = account(id);
        if (a.archivedAt) throw new Error('请先恢复已归档账号');
        a.enabled = enabled;
        scheduler!.persist();
      });
      handle('hub:manual-only', (id: unknown, manualOnly: unknown) => {
        idle();
        if (typeof manualOnly !== 'boolean') throw new Error('无效设置');
        const a = account(id);
        if (a.archivedAt) throw new Error('请先恢复已归档账号');
        a.manualOnly = manualOnly;
        scheduler!.persist();
      });
      handle('hub:behavior', (id: unknown, behavior: unknown) => {
        idle();
        if (account(id).siteId !== 'local-demo') throw new Error('真实站点不支持模拟故障');
        if (
          !['success', 'fail', 'uncertain', 'rate_limit', 'wrong_identity'].includes(
            String(behavior),
          )
        )
          throw new Error('无效模拟响应');
        demo!.setBehavior(account(id).id, behavior as Behavior);
        scheduler!.persist();
      });
      handle('hub:expire', async (id: unknown) => {
        idle();
        const a = account(id);
        if (a.siteId !== 'local-demo') throw new Error('真实站点不支持模拟故障');
        await identities.expire(a);
        a.block = 'login';
        a.message = '模拟登录已过期，请重新登录';
        scheduler!.persist();
      });
      handle('hub:add-site', (input: SiteInput) => {
        idle();
        const site = addSite(store!.state, input, process.env.IDENTITY_HUB_E2E === '1');
        scheduler!.persist();
        return site.id;
      });
      handle('hub:add-profile', (name: string) => {
        idle();
        const profile = createProfile(store!.state, name);
        scheduler!.persist();
        return profile.id;
      });
      handle('hub:add-account', (input: AccountInput) => {
        idle();
        const a = createAccount(store!.state, input);
        scheduler!.persist();
        return a.id;
      });
      handle('hub:bind', async (id: unknown) => {
        idle();
        const a = account(id);
        if (a.siteId === 'local-demo') throw new Error('模拟账号已绑定');
        if (a.archivedAt) throw new Error('请先恢复已归档账号');
        scheduler!.busy = true;
        const task = remote.bind(a).finally(() => {
          scheduler!.busy = false;
          scheduler!.persist();
        });
        scheduler!.completion = task.catch(() => {});
        return task;
      });
      handle('hub:login-method', (id: unknown, method: LoginMethod) => {
        idle();
        if (!['manual', 'linuxdo', 'github'].includes(method)) throw new Error('无效登录方式');
        const a = account(id);
        a.loginMethod = method;
        scheduler!.persist();
      });
      handle('hub:checkin-method', (id: unknown, preference: CheckinPreference) => {
        idle();
        const a = account(id);
        setCheckinPreference(a, siteFor(store!.state, a).kind, preference);
        scheduler!.persist();
      });
      handle('hub:rename-account', (id: unknown, name: unknown) => {
        idle();
        renameAccount(account(id), name);
        scheduler!.persist();
      });
      handle('hub:archive-account', (id: unknown, archived: unknown) => {
        idle();
        if (typeof archived !== 'boolean') throw new Error('无效归档操作');
        const a = account(id);
        if (identities.windows.has(a.identityId) || remote.windows.has(a.id))
          throw new Error('请先关闭此账号的站点窗口，再归档账号。');
        archiveAccount(a, archived);
        scheduler!.persist();
      });
      handle('hub:diagnose-account', (id: unknown) => {
        idle();
        const a = account(id);
        if (a.archivedAt) throw new Error('请先恢复已归档账号');
        const manager = a.siteId === 'local-demo' ? identities : remote;
        scheduler!.busy = true;
        changed();
        const task = diagnoseConnection(
          a,
          siteFor(store!.state, a),
          manager.session(a),
          a.siteId === 'local-demo'
            ? identities.windows.has(a.identityId)
            : remote.isProfileOpen(a.identityId),
          a.siteId === 'local-demo'
            ? identities.windows.has(a.identityId)
            : remote.windows.has(a.id),
        )
          .then((report) => {
            a.diagnostic = report;
            return report;
          })
          .finally(() => {
            scheduler!.busy = false;
            scheduler!.persist();
          });
        scheduler!.completion = task.then(
          () => {},
          () => {},
        );
        return task;
      });
      handle('hub:balance-unit', (siteId: unknown, input: BalanceUnit | null) => {
        idle();
        const site = store!.state.sites?.find((s) => s.id === siteId && s.kind !== 'demo');
        if (!site) throw new Error('请选择真实站点。');
        const previous = site.balanceUnit;
        site.balanceUnit = validateBalanceUnit(input);
        try {
          store!.save();
        } catch {
          site.balanceUnit = previous;
          throw new Error('换算设置保存失败，请重试。');
        }
        changed();
      });
      handle('hub:stop-balance-refresh', () => {
        balanceStop?.abort();
        if (balanceProgress) balanceProgress.stopping = true;
        changed();
      });
      handle('hub:refresh-balances', (ids: unknown) => {
        idle();
        if (
          !Array.isArray(ids) ||
          !ids.length ||
          ids.length > 1000 ||
          !ids.every((id) => typeof id === 'string')
        )
          throw new Error('请选择 1–1000 个账号刷新余额。');
        scheduler!.busy = true;
        balanceStop = new AbortController();
        changed();
        const task = refreshBalances(
          store!,
          ids,
          (a) => remote.readBalance(a),
          () => new Date(),
          changed,
          {
            signal: balanceStop.signal,
            progress: (progress) => {
              balanceProgress = { ...progress, stopping: balanceStop?.signal.aborted || undefined };
              changed();
            },
          },
        ).finally(() => {
          scheduler!.busy = false;
          balanceStop = undefined;
          balanceProgress = undefined;
          changed();
        });
        scheduler!.completion = task.then(
          () => {},
          () => {},
        );
        return task;
      });
      handle('hub:settings', (value: Settings) => {
        idle();
        if (
          !value ||
          typeof value.scheduled !== 'boolean' ||
          !validDailyTime(value.runAt) ||
          !Number.isInteger(value.failureThreshold) ||
          value.failureThreshold < 2 ||
          value.failureThreshold > 7 ||
          (value.closeToTray !== undefined && typeof value.closeToTray !== 'boolean') ||
          (value.scheduledAlerts !== undefined && typeof value.scheduledAlerts !== 'boolean')
        )
          throw new Error('每日签到时间请选北京时间 12:00 至 23:59，失败门槛为 2–7 个周期');
        store!.state.settings = {
          scheduled: value.scheduled,
          runAt: value.runAt,
          failureThreshold: value.failureThreshold,
          closeToTray: value.closeToTray ?? store!.state.settings.closeToTray ?? true,
          scheduledAlerts: value.scheduledAlerts ?? store!.state.settings.scheduledAlerts ?? true,
        };
        scheduler!.persist();
      });
      handle('hub:scheduled-paused', (paused: unknown, expectedDay: unknown) => {
        if (typeof paused !== 'boolean' || typeof expectedDay !== 'string')
          throw new Error('无效的今日计划操作。');
        scheduler!.setScheduledPaused(paused, expectedDay);
      });
      main.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      main.webContents.on('will-navigate', (event, target) => {
        if (target !== url) event.preventDefault();
      });
      await main.loadURL(url);
      main.show();
      const tick = () => {
        if (desktopTray?.quitting || preparingUpdate) return;
        try {
          scheduler!.tick();
        } catch {
          console.error('定时计划未能保存或启动，将在下次调度重试。');
        }
        updateTray();
      };
      timer = setInterval(tick, 30000);
      tick();
      powerMonitor.on('resume', tick);
      if (process.env.IDENTITY_HUB_E2E === '1')
        (globalThis as any).__hubTest = {
          identities,
          remote,
          demo,
          scheduler,
          store,
          main,
          desktopTray,
        };
    })
    .catch((error) => {
      dialog.showErrorBox(
        'Identity Hub 无法启动',
        `请确认模拟站点端口 ${port} 未被占用。\n${error.message}`,
      );
      app.quit();
    });
}
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (event) => {
  balanceStop?.abort();
  const testingModel = modelTester.busy;
  modelTester.cancel();
  if (desktopTray) desktopTray.quitting = true;
  if (timer) clearInterval(timer);
  if (quitStage === 'waiting-for-tasks' || quitStage === 'saving-sessions') {
    event.preventDefault();
    return;
  }
  if (!scheduler?.busy && !testingModel) return;
  event.preventDefault();
  quitStage = 'waiting-for-tasks';
  scheduler?.stopScheduled();
  void Promise.all([scheduler?.completion, modelTester.completion])
    .catch(() => console.error('退出前的任务未能正常结束。'))
    .finally(() => {
      quitStage = undefined;
      app.quit();
    });
});
app.on('will-quit', (event) => {
  if (persistentSessions.size && quitStage !== 'ready') {
    event.preventDefault();
    if (quitStage === 'saving-sessions') return;
    quitStage = 'saving-sessions';
    // Closed identity windows can have queued writes in their persistent partitions.
    void Promise.allSettled([...persistentSessions].map(flushSessionStorage)).then((results) => {
      if (results.some((result) => result.status === 'rejected'))
        console.error('退出前有浏览器会话未能确认写入磁盘。');
      quitStage = 'ready';
      app.quit();
    });
    return;
  }
  demo?.close();
  desktopTray?.destroy();
  store?.close();
});
