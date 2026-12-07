import { BrowserWindow, WebContentsView, session, type Session } from 'electron';
import type { Account, Adapter, Outcome } from '../core/types.ts';
import type { DemoSite } from './demo-site.ts';
import { flushSessionStorage } from './session-storage.ts';

export class Identities implements Adapter {
  windows = new Map<string, BrowserWindow>();
  constructor(
    public site: DemoSite,
    public changed: () => void,
  ) {}
  session(a: Account): Session {
    return session.fromPartition(`persist:${a.identityId}`);
  }
  async initialize(accounts: Account[]): Promise<void> {
    for (const a of accounts) {
      const ses = this.session(a);
      ses.setPermissionRequestHandler((_web, _permission, callback) => callback(false));
      ses.setPermissionCheckHandler(() => false);
      ses.on('will-download', (event) => event.preventDefault());
      ses.webRequest.onBeforeRequest((details, callback) => {
        try {
          callback({ cancel: new URL(details.url).origin !== this.site.origin });
        } catch {
          callback({ cancel: true });
        }
      });
      if (this.site.db.prepare('SELECT 1 FROM initialized_identity WHERE id=?').get(a.identityId))
        continue;
      if (a.id !== 'frank')
        await ses.cookies.set({
          url: this.site.origin,
          name: 'demo_session',
          value: this.site.token(a.id),
          httpOnly: true,
          sameSite: 'strict',
          expirationDate: Date.now() / 1000 + 30 * 86400,
        });
      await ses.cookies.flushStore();
      this.site.db.prepare('INSERT INTO initialized_identity VALUES(?)').run(a.identityId);
    }
  }
  async request(a: Account, path: string, method = 'GET'): Promise<Response> {
    return this.session(a).fetch(this.site.origin + path, {
      method,
      credentials: 'include',
      headers: { Origin: this.site.origin },
      signal: AbortSignal.timeout(8000),
    });
  }
  async inspect(a: Account): Promise<{ id: string; checked: boolean } | Outcome> {
    let res: Response;
    try {
      res = await this.request(a, '/api/self');
    } catch {
      return {
        status: 'deferred',
        message: '模拟站点暂时不可达，未提交签到',
        retryAt: new Date(Date.now() + 30000).toISOString(),
      };
    }
    if (res.status === 401)
      return { status: 'blocked', block: 'login', message: '登录已过期，请打开身份重新登录' };
    if (!res.ok)
      return {
        status: 'deferred',
        message: '站点状态暂时不可用，未提交签到',
        retryAt: new Date(Date.now() + 30000).toISOString(),
      };
    const data = (await res.json()) as { id: string; checked: boolean };
    if (data.id !== a.remoteUserId)
      return {
        status: 'blocked',
        block: 'identity',
        message: '当前登录身份与账号绑定不符，已停止签到',
      };
    return data;
  }
  async execute(a: Account): Promise<Outcome> {
    const windowIssue = this.windowIssue(a);
    if (windowIssue) return { status: 'deferred', message: windowIssue };
    const info = await this.inspect(a);
    if ('status' in info) return info;
    if (info.checked) return { status: 'already', message: '服务端确认本周期已签到' };
    let res: Response;
    try {
      res = await this.request(a, '/api/checkin', 'POST');
    } catch {
      return {
        status: 'unknown',
        block: 'uncertain',
        message: '提交后未收到完整结果，请先核实状态',
      };
    }
    if (res.status === 429)
      return {
        status: 'deferred',
        message: '站点限流，30 秒后重试',
        retryAt: new Date(Date.now() + 30000).toISOString(),
      };
    if (res.status === 401)
      return { status: 'blocked', block: 'login', message: '登录失效，请重新登录' };
    if (res.status === 422)
      return { status: 'failed', message: '模拟签到失败；修复模拟响应后可选择补签' };
    let payload: { success?: boolean };
    try {
      payload = await res.json();
    } catch {
      return {
        status: 'unknown',
        block: 'uncertain',
        message: '站点返回结果无法确认，请先核实状态',
      };
    }
    if (!res.ok || !payload.success)
      return { status: 'unknown', block: 'uncertain', message: '签到响应未确认成功，请先核实状态' };
    const after = await this.inspect(a);
    if ('status' in after || !after.checked)
      return { status: 'unknown', block: 'uncertain', message: '签到提交后回读未确认，请核实状态' };
    return { status: 'success', message: '签到成功，服务端已确认' };
  }
  windowIssue(a: Account): string | null {
    return this.windows.has(a.identityId) ? '此身份窗口正在使用，关闭窗口后再签到' : null;
  }
  async verify(a: Account): Promise<Outcome | null> {
    if (this.windows.has(a.identityId))
      return { status: 'deferred', message: '请先关闭身份窗口，再核实状态' };
    const info = await this.inspect(a);
    if ('status' in info) return info;
    return info.checked ? { status: 'already', message: '核实完成：服务端确认已签到' } : null;
  }
  async open(a: Account): Promise<void> {
    const existing = this.windows.get(a.identityId);
    if (existing) {
      existing.show();
      existing.focus();
      return;
    }
    const win = new BrowserWindow({
      width: 840,
      height: 680,
      title: `${a.name} — 独立身份`,
      autoHideMenuBar: true,
      backgroundColor: '#eff5f4',
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
    });
    const contents = new WebContentsView({
      webPreferences: {
        session: this.session(a),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });
    win.contentView.addChildView(contents);
    const resize = () => {
      const [width, height] = win.getContentSize();
      contents.setBounds({ x: 0, y: 0, width, height });
    };
    resize();
    win.on('resize', resize);
    contents.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.webContents.on('will-navigate', (event, url) => {
      if (new URL(url).origin !== this.site.origin) event.preventDefault();
    });
    this.windows.set(a.identityId, win);
    this.changed();
    win.show();
    win.on('closed', () => {
      this.windows.delete(a.identityId);
      if (!contents.webContents.isDestroyed()) contents.webContents.close();
      void flushSessionStorage(this.session(a)).catch(() => {});
      this.changed();
    });
    await contents.webContents.loadURL(
      `${this.site.origin}/?account=${encodeURIComponent(a.remoteUserId)}`,
    );
  }
  async expire(a: Account): Promise<void> {
    await this.session(a).cookies.remove(this.site.origin, 'demo_session');
    await this.session(a).cookies.flushStore();
  }
}
