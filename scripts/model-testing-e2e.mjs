import assert from 'node:assert/strict';
import { _electron } from 'playwright';
import electron from 'electron';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';

const repo = resolve('.');
const scratch = resolve('../scratch');
const artifacts = resolve('../artifacts/model-testing');
await mkdir(scratch, { recursive: true });
await mkdir(artifacts, { recursive: true });
const data = await mkdtemp(resolve(scratch, 'model-ui-'));
const requests = [];
let mode = 'complete';
const answer = '本机模拟模型返回：IDENTITY_HUB_OK。';
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  requests.push(body);
  if (mode === 'error') {
    response.writeHead(401).end('synthetic private failure');
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (event) =>
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  if (new URL(request.url, 'http://127.0.0.1').pathname === '/v1/messages') {
    send({
      type: 'message_start',
      message: {
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    });
    send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } });
    if (mode === 'wait') return;
    send({ type: 'content_block_stop', index: 0 });
    if (mode === 'complete') {
      send({
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 8 },
      });
      send({ type: 'message_stop' });
    }
    response.end();
    return;
  }
  send({
    type: 'response.created',
    response: {
      id: 'resp_fixture',
      object: 'response',
      status: 'in_progress',
      output: [],
      model: 'synthetic-upstream',
    },
  });
  send({
    type: 'response.output_item.added',
    output_index: 0,
    item: {
      id: 'msg_fixture',
      type: 'message',
      role: 'assistant',
      status: 'in_progress',
      content: [],
    },
  });
  send({
    type: 'response.output_text.delta',
    item_id: 'msg_fixture',
    output_index: 0,
    content_index: 0,
    delta: answer,
  });
  if (mode === 'wait') return;
  send({
    type: 'response.output_item.done',
    output_index: 0,
    item: {
      id: 'msg_fixture',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: answer, annotations: [] }],
    },
  });
  if (mode === 'complete')
    send({
      type: 'response.completed',
      response: {
        id: 'resp_fixture',
        object: 'response',
        model: 'synthetic-upstream',
        status: 'completed',
        end_turn: true,
        output: [
          {
            id: 'msg_fixture',
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: answer, annotations: [] }],
          },
        ],
        usage: { input_tokens: 10, output_tokens: 8, total_tokens: 18 },
      },
    });
  response.end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const env = {
  ...process.env,
  IDENTITY_HUB_E2E: '1',
  IDENTITY_HUB_DATA_DIR: data,
  IDENTITY_HUB_DEMO_PORT: '48767',
};
delete env.ELECTRON_RUN_AS_NODE;
let app;
const checks = [];
try {
  app = await _electron.launch({ executablePath: electron, args: [repo], cwd: repo, env });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.getByRole('button', { name: '模型测试', exact: true }).click();
  await page.getByRole('heading', { name: '模型测试', exact: true }).waitFor();
  await page
    .getByRole('combobox', { name: '请求协议', exact: true })
    .selectOption('openai-responses');
  await page.getByRole('textbox', { name: 'API 地址', exact: true }).fill(origin + '/v1');
  await page.getByRole('textbox', { name: '模型 ID', exact: true }).fill('synthetic-model');
  const fillKey = () =>
    page.getByRole('textbox', { name: 'API Key', exact: true }).fill('fake-ui-test-key');
  const start = () => page.getByRole('button', { name: '开始测试', exact: true }).click();
  await page.getByRole('combobox', { name: '测试提示词', exact: true }).selectOption('json');
  const selectedPrompt = await page
    .getByRole('textbox', { name: '将发送的提示词', exact: true })
    .inputValue();
  assert.match(selectedPrompt, /合法 JSON/);
  await fillKey();
  await start();
  await page
    .getByRole('status')
    .filter({ hasText: /^已完成$/ })
    .waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'synthetic-model');
  assert.equal(requests[0].input, selectedPrompt);
  assert.equal(await page.getByRole('textbox', { name: 'API Key', exact: true }).inputValue(), '');
  assert.equal(await page.getByLabel('模型返回正文', { exact: true }).innerText(), answer);
  await page.getByText('原生协议完成', { exact: true }).waitFor();
  checks.push('selected prompt, model, result, timing and usage are visible; key clears after use');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: resolve(artifacts, 'desktop.png') });
  await page.locator('.model-test-output').scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(artifacts, 'result.png') });
  await page.getByRole('combobox', { name: '测试方式', exact: true }).selectOption('claude-cli');
  assert.equal(
    await page.getByRole('combobox', { name: '请求协议', exact: true }).inputValue(),
    'anthropic-messages',
  );
  assert.ok(await page.getByRole('combobox', { name: '请求协议', exact: true }).isDisabled());
  await page.getByRole('combobox', { name: '测试方式', exact: true }).selectOption('codex-cli');
  assert.equal(
    await page.getByRole('combobox', { name: '请求协议', exact: true }).inputValue(),
    'openai-responses',
  );
  for (const runner of ['codex-cli', 'claude-cli']) {
    await page.getByRole('combobox', { name: '测试方式', exact: true }).selectOption(runner);
    const before = requests.length;
    await fillKey();
    await start();
    await page
      .getByRole('status')
      .filter({ hasText: /^(已完成|失败|完成未确认)$/ })
      .waitFor();
    console.log(`PASS ${runner} confirms both protocol and client completion through Electron IPC`);
    assert.equal(await page.getByRole('status').innerText(), '已完成');
    assert.equal(requests.length - before, 1);
    await page.getByText('CLI 本轮完成', { exact: true }).waitFor();
    if (runner === 'claude-cli') {
      await page.locator('.model-test-output').scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(artifacts, 'cli-result.png') });
    }
    assert.equal(await page.getByLabel('模型返回正文', { exact: true }).innerText(), answer);
    mode = 'incomplete';
    await fillKey();
    await start();
    await page
      .getByRole('status')
      .filter({ hasText: /^(失败|完成未确认)$/ })
      .waitFor();
    assert.ok((await page.getByText('未确认', { exact: true }).count()) > 0);
    mode = 'complete';
  }
  checks.push(
    'both installed real CLIs complete through Electron IPC, and truncated replies cannot become successful',
  );
  await page.getByRole('combobox', { name: '连接路径', exact: true }).selectOption('ccs');
  await fillKey();
  await page.getByRole('combobox', { name: '连接路径', exact: true }).selectOption('direct');
  assert.equal(await page.getByRole('textbox', { name: 'API Key', exact: true }).inputValue(), '');
  await page.getByRole('combobox', { name: '连接路径', exact: true }).selectOption('ccs');
  await page.getByText(/先在 CCS/).waitFor();
  checks.push('CLI presets force their native protocol and CCS path guidance is shown');
  await page.getByRole('combobox', { name: '测试方式', exact: true }).selectOption('api');
  await page
    .getByRole('combobox', { name: '请求协议', exact: true })
    .selectOption('openai-responses');
  await page
    .getByRole('textbox', { name: '将发送的提示词', exact: true })
    .fill('自定义提示词：你好');
  assert.equal(
    await page.getByRole('combobox', { name: '测试提示词', exact: true }).inputValue(),
    'custom',
  );
  mode = 'wait';
  await fillKey();
  await start();
  await page.getByRole('status').filter({ hasText: '已收到文本，等待完成状态' }).waitFor();
  await page.getByRole('button', { name: '账号工作台', exact: true }).click();
  await page.getByRole('button', { name: '模型测试', exact: true }).click();
  assert.ok(await page.getByRole('button', { name: '取消等待', exact: true }).isVisible());
  await page.getByRole('button', { name: '取消等待', exact: true }).click();
  await page
    .getByRole('status')
    .filter({ hasText: /^已取消$/ })
    .waitFor();
  assert.equal(await page.getByLabel('模型返回正文', { exact: true }).innerText(), answer);
  assert.equal(requests.at(-1).input, '自定义提示词：你好');
  checks.push(
    'custom prompt, navigation during a running request and cancellation preserve partial text',
  );
  mode = 'incomplete';
  await fillKey();
  await start();
  await page
    .getByRole('status')
    .filter({ hasText: /^完成未确认$/ })
    .waitFor();
  mode = 'error';
  await fillKey();
  await start();
  await page
    .getByRole('status')
    .filter({ hasText: /^失败$/ })
    .waitFor();
  await page.getByText(/HTTP 401/).waitFor();
  checks.push('missing terminal and HTTP failure are distinguished from completion');
  mode = 'complete';
  await fillKey();
  await start();
  await page
    .getByRole('status')
    .filter({ hasText: /^已完成$/ })
    .waitFor();
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setMinimumSize(360, 640);
    w.setContentSize(360, 844);
  });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: resolve(artifacts, 'narrow.png'), fullPage: true });
  assert.deepEqual(errors, []);
  checks.push('360px layout has no horizontal page overflow or renderer exceptions');
  const saved = await app.evaluate(() => JSON.stringify(globalThis.__hubTest.store.state));
  for (const value of ['fake-ui-test-key', '自定义提示词：你好', answer])
    assert.ok(!saved.includes(value));
  checks.push('API key, prompts and generated reply do not enter persistent check-in state');
  mode = 'wait';
  await fillKey();
  await start();
  await page.getByRole('status').filter({ hasText: '已收到文本，等待完成状态' }).waitFor();
  const closed = app.waitForEvent('close', { timeout: 15000 });
  await app.evaluate(() => {
    const tray = globalThis.__hubTest.desktopTray;
    tray.quitting = true;
    setTimeout(() => tray.quit(), 20);
  });
  await closed;
  app = undefined;
  checks.push('explicit exit cancels an in-progress model request and closes normally');
  await writeFile(
    resolve(artifacts, 'verification.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        checks,
        scope: 'Synthetic loopback API and installed real CLIs; disposable Electron data only',
      },
      null,
      2,
    ),
  );
  console.log(`PASS ${checks.length} model-testing desktop scenarios`);
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  const path = relative(scratch, data);
  if (path && !path.startsWith('..') && !isAbsolute(path))
    await rm(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
