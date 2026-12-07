import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { dayKey } from '../core/health.ts';
import type { Account, Behavior } from '../core/types.ts';

const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
export class DemoSite {
  server: Server;
  origin: string;
  constructor(
    public db: DatabaseSync,
    public accounts: () => Account[],
    port: number,
  ) {
    this.origin = `http://127.0.0.1:${port}`;
    db.exec(
      'CREATE TABLE IF NOT EXISTS demo_session (token TEXT PRIMARY KEY, user_id TEXT NOT NULL); CREATE TABLE IF NOT EXISTS demo_checkin (user_id TEXT, day TEXT, PRIMARY KEY(user_id,day)); CREATE TABLE IF NOT EXISTS demo_behavior (user_id TEXT PRIMARY KEY, behavior TEXT NOT NULL); CREATE TABLE IF NOT EXISTS initialized_identity (id TEXT PRIMARY KEY);',
    );
    for (const a of accounts())
      db.prepare('INSERT OR IGNORE INTO demo_behavior VALUES(?,?)').run(
        a.id,
        ['carol', 'dora'].includes(a.id) ? 'fail' : 'success',
      );
    this.server = createServer((req, res) => {
      void this.handle(req, res).catch(() => this.json(res, 500, { error: '模拟站点内部错误' }));
    });
  }
  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(Number(new URL(this.origin).port), '127.0.0.1', () => {
        this.server.off('error', reject);
        resolve();
      });
    });
  }
  close(): void {
    this.server.close();
    this.server.closeAllConnections();
  }
  token(id: string): string {
    const token = randomBytes(24).toString('hex');
    this.db.prepare('INSERT INTO demo_session VALUES(?,?)').run(token, id);
    return token;
  }
  behavior(id: string): Behavior {
    return (
      this.db.prepare('SELECT behavior FROM demo_behavior WHERE user_id=?').get(id) as {
        behavior: Behavior;
      }
    ).behavior;
  }
  setBehavior(id: string, behavior: Behavior): void {
    this.db.prepare('UPDATE demo_behavior SET behavior=? WHERE user_id=?').run(behavior, id);
  }
  checked(id: string): boolean {
    return Boolean(
      this.db.prepare('SELECT 1 FROM demo_checkin WHERE user_id=? AND day=?').get(id, dayKey()),
    );
  }
  user(req: IncomingMessage): string | null {
    const token = req.headers.cookie
      ?.split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith('demo_session='))
      ?.slice(13);
    return token
      ? ((
          this.db.prepare('SELECT user_id FROM demo_session WHERE token=?').get(token) as
            { user_id: string } | undefined
        )?.user_id ?? null)
      : null;
  }
  json(res: ServerResponse, code: number, data: unknown): void {
    if (res.headersSent) return;
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(data));
  }
  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.origin);
    if (req.headers.host !== new URL(this.origin).host) {
      this.json(res, 403, { error: 'Host 不匹配' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    );
    if (req.method === 'POST' && req.headers.origin !== this.origin) {
      this.json(res, 403, { error: 'Origin 不匹配' });
      return;
    }
    const user = this.user(req);
    if (url.pathname === '/api/self') {
      if (!user) {
        this.json(res, 401, { error: '登录已过期' });
        return;
      }
      this.json(res, 200, {
        id: this.behavior(user) === 'wrong_identity' ? 'unexpected-user' : user,
        checked: this.checked(user),
      });
      return;
    }
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const id = url.searchParams.get('account');
      if (!this.accounts().some((a) => a.id === id)) {
        this.json(res, 400, { error: '模拟账号不存在' });
        return;
      }
      res.setHeader(
        'Set-Cookie',
        `demo_session=${this.token(id!)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`,
      );
      this.json(res, 200, { id });
      return;
    }
    if (url.pathname === '/api/checkin' && req.method === 'POST') {
      if (!user) {
        this.json(res, 401, { error: '请先登录' });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 450));
      if (this.checked(user)) {
        this.json(res, 200, { success: true, already: true });
        return;
      }
      const behavior = this.behavior(user);
      if (behavior === 'fail') {
        this.json(res, 422, { error: '模拟账号签到失败，可在异常详情中修复后重试' });
        return;
      }
      if (behavior === 'rate_limit') {
        res.setHeader('Retry-After', '30');
        this.json(res, 429, { error: '模拟站点限流，30 秒后重试' });
        return;
      }
      this.db.prepare('INSERT OR IGNORE INTO demo_checkin VALUES(?,?)').run(user, dayKey());
      if (behavior === 'uncertain') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('unconfirmed');
        return;
      }
      this.json(res, 200, { success: true, reward: 1 });
      return;
    }
    if (url.pathname === '/demo.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(`const button=document.querySelector('#login');
        async function remember(id){localStorage.setItem('demo-user',id);await new Promise((resolve,reject)=>{const request=indexedDB.open('identity-proof',1);request.onupgradeneeded=()=>request.result.createObjectStore('state');request.onerror=reject;request.onsuccess=()=>{const db=request.result;const tx=db.transaction('state','readwrite');tx.objectStore('state').put(id,'user');tx.oncomplete=()=>{db.close();resolve();};tx.onerror=reject;};});}
        async function refresh(){const r=await fetch('/api/self');if(r.ok){const user=await r.json();await remember(user.id);document.querySelector('#status').textContent='已登录：'+user.id+(user.checked?' · 今日已签到':' · 今日待签到');}}
        button.addEventListener('click',async()=>{button.disabled=true;try{const r=await fetch('/api/login?account='+encodeURIComponent(button.dataset.account),{method:'POST'});if(!r.ok)throw Error('登录失败');await refresh();document.querySelector('#hint').textContent='已保留此身份登录状态。关闭此窗口，回到工作台点击“核实状态”。';}catch(e){document.querySelector('#hint').textContent=e.message;}finally{button.disabled=false;}});refresh();`);
      return;
    }
    if (url.pathname === '/') {
      const requested = url.searchParams.get('account');
      const a = this.accounts().find((a) => a.id === requested);
      if (!a) {
        this.json(res, 404, { error: '请从工作台打开身份' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(
        `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>模拟站点 · ${escape(a.name)}</title><style>body{font:16px/1.7 'Segoe UI','Microsoft YaHei',sans-serif;color:#183a3b;background:#eff5f4;margin:0;padding:64px 32px}main{max-width:620px;margin:auto}h1{font-size:30px}p{color:#466263}button{font:inherit;background:#135f5b;color:white;border:0;border-radius:8px;padding:12px 22px;cursor:pointer}button:focus-visible{outline:3px solid #c37d20;outline-offset:4px}.notice{padding:16px;background:#fff;border-radius:12px}#status{font-weight:600}</style><main><p>Identity Hub 本地验证站点</p><h1>${escape(a.name)}</h1><p class="notice">这是模拟登录页面，不连接真实服务，不需要密码。这个窗口只使用当前身份的浏览器数据。</p><p id="status">当前尚未登录</p><button id="login" data-account="${escape(a.id)}">登录此模拟账号</button><p id="hint">登录后关闭窗口，回到工作台核实状态。Cookie、网页存储和数据库将独立保留。</p></main><script src="/demo.js"></script></html>`,
      );
      return;
    }
    this.json(res, 404, { error: '未找到' });
  }
}
