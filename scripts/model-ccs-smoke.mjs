import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, mkdtemp, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import { resolve, join, relative, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { ModelTester, findModelClis } from '../src/electron/model-testing.ts';

// This uses the existing release binary, with its supported test home and a disposable WebView profile.
const binary = process.argv[2];
assert.ok(
  binary && isAbsolute(binary),
  'Pass the absolute path of the existing YunSwitch release exe',
);
assert.equal(process.platform, 'win32');
const scratch = resolve('../scratch');
await mkdir(scratch, { recursive: true });
const root = await mkdtemp(join(scratch, 'model-ccs-'));
await Promise.all(
  ['appdata', 'local', 'webview'].map((dir) => mkdir(join(root, dir), { recursive: true })),
);
await mkdir(join(root, '.cc-switch'), { recursive: true });
await writeFile(
  join(root, '.cc-switch/settings.json'),
  JSON.stringify({
    firstRunNoticeConfirmed: true,
    minimizeToTrayOnClose: false,
    showInTray: false,
    sessionAutoSyncEnabled: false,
    enableLocalProxy: true,
    proxyConfirmed: true,
    language: 'en',
  }),
);
const checks = [];
const calls = [];
const key = 'fake-ccs-upstream-key';
const model = 'synthetic-ccs-model';
const prompt = '请只回复 "SYNTHETIC_CCS_OK"。\n不要调用工具。';
const answer = 'SYNTHETIC_CCS_OK';
let upstreamProtocol = 'responses';
let complete = true;
const upstream = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  calls.push({
    path,
    model: body.model,
    prompt: (body.messages ?? body.input ?? []).some(
      (message) =>
        message.role === 'user' &&
        (typeof message.content === 'string'
          ? message.content.includes(prompt)
          : message.content?.some(
              (part) => typeof part.text === 'string' && part.text.includes(prompt),
            )),
    ),
    auth: req.headers.authorization === `Bearer ${key}` || req.headers['x-api-key'] === key,
  });
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (e) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  if (upstreamProtocol === 'responses') {
    const item = {
      id: 'msg_ccs',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: answer, annotations: [] }],
    };
    send({
      type: 'response.created',
      response: { id: 'resp_ccs', object: 'response', status: 'in_progress', model, output: [] },
    });
    send({
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item, status: 'in_progress', content: [] },
    });
    send({
      type: 'response.content_part.added',
      output_index: 0,
      item_id: item.id,
      content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] },
    });
    send({
      type: 'response.output_text.delta',
      output_index: 0,
      item_id: item.id,
      content_index: 0,
      delta: answer,
    });
    send({
      type: 'response.output_text.done',
      output_index: 0,
      item_id: item.id,
      content_index: 0,
      text: answer,
    });
    send({
      type: 'response.content_part.done',
      output_index: 0,
      item_id: item.id,
      content_index: 0,
      part: item.content[0],
    });
    send({ type: 'response.output_item.done', output_index: 0, item });
    if (complete)
      send({
        type: 'response.completed',
        response: {
          id: 'resp_ccs',
          object: 'response',
          status: 'completed',
          model,
          output: [item],
          usage: { input_tokens: 10, output_tokens: 6, total_tokens: 16 },
        },
      });
  } else {
    res.write(
      `data: ${JSON.stringify({ id: 'chatcmpl_ccs', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: null }] })}\n\n`,
    );
    if (complete) {
      res.write(
        `data: ${JSON.stringify({ id: 'chatcmpl_ccs', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 } })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
    }
  }
  res.end();
});
await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${upstream.address().port}`;
const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};
const proxyPort = await freePort();
const env = {};
for (const name of [
  'SystemRoot',
  'WINDIR',
  'SystemDrive',
  'COMSPEC',
  'PATH',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'PROGRAMDATA',
])
  if (process.env[name]) env[name] = process.env[name];
Object.assign(env, {
  CC_SWITCH_TEST_HOME: root,
  HOME: root,
  USERPROFILE: root,
  APPDATA: join(root, 'appdata'),
  LOCALAPPDATA: join(root, 'local'),
  TEMP: root,
  TMP: root,
  WEBVIEW2_USER_DATA_FOLDER: join(root, 'webview'),
});
let processHandle;
const launchLog = [];
const launch = () => {
  processHandle = spawn(binary, [], {
    cwd: root,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  processHandle.stdout.on('data', (chunk) => {
    if (launchLog.length < 50) launchLog.push(String(chunk));
  });
  processHandle.stderr.on('data', (chunk) => {
    if (launchLog.length < 50) launchLog.push(String(chunk));
  });
};
const stop = async () => {
  if (processHandle && processHandle.exitCode === null) {
    const exited = once(processHandle, 'exit');
    processHandle.kill();
    await exited;
  }
};
const waitUntil = async (action, message) => {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    try {
      if (await action()) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw Error(message);
};
try {
  // Bootstrap a new schema using the real binary, then seed only its disposable database.
  // This avoids enabling remote debugging or interacting with the personal installed application.
  launch();
  const dbPath = join(root, '.cc-switch/cc-switch.db');
  await waitUntil(async () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return db.prepare('SELECT count(*) n FROM proxy_config').get().n === 4;
    } finally {
      db.close();
    }
  }, 'YunSwitch must initialize its isolated database');
  await stop();
  const claudeSettings = {
    env: { ANTHROPIC_BASE_URL: origin + '/v1', ANTHROPIC_AUTH_TOKEN: key, ANTHROPIC_MODEL: model },
  };
  const codexConfig = `model_provider = "fixture"\nmodel = "${model}"\n[model_providers.fixture]\nname = "Fixture"\nbase_url = "${origin}/v1"\nwire_api = "responses"\n`;
  const codexSettings = { auth: { OPENAI_API_KEY: key }, config: codexConfig };
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('BEGIN');
    db.prepare('UPDATE providers SET is_current=0').run();
    for (const [app, id, settings, apiFormat] of [
      ['claude', 'hub-test-claude', claudeSettings, 'openai_responses'],
      ['codex', 'hub-test-codex', codexSettings, 'openai_chat'],
    ])
      db.prepare(
        'INSERT INTO providers(id,app_type,name,settings_config,category,meta,is_current) VALUES(?,?,?,?,?,?,1)',
      ).run(
        id,
        app,
        'Identity Hub synthetic test',
        JSON.stringify(settings),
        'custom',
        JSON.stringify({ apiFormat }),
      );
    db.prepare(
      "UPDATE proxy_config SET listen_address=?,listen_port=?,proxy_enabled=1,enable_logging=0,max_retries=0,same_provider_retries=0,auto_failover_enabled=0,rate_limit_retry_enabled=0,enabled=CASE WHEN app_type IN ('claude','codex') THEN 1 ELSE 0 END",
    ).run('127.0.0.1', proxyPort);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  const settingsPath = join(root, '.cc-switch/settings.json');
  const settings = JSON.parse(await readFile(settingsPath, 'utf8'));
  await writeFile(
    settingsPath,
    JSON.stringify({
      ...settings,
      minimizeToTrayOnClose: false,
      sessionAutoSyncEnabled: false,
      currentProviderClaude: 'hub-test-claude',
      currentProviderCodex: 'hub-test-codex',
    }),
  );
  await Promise.all(
    ['.claude', '.codex'].map((dir) => mkdir(join(root, dir), { recursive: true })),
  );
  await writeFile(join(root, '.claude/settings.json'), JSON.stringify(claudeSettings));
  await writeFile(join(root, '.codex/config.toml'), codexConfig);
  await writeFile(join(root, '.codex/auth.json'), JSON.stringify(codexSettings.auth));
  checks.push(
    'real binary initializes only the disposable test database and synthetic client configuration',
  );
  launch();
  await waitUntil(async () => {
    const r = await fetch(`http://127.0.0.1:${proxyPort}/health`, {
      signal: AbortSignal.timeout(500),
    });
    await r.body?.cancel();
    return true;
  }, 'YunSwitch proxy must restore from its isolated test configuration');
  const clis = await findModelClis();
  for (const [runner, protocol, wire] of [
    ['api', 'anthropic-messages', 'responses'],
    ['claude-cli', 'anthropic-messages', 'responses'],
    ['api', 'openai-responses', 'chat'],
    ['codex-cli', 'openai-responses', 'chat'],
  ]) {
    upstreamProtocol = wire;
    complete = true;
    const before = calls.length;
    const result = await new ModelTester().run(
      {
        runner,
        protocol,
        route: 'ccs',
        baseUrl: `http://127.0.0.1:${proxyPort}/v1`,
        apiKey: 'fake-client-key',
        model,
        prompt,
        executablePath: clis.find((c) => c.runner === runner)?.path,
      },
      scratch,
      fetch,
      () => {},
    );
    console.log(
      JSON.stringify({
        runner,
        protocol,
        wire,
        status: result.status,
        detail: result.detail,
        observed: calls.slice(before),
      }),
    );
    assert.equal(result.status, 'completed');
    assert.equal(result.text, answer);
    assert.equal(calls.length - before, 1);
    assert.equal(calls.at(-1).path, wire === 'chat' ? '/v1/chat/completions' : '/v1/responses');
    assert.ok(calls.at(-1).prompt && calls.at(-1).auth);
    assert.equal(calls.at(-1).model, model);
    checks.push(
      `${runner} ${protocol} through real YunSwitch to ${wire} completes with matching model and prompt`,
    );
  }
  complete = false;
  for (const [runner, protocol, wire] of [
    ['api', 'anthropic-messages', 'responses'],
    ['claude-cli', 'anthropic-messages', 'responses'],
    ['api', 'openai-responses', 'chat'],
    ['codex-cli', 'openai-responses', 'chat'],
  ]) {
    upstreamProtocol = wire;
    const before = calls.length;
    const result = await new ModelTester().run(
      {
        runner,
        protocol,
        route: 'ccs',
        baseUrl: `http://127.0.0.1:${proxyPort}/v1`,
        apiKey: 'fake-client-key',
        model,
        prompt,
        executablePath: clis.find((c) => c.runner === runner)?.path,
      },
      scratch,
      fetch,
      () => {},
    );
    assert.notEqual(result.status, 'completed');
    assert.notEqual(result.protocolStatus, 'completed');
    assert.equal(calls.length - before, 1);
    checks.push(`${runner} ${protocol} rejects a truncated ${wire} upstream without replay`);
    console.log(
      JSON.stringify({
        runner,
        scenario: 'truncated-conversion',
        wire,
        status: result.status,
        protocolStatus: result.protocolStatus,
        requests: calls.length - before,
      }),
    );
  }
  const out = resolve('../artifacts/model-testing');
  await mkdir(out, { recursive: true });
  await writeFile(
    join(out, 'ccs-verification.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        binary,
        sha256: createHash('sha256')
          .update(await readFile(binary))
          .digest('hex'),
        checks,
        fixtureSetup:
          'The release binary initializes a new database under CC_SWITCH_TEST_HOME. With that process stopped, only that disposable database and client files are seeded. The binary then restores its proxy from this synthetic state.',
        cleanup:
          'The fixture process is terminated after testing; all disposable data is removed. This is not an installation or normal-exit acceptance test.',
        scope: 'Real isolated YunSwitch binary; synthetic loopback upstreams only',
      },
      null,
      2,
    ),
  );
  console.log(`PASS ${checks.length} isolated YunSwitch integration checks`);
} catch (error) {
  const paths = await readdir(root, { recursive: true }).catch(() => []);
  const logPaths = paths.filter((p) => /\.log$/.test(p));
  const logs = [];
  for (const path of logPaths.slice(0, 3))
    logs.push({ path, tail: (await readFile(join(root, path), 'utf8')).slice(-7000) });
  const out = resolve('../artifacts/model-testing');
  await mkdir(out, { recursive: true });
  await writeFile(
    join(out, 'ccs-attempt.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        error: String(error),
        paths: paths.slice(0, 70),
        launchLog,
        logs,
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await stop();
  upstream.closeAllConnections();
  await new Promise((r) => upstream.close(r));
  const child = relative(scratch, root);
  if (child && !child.startsWith('..') && !isAbsolute(child))
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
}
