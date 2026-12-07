import { BrowserWindow, type Session, type WebContents } from 'electron';
import type { Site } from '../core/types.ts';
import type { HttpReply } from '../core/provider-contracts.ts';

export class SiteSession {
  window: BrowserWindow;
  constructor(
    public site: Site,
    session: Session,
  ) {
    this.window = new BrowserWindow({
      show: false,
      width: 1000,
      height: 760,
      webPreferences: {
        session,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
      },
    });
    this.window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }
  get web(): WebContents {
    return this.window.webContents;
  }
  async evaluate<T>(code: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.web.executeJavaScriptInIsolatedWorld(1001, [{ code }]) as Promise<T>,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('浏览器请求执行超时'));
            if (this.window && !this.window.isDestroyed()) this.window.destroy();
            else if (!this.web.isDestroyed()) this.web.stop();
          }, 15000);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  async prepareSession(): Promise<HttpReply> {
    return this.evaluate<HttpReply>(`(async()=>{
      globalThis.__hubSessionToken=undefined;
      const response=await fetch('/api/user/auth/refresh',{method:'POST',headers:{'Accept':'application/json','Content-Type':'application/json'},credentials:'include',redirect:'error',signal:AbortSignal.timeout(12000)});
      let envelope=null;try{envelope=await response.json();}catch{}
      const bundle=envelope?.data;
      if(response.ok&&envelope?.success===true&&typeof bundle?.access_token==='string'&&bundle.token_type==='Bearer'&&bundle.access_token.length<20000&&bundle.access_expires_at>Date.now()/1000){globalThis.__hubSessionToken=bundle.access_token;}
      return {status:response.status,contentType:response.headers.get('content-type')||'',retryAfter:response.headers.get('retry-after')||undefined,data:{success:Boolean(globalThis.__hubSessionToken),data:bundle?.user?{id:bundle.user.id,username:bundle.user.username}:null}};
    })()`);
  }
  async load(path = '/'): Promise<void> {
    const target = new URL(path, this.site.origin);
    if (target.origin !== this.site.origin) throw new Error('不允许跨站加载');
    let timer: NodeJS.Timeout | undefined;
    let onReady: (() => void) | undefined;
    try {
      await Promise.race([
        this.web.loadURL(target.href),
        new Promise<void>((resolve) => {
          onReady = () => {
            try {
              if (new URL(this.web.getURL()).origin === this.site.origin) resolve();
            } catch {}
          };
          this.web.on('dom-ready', onReady);
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            this.web.stop();
            reject(new Error('页面加载超时，请在身份窗口完成网站验证'));
          }, 18000);
        }),
      ]);
      if (new URL(this.web.getURL()).origin !== this.site.origin)
        throw new Error('站点已跳转到登录提供方，请在身份窗口完成登录');
      // Electron can defer script execution until load ends, even after dom-ready.
      // Requests only need the same-origin document, not optional images or trackers.
      if (this.web.isLoading()) this.web.stop();
    } finally {
      if (timer) clearTimeout(timer);
      if (onReady && !this.web.isDestroyed()) this.web.off('dom-ready', onReady);
    }
  }
  async request(path: string, method = 'GET', userId?: string): Promise<HttpReply> {
    const target = new URL(path, this.site.origin);
    if (
      target.origin !== this.site.origin ||
      new URL(this.web.getURL()).origin !== this.site.origin
    )
      throw new Error('请求不在已绑定站点中');
    return this.evaluate<HttpReply>(`(async (input) => {
      const headers = {'Accept':'application/json','Content-Type':'application/json','X-Requested-With':'XMLHttpRequest'};
      let user; try {user=JSON.parse(localStorage.getItem('user')||'null');}catch{}
      const id = input.userId || user?.id;
      if(id && /^[1-9]\\d*$/.test(String(id))) headers['New-Api-User']=String(id);
      if(typeof globalThis.__hubSessionToken==='string')headers['Authorization']='Bearer '+globalThis.__hubSessionToken;
      const response=await fetch(input.path,{method:input.method,headers,credentials:'include',redirect:'error',signal:AbortSignal.timeout(12000),...(input.method==='POST'?{body:'{}'}:{})});
      const text=await response.text(); if(text.length>2000000)throw Error('站点响应过大');
      let data=null;try{data=JSON.parse(text);}catch{}
      return {status:response.status,contentType:response.headers.get('content-type')||'',retryAfter:response.headers.get('retry-after')||undefined,data};
    })(${JSON.stringify({ path: target.pathname + target.search, method, userId })})`);
  }
  close(): void {
    if (!this.window.isDestroyed()) this.window.destroy();
  }
}

// Load the full document for a page-based check-in. The API transport deliberately
// stops optional resources at DOM ready, which would interrupt a site's own scripts here.
export async function loadRefreshPage(web: WebContents, entry?: string): Promise<number> {
  let status = 0;
  const navigated = (_event: Electron.Event, _url: string, code: number) => {
    status = code;
  };
  let resolveLoad!: () => void;
  let rejectLoad!: (reason: Error) => void;
  const loaded = new Promise<void>((resolve, reject) => {
    resolveLoad = resolve;
    rejectLoad = reject;
  });
  const finish = () => resolveLoad();
  const closed = () => rejectLoad(new Error('站点窗口已关闭'));
  const failed = (
    _e: Electron.Event,
    _code: number,
    _reason: string,
    _url: string,
    main: boolean,
  ) => {
    if (main) rejectLoad(new Error('本站页面加载失败'));
  };
  web.on('did-navigate', navigated);
  web.on('did-finish-load', finish);
  web.on('did-fail-load', failed);
  web.on('destroyed', closed);
  const timeout = setTimeout(() => {
    rejectLoad(new Error('页面加载超时'));
    if (!web.isDestroyed()) web.stop();
  }, 18000);
  try {
    if (entry !== undefined) void web.loadURL(entry).catch(rejectLoad);
    else web.reloadIgnoringCache();
    await loaded;
    return status;
  } finally {
    clearTimeout(timeout);
    web.off('did-navigate', navigated);
    web.off('did-finish-load', finish);
    web.off('did-fail-load', failed);
    web.off('destroyed', closed);
  }
}
