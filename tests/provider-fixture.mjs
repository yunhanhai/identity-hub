import { createServer } from 'node:http';

export async function startProviderFixture(port = 48765, hostname = '127.0.0.1') {
  const checked = new Set();
  const attempts = new Map();
  const fixture = {
    origin: '',
    mode: 'normal',
    checked,
    attempts,
    server: null,
    oauthTarget: '',
    loginChecked: true,
    requests: [],
    quotas: new Map(),
    balanceReadGate: null,
  };
  const send = (res, status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, fixture.origin);
    fixture.requests.push({
      method: req.method,
      path: url.pathname,
      at: Date.now(),
      user: req.headers.cookie?.match(/(?:^|;\s*)fixture_user=(\d+)/)?.[1],
    });
    if (url.pathname === '/slow-image') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.flushHeaders();
      return;
    }
    const id = req.headers.cookie?.match(/(?:^|;\s*)fixture_user=(\d+)/)?.[1];
    if (url.pathname === '/fixture-reload-confirm' && id) {
      checked.add(id);
      return send(res, 200, { success: true });
    }
    if (url.pathname === '/api/status')
      return send(res, 200, {
        success: true,
        data: {
          system_name: 'Agent Router',
          github_oauth: true,
          github_client_id: 'fixture',
          linuxdo_oauth: true,
          linuxdo_client_id: 'fixture',
        },
      });
    if (url.pathname === '/api/user/login' && req.method === 'POST') {
      const requested = url.searchParams.get('id');
      if (!['101', '202'].includes(requested)) return send(res, 400, { success: false });
      res.setHeader(
        'Set-Cookie',
        `fixture_user=${requested}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
      );
      return send(res, 200, {
        success: true,
        data: {
          id: Number(requested),
          username: `user-${requested}`,
          quota: 500000,
          checked_in: fixture.loginChecked,
        },
      });
    }
    if (url.pathname === '/api/user/logout') {
      if (fixture.mode === 'logout-error') return send(res, 503, { success: true });
      if (fixture.mode === 'logout-refused') return send(res, 200, { success: false });
      res.setHeader('Set-Cookie', 'fixture_user=; Path=/; Max-Age=0');
      return send(res, 200, { success: true });
    }
    if (url.pathname === '/api/oauth/state')
      return send(res, 200, { success: true, data: 'fixture-state' });
    if (url.pathname === '/api/oauth/github') {
      const requested = url.searchParams.get('id') || '101';
      res.setHeader(
        'Set-Cookie',
        `fixture_user=${requested}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`,
      );
      return send(res, 200, {
        success: true,
        data: {
          id: Number(requested),
          username: `user-${requested}`,
          quota: 500001,
          checked_in: fixture.loginChecked,
        },
      });
    }
    if (url.pathname === '/api/user/self') {
      if (!id) return send(res, 401, { success: false, message: 'login required' });
      if (req.headers['new-api-user'] !== id)
        return send(res, 400, { success: false, message: 'missing user header' });
      if (fixture.mode === 'session' && req.headers.authorization !== `Bearer ephemeral-${id}`)
        return send(res, 401, { success: false });
      if (fixture.balanceReadGate) await fixture.balanceReadGate;
      return send(res, 200, {
        success: true,
        data: {
          id: fixture.mode === 'wrong' ? 999 : Number(id),
          username: `user-${id}`,
          quota: fixture.quotas.has(id) ? fixture.quotas.get(id) : 500000,
        },
      });
    }
    if (url.pathname === '/api/user/auth/refresh' && req.method === 'POST') {
      if (!id) return send(res, 401, { success: false });
      return send(res, 200, {
        success: true,
        data: {
          access_token: `ephemeral-${id}`,
          token_type: 'Bearer',
          access_expires_at: Math.floor(Date.now() / 1000) + 120,
          session: { sid: 'fixture-session', current: true },
          user: { id: Number(id), username: `user-${id}`, role: 1 },
        },
      });
    }
    if (url.pathname === '/api/user/checkin' && req.method === 'GET') {
      if (!id) return send(res, 401, { success: false });
      if (fixture.mode === 'html') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end('<html>verification required</html>');
      }
      return send(res, 200, {
        success: true,
        data: { enabled: true, stats: { checked_in_today: checked.has(id), records: [] } },
      });
    }
    if (
      ['/api/user/checkin', '/api/user/sign_in'].includes(url.pathname) &&
      req.method === 'POST'
    ) {
      if (!id) return send(res, 401, { success: false });
      attempts.set(id, (attempts.get(id) || 0) + 1);
      if (fixture.mode === 'rate') {
        res.setHeader('Retry-After', '1');
        return send(res, 429, { success: false });
      }
      if (fixture.mode === 'reject')
        return send(res, 200, { success: false, message: 'rule rejected' });
      if (fixture.mode !== 'unknown-unchecked') checked.add(id);
      if (fixture.mode === 'unknown' || fixture.mode === 'unknown-unchecked') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end('incomplete');
      }
      return send(res, 200, {
        success: true,
        data: { quota_awarded: 1, checkin_date: '2026-12-01' },
      });
    }
    if (url.pathname === '/reload-event.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      return res.end(
        "if(performance.getEntriesByType('navigation')[0]?.type==='reload'){const xhr=new XMLHttpRequest();xhr.open('GET','/fixture-reload-confirm',false);xhr.send();}",
      );
    }
    if (url.pathname === '/fixture.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      return res.end(
        `async function login(id){const r=await fetch('/api/user/login?id='+id,{method:'POST'});const data=await r.json();localStorage.setItem('user',JSON.stringify(data.data));document.querySelector('#status').textContent='logged '+id;}document.querySelector('#a').onclick=()=>login('101');document.querySelector('#b').onclick=()=>login('202');if(location.pathname==='/oauth/github'){fetch('/api/oauth/github?id='+new URLSearchParams(location.search).get('id')).then(r=>r.json()).then(data=>{localStorage.setItem('user',JSON.stringify(data.data));location.href='/';});}`,
      );
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'",
    });
    res.end(
      '<!doctype html><meta charset="utf-8"><title>协议测试站点</title><h1>协议测试站点</h1><button id="a">登录测试用户101</button><button id="b">登录测试用户202</button><p id="status"></p><script src="/fixture.js"></script>' +
        (fixture.oauthTarget
          ? `<a id="authorize" target="_blank" rel="opener" href="${fixture.oauthTarget}?returnTo=${encodeURIComponent(fixture.origin + '/oauth/github')}">授权登录</a>`
          : '') +
        (fixture.mode === 'refresh-confirm' && url.pathname === '/console'
          ? '<script src="/reload-event.js"></script>'
          : '') +
        (fixture.mode === 'slow-resource' ? '<img src="/slow-image" alt="加载中">' : ''),
    );
  });
  fixture.server = server;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  fixture.origin = `http://${hostname}:${server.address().port}`;
  fixture.close = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  };
  return fixture;
}

