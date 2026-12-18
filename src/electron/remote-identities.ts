import { BrowserWindow, WebContentsView, session, type WebContents, type Session } from 'electron';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Account, LoginProvider, Outcome, Repository, Site } from '../core/types.ts';
import { siteFor, isSiteOrigin, isLoopbackHost, siteEntryUrl } from '../core/sites.ts';
import { dayKey, applyOutcome } from '../core/health.ts';
import { recordQuota } from '../core/balances.ts';
import {
  anyRouterOutcome,
  readFailure,
  record,
  standardStatus,
  userInfo,
  type UserInfo,
} from '../core/provider-contracts.ts';
import { SiteSession, loadRefreshPage } from './browser-transport.ts';
import { flushSessionStorage } from './session-storage.ts';
import {
  checkinUnavailable,
  defaultCheckin,
  refreshIntervalSeconds,
} from '../core/checkin-method.ts';

interface LoginProof {
  user: UserInfo;
  origin: string;
  at: number;
}
interface IdentityWindow {
  identityId: string;
  window: BrowserWindow;
  web: WebContents;
  popups: Set<BrowserWindow>;
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const loginProofLifetimeMs = 600000;
const providerLogins = {
  github: { name: 'GitHub', url: 'https://github.com/login' },
  linuxdo: { name: 'Linux DO', url: 'https://linux.do/login' },
} satisfies Record<LoginProvider, { name: string; url: string }>;

export class RemoteIdentities {
  windows = new Map<string, IdentityWindow>();
  providerWindows = new Map<string, Map<LoginProvider, BrowserWindow>>();
  proofs = new Map<string, LoginProof>();
  configured = new Set<string>();
  constructor(
    public repo: Repository,
    public changed: () => void,
  ) {}
  session(a: Pick<Account, 'identityId'>): Session {
    const ses = session.fromPartition(`persist:${a.identityId}`);
    if (!this.configured.has(a.identityId)) {
      ses.setPermissionRequestHandler((_web, _permission, callback) => callback(false));
      ses.setPermissionCheckHandler(() => false);
      ses.on('will-download', (event) => event.preventDefault());
      this.configured.add(a.identityId);
    }
    return ses;
  }
  allowed(url: string, site: Site): boolean {
    try {
      const parsed = new URL(url);
      return (
        !parsed.username &&
        !parsed.password &&
        (parsed.protocol === 'https:' ||
          (site.origin.startsWith('http:') &&
            isLoopbackHost(new URL(site.origin).hostname) &&
            parsed.protocol === 'http:' &&
            isLoopbackHost(parsed.hostname)))
      );
    } catch {
      return false;
    }
  }
  observeLogin(web: WebContents, site: Site, save: (proof: LoginProof) => void): void {
    try {
      web.debugger.attach('1.3');
    } catch {
      return;
    }
    void web.debugger.sendCommand('Network.enable').catch(() => {});
    const requests = new Map<string, string>();
    web.debugger.on('message', (_event, method, params) => {
      if (method === 'Network.responseReceived') {
        try {
          const url = new URL(params.response.url);
          if (
            isSiteOrigin(site, url.origin) &&
            ['/api/user/login', '/api/oauth/github', '/api/oauth/linuxdo'].includes(url.pathname) &&
            params.response.status === 200
          )
            requests.set(params.requestId, url.origin);
        } catch {}
      }
      if (method !== 'Network.loadingFinished' || !requests.has(params.requestId)) return;
      const origin = requests.get(params.requestId)!;
      requests.delete(params.requestId);
      void web.debugger
        .sendCommand('Network.getResponseBody', { requestId: params.requestId })
        .then((result) => {
          if (typeof result.body !== 'string' || result.body.length > 100000) return;
          const body = result.base64Encoded
            ? Buffer.from(result.body, 'base64').toString('utf8')
            : result.body;
          const user = userInfo(JSON.parse(body));
          if (user) save({ user, origin, at: Date.now() });
        })
        .catch(() => {});
    });
  }
  secure(web: WebContents, site: Site): void {
    web.on('will-navigate', (event, url) => {
      if (!this.allowed(url, site)) event.preventDefault();
    });
    web.on('will-redirect', (event, url) => {
      if (!this.allowed(url, site)) event.preventDefault();
    });
  }
  isProfileOpen(identityId: string): boolean {
    return (
      this.providerWindows.has(identityId) ||
      [...this.windows.values()].some((entry) => entry.identityId === identityId)
    );
  }
  openIdentityIds(): string[] {
    return [
      ...this.providerWindows.keys(),
      ...[...this.windows.values()].map((entry) => entry.identityId),
    ];
  }
  windowIssue(a: Account, site = siteFor(this.repo.state, a)): string | null {
    if (this.providerWindows.has(a.identityId)) return '请关闭该浏览器身份的第三方登录窗口后再签到';
    const open = [...this.windows.values()].filter((entry) => entry.identityId === a.identityId);
    if (!open.length) return null;
    const entry = this.windows.get(a.id);
    if (
      a.checkin?.method !== 'refresh' ||
      !entry ||
      entry.popups.size ||
      site.kind === 'new-api-session' ||
      open.length > 1
    )
      return '此浏览器身份正在使用，请关闭该身份的所有站点窗口后再签到';
    if (entry.web.isDestroyed() || entry.web.isLoadingMainFrame())
      return '请等待身份窗口加载完成后再刷新';
    const address = entry.web.getURL();
    if (!URL.canParse(address) || new URL(address).origin !== site.origin)
      return '请先在身份窗口回到本站再刷新';
    return null;
  }
  labelWindow(win: BrowserWindow, web: WebContents, label: string): void {
    const update = () => {
      if (win.isDestroyed() || web.isDestroyed()) return;
      const address = web.getURL();
      const host = /^https?:\/\//.test(address) ? new URL(address).host : '';
      win.setTitle(host ? `${label} · ${host}` : label);
    };
    win.on('page-title-updated', (event) => event.preventDefault());
    web.on('did-navigate', update);
    update();
  }
  async openProviderLogin(identityId: string, provider: LoginProvider): Promise<void> {
    const profile = this.repo.state.profiles.find((p) => p.id === identityId);
    if (!profile) throw new Error('浏览器身份不存在');
    const windows = this.providerWindows.get(identityId) ?? new Map<LoginProvider, BrowserWindow>();
    const existing = windows.get(provider);
    if (existing) {
      existing.show();
      existing.focus();
      return;
    }
    const { name, url } = providerLogins[provider];
    const providerHost = new URL(url).hostname;
    const label = `【${profile.name}】${name}`;
    const ses = this.session({ identityId });
    const win = new BrowserWindow({
      width: 1080,
      height: 800,
      title: label,
      autoHideMenuBar: true,
      webPreferences: {
        session: ses,
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true,
      },
    });
    const web = win.webContents;
    const allowProviderNavigation = (event: Electron.Event, url: string) => {
      if (!URL.canParse(url)) return event.preventDefault();
      const parsed = new URL(url);
      const expectedHost =
        parsed.hostname === providerHost ||
        (provider === 'linuxdo' && parsed.hostname.endsWith('.linux.do'));
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !expectedHost)
        event.preventDefault();
    };
    web.on('will-navigate', allowProviderNavigation);
    web.on('will-redirect', allowProviderNavigation);
    web.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.labelWindow(win, web, label);
    windows.set(provider, win);
    this.providerWindows.set(identityId, windows);
    win.on('closed', () => {
      windows.delete(provider);
      if (!windows.size) this.providerWindows.delete(identityId);
      void flushSessionStorage(ses).catch(() => {});
      this.changed();
    });
    this.changed();
    try {
      await win.loadURL(url);
    } catch (error) {
      if (win.isDestroyed()) return;
      if (error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED') return;
      win.close();
      throw new Error(`无法打开 ${name}，请检查网络后重试。`);
    }
  }
  open(a: Account): void {
    const old = this.windows.get(a.id);
    if (old) {
      old.window.show();
      old.window.focus();
      return;
    }
    const site = siteFor(this.repo.state, a);
    const profile = this.repo.state.profiles.find((p) => p.id === a.identityId);
    if (!profile) throw new Error('浏览器身份不存在');
    const label = `【${profile.name}】${site.name}`;
    const ses = this.session(a);
    const win = new BrowserWindow({
      width: 1080,
      height: 800,
      title: label,
      autoHideMenuBar: true,
      webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true },
    });
    const content = new WebContentsView({
      webPreferences: {
        session: ses,
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        webSecurity: true,
      },
    });
    win.contentView.addChildView(content);
    const entry: IdentityWindow = {
      identityId: a.identityId,
      window: win,
      web: content.webContents,
      popups: new Set(),
    };
    this.windows.set(a.id, entry);
    this.labelWindow(win, entry.web, label);
    entry.web.on('did-start-loading', this.changed);
    entry.web.on('did-stop-loading', this.changed);
    this.changed();
    win.show();
    const resize = () => {
      const [width, height] = win.getContentSize();
      content.setBounds({ x: 0, y: 0, width, height });
    };
    resize();
    win.on('resize', resize);
    const proof = (p: LoginProof) => {
      this.proofs.set(a.id, p);
    };
    this.secure(content.webContents, site);
    this.observeLogin(content.webContents, site, proof);
    content.webContents.setWindowOpenHandler((details) =>
      this.allowed(details.url, site)
        ? {
            action: 'allow',
            overrideBrowserWindowOptions: {
              parent: win,
              title: `${label} · 授权窗口`,
              autoHideMenuBar: true,
              webPreferences: {
                session: ses,
                sandbox: true,
                nodeIntegration: false,
                contextIsolation: true,
                webSecurity: true,
                preload: undefined,
              },
            },
          }
        : { action: 'deny' },
    );
    content.webContents.on('did-create-window', (child) => {
      entry.popups.add(child);
      this.labelWindow(child, child.webContents, `${label} · 授权窗口`);
      this.secure(child.webContents, site);
      this.observeLogin(child.webContents, site, proof);
      child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      this.changed();
      child.on('closed', () => {
        entry.popups.delete(child);
        this.changed();
      });
    });
    win.on('closed', () => {
      for (const child of entry.popups) if (!child.isDestroyed()) child.destroy();
      if (!content.webContents.isDestroyed()) content.webContents.close();
      this.windows.delete(a.id);
      void flushSessionStorage(ses).catch(() => {});
      this.changed();
    });
    void content.webContents.loadURL(siteEntryUrl(site)).catch((error) => {
      if (this.windows.get(a.id) !== entry || error.code === 'ERR_ABORTED') return;
      a.message = '网页加载失败，请在身份窗口查看网络或网站验证';
      this.repo.save();
      this.changed();
    });
  }
  async withPage<T>(a: Account, run: (page: SiteSession, site: Site) => Promise<T>): Promise<T> {
    const site = siteFor(this.repo.state, a);
    const page = new SiteSession(site, this.session(a));
    try {
      if (site.kind !== 'manual')
        await page.load(
          site.kind === 'new-api-session' || a.checkin?.method === 'refresh' ? '/api/status' : '/',
        );
      return await run(page, site);
    } finally {
      page.close();
    }
  }
  async inspect(page: SiteSession, a: Account): Promise<UserInfo | Outcome> {
    let hint = a.remoteUserId || undefined;
    if (page.site.kind === 'new-api-session') {
      const response = await page.prepareSession();
      const failure = readFailure(response);
      if (failure) return failure;
      const sessionUser = userInfo(response.data);
      if (!sessionUser)
        return {
          status: 'blocked',
          block: 'login',
          message: '浏览器续期会话不可用，请在身份窗口重新登录',
        };
      if (a.remoteUserId && sessionUser.id !== a.remoteUserId)
        return {
          status: 'blocked',
          block: 'identity',
          message: '续期会话属于另一个账号，已停止操作',
        };
      hint = sessionUser.id;
    }
    const response = await page.request('/api/user/self', 'GET', hint);
    const failure = readFailure(response);
    if (failure) return failure;
    const user = userInfo(response.data);
    if (!user)
      return {
        status: 'blocked',
        block: 'unsupported',
        message: '无法识别当前站点账号接口，请在站点页面完成操作',
      };
    if (a.remoteUserId && user.id !== a.remoteUserId)
      return {
        status: 'blocked',
        block: 'identity',
        message: '当前登录账号与已绑定用户 ID 不一致，已停止操作',
      };
    return user;
  }
  async bind(a: Account): Promise<void> {
    const site = siteFor(this.repo.state, a);
    if (site.kind === 'manual')
      throw new Error('此站点当前仅支持独立浏览器环境，账号协议尚未确认。');
    const entry = this.windows.get(a.id);
    if ((site.kind === 'new-api-session' || !entry) && this.isProfileOpen(a.identityId))
      throw new Error('请先关闭该浏览器身份的所有站点窗口，再核验绑定。');
    const latest = this.proofs.get(a.id);
    const proof =
      latest && Date.now() - latest.at < loginProofLifetimeMs && isSiteOrigin(site, latest.origin)
        ? latest
        : undefined;
    let user: UserInfo | Outcome;
    const previousOrigin = a.sessionOrigin;
    if (proof) a.sessionOrigin = proof.origin;
    try {
      if (entry) {
        const candidates = [
          entry.web,
          ...[...entry.popups].filter((w) => !w.isDestroyed()).map((w) => w.webContents),
        ].filter((web) => {
          try {
            return isSiteOrigin(site, new URL(web.getURL()).origin);
          } catch {
            return false;
          }
        });
        const content =
          candidates.find((web) => proof && new URL(web.getURL()).origin === proof.origin) ??
          candidates[0];
        if (!content) throw new Error('请先完成登录，回到目标站点页面。');
        a.sessionOrigin = new URL(content.getURL()).origin;
        const transport = Object.create(SiteSession.prototype) as SiteSession;
        Object.defineProperty(transport, 'web', { value: content });
        transport.site = siteFor(this.repo.state, a);
        const hint = {
          ...a,
          remoteUserId:
            a.remoteUserId || (proof && proof.origin === a.sessionOrigin ? proof.user.id : ''),
        };
        user = await this.inspect(transport, hint);
      } else
        user = await this.withPage(a, (page) =>
          this.inspect(page, { ...a, remoteUserId: a.remoteUserId || proof?.user.id || '' }),
        );
      if ('status' in user) {
        if (a.block !== 'uncertain') a.block = user.block ?? 'login';
        a.message = user.message;
        this.repo.save();
        this.changed();
        throw new Error(user.message);
      }
      const verifiedId = user.id;
      if (
        this.repo.state.accounts.some(
          (other) =>
            other.id !== a.id && other.siteId === a.siteId && other.remoteUserId === verifiedId,
        )
      )
        throw new Error('此站点的同一远端账号已经绑定，不能重复建立签到任务。');
      await flushSessionStorage(this.session(a)).catch(() => {
        throw new Error('已核验登录，但浏览器会话保存失败，请重新核验。');
      });
      const unresolved = a.block === 'uncertain';
      a.remoteUserId = user.id;
      delete a.needsBinding;
      if (!unresolved) a.block = null;
      recordQuota(a, user.quota);
      a.message = unresolved
        ? '账号身份已确认，但此前签到结果仍待核实；自动重试保持暂停'
        : `已核验用户 ID ${user.id}；可关闭身份窗口后签到`;
      if (
        site.kind === 'agentrouter' &&
        proof &&
        proof.origin === siteFor(this.repo.state, a).origin &&
        proof.user.id === user.id &&
        proof.user.checkedIn === true &&
        Date.now() - proof.at < loginProofLifetimeMs
      ) {
        applyOutcome(
          a,
          { status: 'success', message: '本次登录响应确认签到成功', quota: user.quota },
          new Date(proof.at),
          site.timezone,
        );
        this.proofs.delete(a.id);
      }
      this.repo.save();
      this.changed();
    } catch (error) {
      if (!a.remoteUserId || a.needsBinding) a.sessionOrigin = previousOrigin;
      throw error;
    }
  }
  async readBalance(a: Account): Promise<number> {
    if (this.isProfileOpen(a.identityId))
      throw new Error('请先关闭该身份的所有站点窗口，再刷新余额。');
    if (!a.remoteUserId || a.needsBinding) throw new Error('请先登录并核验绑定账号。');
    return this.withPage(a, async (page) => {
      const info = await this.inspect(page, a);
      if ('status' in info) throw new Error(info.message);
      if (typeof info.quota !== 'number' || !Number.isFinite(info.quota))
        throw new Error('本站未返回有效余额，保留上次读数。');
      return info.quota;
    });
  }
  async execute(a: Account, signal?: AbortSignal): Promise<Outcome> {
    const site = siteFor(this.repo.state, a);
    const preference = a.checkin ?? defaultCheckin;
    const unavailable = checkinUnavailable(a, site.kind);
    if (unavailable) return { status: 'blocked', block: 'unsupported', message: unavailable };
    const entry = this.windows.get(a.id);
    const windowIssue = this.windowIssue(a, site);
    if (windowIssue) return { status: 'deferred', message: windowIssue };
    if ((!a.remoteUserId || a.needsBinding) && site.kind !== 'manual')
      return { status: 'blocked', block: 'login', message: '请先登录并核验绑定用户 ID' };
    let submitted = false;
    try {
      return await this.withPage(a, async (page, currentSite) => {
        if (preference.method === 'refresh')
          return this.refreshCheckin(a, page, currentSite, entry?.web, signal);
        if (preference.method === 'relogin') return this.loginCheckin(page, currentSite, a);
        const info = await this.inspect(page, a);
        if ('status' in info) return info;
        if (currentSite.kind === 'anyrouter') {
          submitted = true;
          let response;
          try {
            response = await page.request('/api/user/sign_in', 'POST', a.remoteUserId);
          } catch {
            return {
              status: 'unknown',
              block: 'uncertain',
              message: '签到提交后结果未知，请到站点核实；不会再次提交',
            };
          }
          return { ...anyRouterOutcome(response), quota: info.quota };
        }
        const statusResponse = await page.request('/api/user/checkin', 'GET', a.remoteUserId);
        const issue = readFailure(statusResponse);
        if (issue) return issue;
        const status = standardStatus(statusResponse.data);
        if (!status || !status.enabled)
          return {
            status: 'blocked',
            block: 'unsupported',
            message: '站点未提供兼容的签到状态接口或未启用签到',
          };
        if (status.checked)
          return { status: 'already', message: '服务端确认当前周期已签到', quota: info.quota };
        submitted = true;
        let response;
        try {
          response = await page.request('/api/user/checkin', 'POST', a.remoteUserId);
        } catch {
          return {
            status: 'unknown',
            block: 'uncertain',
            message: '提交后未确认结果，请先核实状态',
          };
        }
        const failure = readFailure(response);
        if (failure) {
          if (response.status >= 500)
            return {
              status: 'unknown',
              block: 'uncertain',
              message: '提交后服务端异常，先核实状态',
            };
          return failure;
        }
        const data = record(response.data);
        if (data?.success === false)
          return { status: 'failed', message: '站点明确拒绝签到，请查看站点规则' };
        const after = await page.request('/api/user/checkin', 'GET', a.remoteUserId);
        if (standardStatus(after.data)?.checked !== true)
          return {
            status: 'unknown',
            block: 'uncertain',
            message: '提交后未读到已签到状态，请先核实',
          };
        return { status: 'success', message: '签到成功，服务端状态已确认', quota: info.quota };
      });
    } catch {
      return submitted
        ? {
            status: 'unknown',
            block: 'uncertain',
            message: '提交后的状态回读失败，请先核实；不会自动重放',
          }
        : {
            status: 'deferred',
            message: '无法读取站点，请打开身份检查登录或网站验证',
            retryAt: new Date(Date.now() + 60000).toISOString(),
          };
    }
  }
  private async refreshCheckin(
    a: Account,
    probe: SiteSession,
    site: Site,
    visible: WebContents | undefined,
    signal?: AbortSignal,
  ): Promise<Outcome> {
    const count = a.checkin!.refreshCount;
    const hasStatus = site.kind === 'new-api' || site.kind === 'new-api-session';
    const firstDay = dayKey(new Date(), site.timezone);
    const scheduledDay = dayKey();
    const sameSite = (address: string) =>
      URL.canParse(address) && new URL(address).origin === site.origin;
    // Only use the verified account window, or the site's configured entry point.
    const startUrl = visible?.getURL() ?? siteEntryUrl(site);
    if (!sameSite(startUrl) || visible?.isLoadingMainFrame())
      return { status: 'deferred', message: '请先在身份窗口回到本站并等待页面加载，再刷新' };
    let browser: SiteSession | undefined;
    let completed = 0;
    let attempted = false;
    let initialVisit = !visible;
    try {
      let currentUrl = startUrl;
      while (true) {
        if (
          signal?.aborted ||
          dayKey(new Date(), site.timezone) !== firstDay ||
          (signal && dayKey() !== scheduledDay)
        )
          return { status: 'deferred', message: `本轮已停止，完成 ${completed}/${count} 次刷新` };
        // The initial pass only inspects the binding and today's server status.
        if (site.kind !== 'manual') {
          const info = await this.inspect(probe, a);
          if ('status' in info) return info;
        }
        if (hasStatus) {
          const reply = await probe.request('/api/user/checkin', 'GET', a.remoteUserId);
          const issue = readFailure(reply);
          if (issue && reply.status !== 404 && reply.status !== 405)
            return attempted && issue.status === 'deferred'
              ? { ...issue, message: `已刷新 ${completed} 次，签到状态暂未确认，请到本站核实` }
              : issue;
          if (
            !issue &&
            reply.status >= 200 &&
            reply.status < 300 &&
            standardStatus(reply.data)?.checked
          )
            return {
              status: attempted ? 'success' : 'already',
              message: completed
                ? `刷新 ${completed} 次后，服务端已确认今日签到`
                : attempted
                  ? '打开站点入口后，服务端已确认今日签到'
                  : '服务端确认当前周期已签到',
            };
        }
        if (completed === count) break;
        if (attempted) await sleep(refreshIntervalSeconds * 1000, undefined, { signal });
        if (
          signal?.aborted ||
          dayKey(new Date(), site.timezone) !== firstDay ||
          (signal && dayKey() !== scheduledDay)
        )
          return { status: 'deferred', message: `本轮已停止，完成 ${completed}/${count} 次刷新` };
        // Check identity immediately before later refreshes as well as after page scripts run.
        if (attempted && site.kind !== 'manual') {
          const info = await this.inspect(probe, a);
          if ('status' in info) return info;
        }
        if (!visible && !browser) {
          browser = new SiteSession(site, this.session(a));
          this.secure(browser.web, site);
        }
        const web = visible ?? browser!.web;
        if (
          !initialVisit &&
          (web.isDestroyed() ||
            web.getURL() !== currentUrl ||
            web.isLoadingMainFrame() ||
            (visible && this.windows.get(a.id)?.popups.size))
        )
          return {
            status: 'deferred',
            message: `窗口已关闭、切页或进入授权，刷新已停止（${completed}/${count}）`,
          };
        attempted = true;
        const http = await loadRefreshPage(web, initialVisit ? currentUrl : undefined);
        currentUrl = web.getURL();
        if (!sameSite(currentUrl) || http === 401)
          return {
            status: 'blocked',
            block: 'login',
            message: '页面已离开本站或登录已过期，请重新登录',
          };
        if (http === 403)
          return {
            status: 'blocked',
            block: 'verification',
            message: '页面访问需要人工验证，请打开身份处理',
          };
        if (http < 200 || http >= 400)
          return {
            status: 'deferred',
            message: `页面返回 HTTP ${http}，刷新已停止`,
            retryAt: new Date(Date.now() + 60000).toISOString(),
          };
        if (initialVisit) initialVisit = false;
        else completed++;
      }
      return {
        status: 'refreshed',
        message: `已刷新 ${completed} 次，站点未确认今日签到，请到原站查看`,
      };
    } catch {
      if (signal?.aborted || visible?.isDestroyed())
        return { status: 'deferred', message: `本轮刷新已停止（${completed}/${count}）` };
      return attempted
        ? {
            status: 'unknown',
            block: 'uncertain',
            message: `已完成 ${completed}/${count} 次刷新，本次页面结果待核实`,
          }
        : { status: 'deferred', message: '无法核验当前站点，刷新尚未开始' };
    } finally {
      browser?.close();
    }
  }
  private checkinProof(a: Account, site: Site): LoginProof | undefined {
    if (site.kind !== 'agentrouter') return;
    const proof = this.proofs.get(a.id);
    const now = Date.now();
    if (
      proof &&
      now >= proof.at &&
      now - proof.at < loginProofLifetimeMs &&
      proof.origin === site.origin &&
      proof.user.id === a.remoteUserId &&
      proof.user.checkedIn === true &&
      dayKey(new Date(proof.at), site.timezone) === dayKey(new Date(now), site.timezone)
    )
      return proof;
  }
  canVerify(a: Account): boolean {
    const site = this.repo.state.sites?.find((site) => site.id === a.siteId);
    return (
      site?.kind === 'new-api' ||
      site?.kind === 'new-api-session' ||
      (site?.kind === 'agentrouter' && Boolean(this.checkinProof(a, siteFor(this.repo.state, a))))
    );
  }
  async verify(a: Account): Promise<Outcome | null> {
    if (this.isProfileOpen(a.identityId))
      return { status: 'deferred', message: '请先关闭该身份的所有站点窗口，再核实签到状态' };
    if (!a.remoteUserId || a.needsBinding)
      return { status: 'blocked', block: 'login', message: '请先核验并绑定账号' };
    const site = siteFor(this.repo.state, a);
    const proof = this.checkinProof(a, site);
    if (site.kind !== 'new-api' && site.kind !== 'new-api-session' && !proof)
      throw new Error(
        site.kind === 'agentrouter'
          ? '尚无本站近期的签到确认，请在身份窗口查看签到结果。'
          : '此站点暂不支持自动核实，请在身份窗口查看签到结果。',
      );
    try {
      return await this.withPage(a, async (page) => {
        const info = await this.inspect(page, a);
        if ('status' in info) return info;
        recordQuota(a, info.quota);
        if (proof) {
          this.proofs.delete(a.id);
          return {
            status: 'already',
            message: '本次登录返回已签到确认',
            cycleKey: dayKey(new Date(proof.at), site.timezone),
            quota: info.quota,
          };
        }
        const response = await page.request('/api/user/checkin', 'GET', a.remoteUserId);
        const issue = readFailure(response);
        if (issue) return issue;
        const status = standardStatus(response.data);
        if (!status || !status.enabled)
          return { status: 'blocked', block: 'unsupported', message: '签到状态接口暂不兼容' };
        return status.checked
          ? { status: 'already', message: '已核实服务端签到完成', quota: info.quota }
          : null;
      });
    } catch {
      return {
        status: 'deferred',
        message: '核实失败，请打开身份检查站点验证',
        retryAt: new Date(Date.now() + 60000).toISOString(),
      };
    }
  }
  async loginCheckin(page: SiteSession, site: Site, a: Account): Promise<Outcome> {
    if (!a.loginMethod || a.loginMethod === 'manual')
      return {
        status: 'blocked',
        block: 'login',
        message: '此站点需要重新登录；请打开身份手动登录，或选择已登录的 Linux DO / GitHub 身份',
      };
    const status = await page.request('/api/status');
    const statusIssue = readFailure(status);
    if (statusIssue) return statusIssue;
    const fields = record(record(status.data)?.data);
    const key = a.loginMethod === 'github' ? 'github' : 'linuxdo';
    const client = fields?.[`${key}_client_id`];
    if (
      typeof client !== 'string' ||
      !/^[A-Za-z0-9_-]+$/.test(client) ||
      fields?.[`${key}_oauth`] !== true
    )
      return { status: 'blocked', block: 'unsupported', message: '站点未启用所选登录方式' };
    let proof: LoginProof | undefined;
    this.observeLogin(page.web, site, (p) => {
      proof = p;
    });
    this.secure(page.web, site);
    let dispatched = false;
    try {
      this.proofs.delete(a.id);
      const logout = await page.request('/api/user/logout');
      const logoutIssue = readFailure(logout);
      if (logoutIssue) return logoutIssue;
      if (logout.status < 200 || logout.status >= 300 || record(logout.data)?.success !== true)
        return {
          status: 'blocked',
          block: 'login',
          message: '站点未确认退出旧会话，请手动重新登录',
        };
      await page.web.executeJavaScript(
        `localStorage.removeItem('user');localStorage.removeItem('__agwt_rt');`,
      );
      const stateResponse = await page.request('/api/oauth/state?mode=login');
      const stateIssue = readFailure(stateResponse);
      if (stateIssue) return stateIssue;
      const envelope = record(stateResponse.data);
      const state = envelope?.data;
      if (
        stateResponse.status < 200 ||
        stateResponse.status >= 300 ||
        envelope?.success !== true ||
        typeof state !== 'string' ||
        !state ||
        state.length > 2048
      )
        return {
          status: 'blocked',
          block: 'login',
          message: '无法建立新的登录流程，请打开身份登录',
        };
      const auth = new URL(
        a.loginMethod === 'github'
          ? 'https://github.com/login/oauth/authorize'
          : 'https://connect.linux.do/oauth2/authorize',
      );
      auth.searchParams.set('client_id', client);
      auth.searchParams.set('state', state);
      if (a.loginMethod === 'github') auth.searchParams.set('scope', 'user:email');
      else auth.searchParams.set('response_type', 'code');
      dispatched = true;
      void page.web.loadURL(auth.href).catch(() => {});
      const until = Date.now() + 22000;
      while (Date.now() < until) {
        if (proof) break;
        await wait(500);
        // Existing provider sessions can redirect automatically. Interactive consent stays visible to the user.
      }
      if (!proof)
        return {
          status: 'unknown',
          block: 'uncertain',
          message: '本次登录未返回可确认的签到结果，请打开身份完成登录后核实',
        };
      if (proof.user.id !== a.remoteUserId)
        return {
          status: 'blocked',
          block: 'identity',
          message: '登录提供方返回了另一个账号，已停止并保留原绑定',
        };
      a.sessionOrigin = proof.origin;
      this.proofs.set(a.id, proof);
      page.site = { ...site, origin: proof.origin };
      if (new URL(page.web.getURL()).origin !== proof.origin)
        return { status: 'unknown', block: 'uncertain', message: '登录回调尚未完成，请核实状态' };
      const self = await this.inspect(page, a);
      if ('status' in self) return self;
      if (proof.user.checkedIn !== true)
        return {
          status: 'unknown',
          block: 'uncertain',
          message: '登录成功，但未返回本次签到成功确认；请到站点核实',
        };
      return { status: 'success', message: '本次重新登录已确认签到成功', quota: self.quota };
    } catch {
      return dispatched
        ? { status: 'unknown', block: 'uncertain', message: '重新登录结果不明，请完成登录后核实' }
        : { status: 'blocked', block: 'login', message: '登录准备未完成，请打开身份重新登录' };
    }
  }
}
