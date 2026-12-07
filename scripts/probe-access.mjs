import { _electron } from 'playwright';
import electron from 'electron';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';

// Anonymous, GET-only browser diagnosis in a disposable partition. Never reads real profiles.
const repo = resolve('.');
const scratch = resolve('../scratch');
await mkdir(scratch, { recursive: true });
const data = await mkdtemp(resolve(scratch, 'access-probe-'));
await writeFile(
  resolve(data, 'probe.cjs'),
  `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(resolve(data, 'browser'))});app.whenReady().then(()=>{globalThis.probe=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:'anonymous-probe'}});globalThis.probe.loadURL('about:blank');});`,
);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await _electron.launch({
    executablePath: electron,
    args: [resolve(data, 'probe.cjs')],
    env,
  });
  const page = await app.firstWindow({ timeout: 10000 });
  const results = [];
  for (const origin of [
    'https://anyrouter.top',
    'https://ps.air-outer.com',
    'https://superapi.buzz',
  ]) {
    let navigation = 'loaded';
    try {
      await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 15000 });
    } catch {
      navigation = 'timed-out-or-unavailable';
      await app.evaluate(() => globalThis.probe.webContents.stop());
    }
    let observed;
    try {
      observed = await page.evaluate(async () => {
        const title = document.title.slice(0, 120);
        let status;
        try {
          const r = await fetch('/api/status', {
            signal: AbortSignal.timeout(7000),
            redirect: 'error',
          });
          const type = r.headers.get('content-type') || '';
          status = { http: r.status, type, structured: type.includes('application/json') };
        } catch {
          status = { error: 'unavailable' };
        }
        return { title, origin: location.origin, status };
      });
    } catch {
      observed = { error: 'page-unavailable' };
    }
    results.push({ origin, navigation, ...observed });
    console.log(JSON.stringify(results.at(-1)));
  }
  const artifacts = resolve(repo, '../artifacts');
  await mkdir(artifacts, { recursive: true });
  await writeFile(
    resolve(artifacts, 'access-probe.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        scope: 'Anonymous GET only; no login, no check-in, no real account storage.',
        results,
      },
      null,
      2,
    ),
  );
} finally {
  if (app) await app.close();
  const rel = relative(scratch, data);
  if (rel && !rel.startsWith('..') && !isAbsolute(rel))
    await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
