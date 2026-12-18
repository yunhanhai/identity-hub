import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { findModelClis, ModelTester } from '../src/electron/model-testing.ts';

const clis = await findModelClis();
// Child CLIs always connect to the loopback relay; personal proxy variables must not reroute it.
process.env.HTTP_PROXY = process.env.HTTPS_PROXY = process.env.ALL_PROXY = 'http://127.0.0.1:1';
const key = 'fake-identity-hub-cli-fixture';
const model = 'synthetic-cli-model';
const prompt = '请只回复 "SYNTHETIC_MODEL_OK"。\n不要调用工具。';
const answer = 'SYNTHETIC_MODEL_OK';
const requests = [];
let holdOpen = false;
let omitTerminal = false;
let httpStatus = 200;
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString());
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  requests.push({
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
    toolCount: Array.isArray(body.tools) ? body.tools.length : 0,
    toolNames: Array.isArray(body.tools) ? body.tools.map((t) => t.name ?? t.type) : [],
    auth: request.headers['x-api-key'] === key || request.headers.authorization === `Bearer ${key}`,
  });
  if (!['/v1/messages', '/v1/responses'].includes(path)) {
    response.writeHead(404).end();
    return;
  }
  if (httpStatus !== 200) {
    response.writeHead(httpStatus).end('private synthetic failure');
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (event) =>
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  if (path === '/v1/messages') {
    send({
      type: 'message_start',
      message: {
        id: 'msg_fixture',
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    });
    send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } });
    send({ type: 'content_block_stop', index: 0 });
    if (holdOpen) return;
    if (omitTerminal) {
      response.end();
      return;
    }
    send({
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 6 },
    });
    send({ type: 'message_stop' });
  } else {
    const item = {
      id: 'msg_fixture',
      type: 'message',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: answer, annotations: [] }],
    };
    send({
      type: 'response.created',
      response: {
        id: 'resp_fixture',
        object: 'response',
        model,
        status: 'in_progress',
        output: [],
      },
    });
    send({
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item, status: 'in_progress', content: [] },
    });
    send({
      type: 'response.output_text.delta',
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: answer,
    });
    send({ type: 'response.output_item.done', output_index: 0, item });
    if (holdOpen) return;
    if (omitTerminal) {
      response.end();
      return;
    }
    send({
      type: 'response.completed',
      response: {
        id: 'resp_fixture',
        object: 'response',
        model,
        status: 'completed',
        output: [item],
        end_turn: true,
        usage: { input_tokens: 10, output_tokens: 6, total_tokens: 16 },
      },
    });
  }
  response.end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
try {
  for (const runner of ['claude-cli', 'codex-cli']) {
    const cli = clis.find((c) => c.runner === runner);
    assert.ok(cli, `${runner} must be installed for real CLI validation`);
    const before = requests.length;
    const result = await new ModelTester().run(
      {
        runner,
        protocol: 'openai-responses',
        route: 'direct',
        baseUrl,
        apiKey: key,
        model,
        prompt,
        executablePath: cli.path,
      },
      resolve('../scratch'),
      fetch,
      () => {},
    );
    console.log(
      JSON.stringify({
        runner,
        status: result.status,
        elapsedMs: result.elapsedMs,
        requests: requests.slice(before),
        detail: result.detail,
        protocol: result.protocolStatus,
        client: result.clientStatus,
      }),
    );
    assert.equal(result.status, 'completed');
    assert.equal(result.protocolStatus, 'completed');
    assert.equal(result.clientStatus, 'completed');
    assert.equal(result.requestCount, 1);
    assert.equal(result.text, answer);
    const calls = requests.slice(before);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].model, model);
    assert.equal(calls[0].prompt, true);
    assert.equal(calls[0].auth, true);
    if (runner === 'claude-cli') assert.equal(calls[0].toolCount, 0);
    else
      assert.ok(
        calls[0].toolNames.every((name) => name === 'message_user'),
        'Codex exposes no execution, file, search or subagent tools in this preset',
      );
  }
  console.log(
    'PASS both installed CLIs consumed one synthetic response using the selected model and prompt.',
  );
  omitTerminal = true;
  for (const runner of ['claude-cli', 'codex-cli']) {
    const before = requests.length;
    const result = await new ModelTester().run(
      {
        runner,
        protocol: 'openai-responses',
        route: 'direct',
        baseUrl,
        apiKey: key,
        model,
        prompt,
        executablePath: clis.find((c) => c.runner === runner).path,
      },
      resolve('../scratch'),
      fetch,
      () => {},
    );
    assert.notEqual(result.status, 'completed');
    assert.equal(result.protocolStatus, 'unconfirmed');
    assert.equal(requests.length - before, 1);
    console.log(
      JSON.stringify({
        runner,
        scenario: 'missing-terminal',
        status: result.status,
        protocol: result.protocolStatus,
        client: result.clientStatus,
        requests: result.requestCount,
        blocked: result.blockedRequests,
      }),
    );
  }
  omitTerminal = false;
  httpStatus = 503;
  for (const runner of ['claude-cli', 'codex-cli']) {
    const before = requests.length;
    const result = await new ModelTester().run(
      {
        runner,
        protocol: 'openai-responses',
        route: 'direct',
        baseUrl,
        apiKey: key,
        model,
        prompt,
        executablePath: clis.find((c) => c.runner === runner).path,
      },
      resolve('../scratch'),
      fetch,
      () => {},
    );
    assert.equal(result.status, 'failed');
    assert.equal(result.httpStatus, 503);
    assert.equal(requests.length - before, 1);
    console.log(`PASS ${runner} upstream 503 is sent exactly once.`);
  }
  httpStatus = 200;
  holdOpen = true;
  for (const runner of ['claude-cli', 'codex-cli']) {
    const tester = new ModelTester();
    const cli = clis.find((c) => c.runner === runner);
    const before = requests.length;
    const cancelled = setTimeout(() => tester.cancel(), 1500);
    try {
      const result = await tester.run(
        {
          runner,
          protocol: 'openai-responses',
          route: 'direct',
          baseUrl,
          apiKey: key,
          model,
          prompt,
          executablePath: cli.path,
        },
        resolve('../scratch'),
        fetch,
        () => {},
      );
      assert.equal(result.status, 'cancelled');
      assert.equal(requests.length - before, 1);
      assert.equal(tester.busy, false);
      console.log(`PASS ${runner} cancels an incomplete synthetic response and releases its lock.`);
    } finally {
      clearTimeout(cancelled);
    }
  }
} finally {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
}