export async function startLoginFixture(partners) {
  let prompts = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://[::1]');
    const callback = url.searchParams.get('returnTo');
    if (!partners.includes(callback)) {
      res.writeHead(400);
      return res.end();
    }
    const savedUser = req.headers.cookie?.match(/(?:^|;\s*)provider_user=(101|202)(?:;|$)/)?.[1];
    const login = url.pathname === '/login' ? url.searchParams.get('id') : null;
    if (login && !['101', '202'].includes(login)) {
      res.writeHead(400);
      return res.end();
    }
    if (savedUser || login) {
      if (login)
        res.setHeader(
          'Set-Cookie',
          `provider_user=${login}; HttpOnly; Path=/; SameSite=Lax; Max-Age=2592000`,
        );
      const destination = new URL(callback);
      destination.searchParams.set('id', login ?? savedUser);
      res.writeHead(302, { Location: destination.href });
      return res.end();
    }
    prompts++;
    const link = (id) =>
      `<a id="u${id}" href="/login?id=${id}&amp;returnTo=${encodeURIComponent(callback)}">用户 ${id}</a>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><title>本地授权页</title><h1>选择测试用户</h1>${link('101')} ${link('202')}`,
    );
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '::1', resolve);
  });
  return {
    url: `http://[::1]:${server.address().port}/authorize`,
    get prompts() {
      return prompts;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
