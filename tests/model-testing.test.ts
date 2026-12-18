import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { ModelTester } from '../src/electron/model-testing.ts';
import { modelEndpoint, validateModelTest } from '../src/core/model-testing.ts';
import type { ModelTestInput, ModelProtocol, ModelTestResult } from '../src/core/model-testing.ts';
import { startModelCliRelay } from '../src/electron/model-cli-relay.ts';

const scratch = resolve('../scratch');
const input: ModelTestInput = {
  runner: 'api',
  protocol: 'openai-responses',
  route: 'direct',
  baseUrl: 'http://127.0.0.1:1',
  apiKey: 'fake-model-test-key',
  model: 'synthetic-model',
  prompt: 'Synthetic prompt',
};
const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
function stream(protocol: ModelProtocol, complete = true): string {
  if (protocol === 'anthropic-messages')
    return [
      {
        type: 'message_start',
        message: {
          id: 'msg_fixture',
          type: 'message',
          role: 'assistant',
          model: 'synthetic-upstream',
          usage: { input_tokens: 3 },
        },
      },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '合成回复' } },
      ...(complete
        ? [
            {
              type: 'content_block_stop',
              index: 0,
            },
            {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn' },
              usage: { output_tokens: 4 },
            },
            { type: 'message_stop' },
          ]
        : []),
    ]
      .map(frame)
      .join('');
  if (protocol === 'openai-responses')
    return [
      { type: 'response.created', response: { id: 'resp_fixture', model: 'synthetic-upstream' } },
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: {
          id: 'msg_fixture',
          type: 'message',
          role: 'assistant',
          status: 'in_progress',
          content: [],
        },
      },
      {
        type: 'response.output_text.delta',
        output_index: 0,
        content_index: 0,
        item_id: 'msg_fixture',
        delta: '合成回复',
      },
      ...(complete
        ? [
            {
              type: 'response.completed',
              response: {
                id: 'resp_fixture',
                model: 'synthetic-upstream',
                status: 'completed',
                output: [
                  {
                    id: 'msg_fixture',
                    type: 'message',
                    role: 'assistant',
                    status: 'completed',
                    content: [{ type: 'output_text', text: '合成回复' }],
                  },
                ],
                usage: { input_tokens: 3, output_tokens: 4 },
              },
            },
          ]
        : []),
    ]
      .map(frame)
      .join('');
  return [
    frame({ model: 'synthetic-upstream', choices: [{ index: 0, delta: { content: '合成回复' } }] }),
    ...(complete
      ? [
          frame({
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 3, completion_tokens: 4 },
          }),
          'data: [DONE]\n\n',
        ]
      : []),
  ].join('');
}

async function observe(
  data: string,
  protocol: ModelProtocol = 'openai-responses',
  chunks?: Uint8Array[],
) {
  return new ModelTester().run(
    { ...input, protocol },
    scratch,
    async () =>
      new Response(
        chunks
          ? new ReadableStream({
              start(controller) {
                for (const chunk of chunks) controller.enqueue(chunk);
                controller.close();
              },
            })
          : data,
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
    () => {},
  );
}

test('SSE handles UTF-8 fragmentation and CRLF or CR line endings', async () => {
  for (const protocol of ['anthropic-messages', 'openai-responses', 'chat-completions'] as const) {
    for (const eol of ['\r\n', '\r']) {
      const data = stream(protocol).replaceAll('\n', eol);
      const bytes = new TextEncoder().encode(data);
      const result = await observe(
        data,
        protocol,
        [...bytes].map((b) => Uint8Array.of(b)),
      );
      assert.equal(result.status, 'completed');
      assert.equal(result.text, '合成回复');
    }
  }
});

test('Messages rejects missing or repeated block lifecycle and success after a tool or length stop', async () => {
  for (const data of [
    stream('anthropic-messages').replace(frame({ type: 'content_block_stop', index: 0 }), ''),
    stream('anthropic-messages').replace('"stop_reason":"end_turn"', '"stop_reason":"max_tokens"'),
    stream('anthropic-messages').replace('"type":"text","text":""', '"type":"tool_use","text":""'),
    stream('anthropic-messages').replace(
      '"type":"content_block_start","index":0',
      '"type":"content_block_start","index":1',
    ),
  ])
    assert.equal((await observe(data, 'anthropic-messages')).status, 'unconfirmed');
});

test('Responses rejects unobserved, incomplete or tool outputs alongside completed text', async () => {
  for (const kind of ['message', 'function_call', 'reasoning']) {
    const data = stream('openai-responses').replace(
      '"usage":{"input_tokens":3',
      '"unused":true,"usage":{"input_tokens":3',
    );
    const frames = data.trim().split('\n\n');
    const last = JSON.parse(frames.at(-1)!.slice(6));
    last.response.output.push({ id: 'other', type: kind, status: 'in_progress' });
    frames[frames.length - 1] = frame(last).trim();
    assert.equal((await observe(frames.join('\n\n') + '\n\n')).status, 'unconfirmed');
  }
  const mismatch = stream('openai-responses').replace('"content_index":0', '"content_index":1');
  assert.equal((await observe(mismatch)).status, 'unconfirmed');
  const unknown = stream('openai-responses').replace(
    frame({
      type: 'response.created',
      response: { id: 'resp_fixture', model: 'synthetic-upstream' },
    }),
    frame({
      type: 'response.created',
      response: { id: 'resp_fixture', model: 'synthetic-upstream' },
    }) + frame({ type: 'response.unknown' }),
  );
  assert.equal((await observe(unknown)).status, 'unconfirmed');
});

test('Chat rejects conflicting finish reasons, tools and changed stream IDs', async () => {
  for (const data of [
    stream('chat-completions').replace(
      'data: [DONE]',
      frame({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] }) + 'data: [DONE]',
    ),
    stream('chat-completions').replace(
      '"delta":{"content"',
      '"delta":{"tool_calls":[{}],"content"',
    ),
    frame({ id: 'first', choices: [] }) +
      frame({ id: 'other', choices: [] }) +
      stream('chat-completions'),
  ])
    assert.equal((await observe(data, 'chat-completions')).status, 'unconfirmed');
});

test('model target rejects unsafe URLs and forces the corresponding CLI protocol', () => {
  for (const baseUrl of [
    'file:///etc/passwd',
    'http://external.example/v1',
    'https://a:b@example.com',
    'https://example.com?key=secret',
  ])
    assert.throws(() => validateModelTest({ ...input, baseUrl }));
  assert.equal(
    validateModelTest({ ...input, runner: 'claude-cli' }).protocol,
    'anthropic-messages',
  );
  assert.equal(
    validateModelTest({ ...input, runner: 'codex-cli', protocol: 'chat-completions' }).protocol,
    'openai-responses',
  );
  assert.equal(
    modelEndpoint('https://example.com/v1', 'openai-responses'),
    'https://example.com/v1/responses',
  );
  assert.equal(
    modelEndpoint('https://example.com/relay/v1/', 'anthropic-messages'),
    'https://example.com/relay/v1/messages',
  );
});

for (const protocol of ['anthropic-messages', 'openai-responses', 'chat-completions'] as const) {
  test(`${protocol} sends the selected model and prompt and requires its terminal event`, async () => {
    for (const complete of [true, false]) {
      let sends = 0;
      const tester = new ModelTester();
      const observed: string[] = [];
      const result = await tester.run(
        { ...input, protocol },
        scratch,
        async (url, init) => {
          sends++;
          assert.equal(url, modelEndpoint(input.baseUrl, protocol));
          const body = JSON.parse(String(init.body));
          assert.equal(body.model, input.model);
          assert.equal(
            protocol === 'openai-responses' ? body.input : body.messages[0].content,
            input.prompt,
          );
          assert.equal(init.redirect, 'manual');
          assert.equal(init.credentials, 'omit');
          return new Response(stream(protocol, complete), {
            headers: { 'Content-Type': 'text/event-stream' },
          });
        },
        (text) => observed.push(text),
      );
      assert.equal(sends, 1);
      assert.equal(result.status, complete ? 'completed' : 'unconfirmed');
      assert.equal(result.text, '合成回复');
      assert.equal(result.returnedModel, 'synthetic-upstream');
      assert.equal(observed.at(-1), '合成回复');
      if (complete) {
        assert.equal(result.inputTokens, 3);
        assert.equal(result.outputTokens, 4);
      }
      assert.equal(tester.busy, false);
    }
  });
}

test('HTTP errors and redirects are not retried or followed and do not expose their body', async () => {
  for (const status of [307, 401, 429, 503]) {
    let sends = 0;
    const result = await new ModelTester().run(
      input,
      scratch,
      async () => {
        sends++;
        return new Response('private error body fake-model-test-key', {
          status,
          headers: { Location: 'https://other.example' },
        });
      },
      () => {},
    );
    assert.equal(sends, 1);
    assert.equal(result.status, 'failed');
    assert.equal(result.httpStatus, status);
    assert.ok(!JSON.stringify(result).includes('private error body'));
    assert.ok(!JSON.stringify(result).includes(input.apiKey));
  }
});

test('cancel preserves observed text, releases the lock and rejects overlapping tests', async () => {
  const tester = new ModelTester();
  let sawText!: () => void;
  const ready = new Promise<void>((r) => {
    sawText = r;
  });
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(frame({ type: 'response.output_text.delta', delta: 'partial' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  try {
    const pending = tester.run(
      { ...input, baseUrl: `http://127.0.0.1:${port}` },
      scratch,
      fetch,
      () => sawText(),
    );
    await ready;
    await assert.rejects(() => tester.run(input, scratch, fetch, () => {}), /已有模型测试/);
    tester.cancel();
    const result = await pending;
    assert.equal(result.status, 'cancelled');
    assert.equal(result.text, 'partial');
    assert.equal(tester.busy, false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('malformed, oversized and unsuccessful terminal responses cannot become completed', async () => {
  for (const body of [
    'data: invalid-json\n\n',
    'data: ' + 'x'.repeat(300000),
    frame({ type: 'response.output_text.delta', delta: 'partial' }) +
      frame({ type: 'response.incomplete', response: { status: 'incomplete' } }),
    frame({ type: 'response.failed', error: { message: input.apiKey } }),
  ]) {
    const result = await new ModelTester().run(
      input,
      scratch,
      async () => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
      () => {},
    );
    assert.notEqual(result.status, 'completed');
    assert.ok(!JSON.stringify(result).includes(input.apiKey));
  }
});

test('Responses rejects mismatched response or output item completion', async () => {
  for (const alteration of ['response', 'item', 'empty']) {
    let data = stream('openai-responses');
    if (alteration === 'response')
      data = data.replace(
        '"id":"resp_fixture","model":"synthetic-upstream","status":"completed"',
        '"id":"resp_other","model":"synthetic-upstream","status":"completed"',
      );
    if (alteration === 'item')
      data = data.replace(
        '"id":"msg_fixture","type":"message"',
        '"id":"msg_other","type":"message"',
      );
    if (alteration === 'empty')
      data = data.replace(
        '"type":"output_text","text":"合成回复"',
        '"type":"output_text","text":""',
      );
    const result = await new ModelTester().run(
      input,
      scratch,
      async () => new Response(data, { headers: { 'Content-Type': 'text/event-stream' } }),
      () => {},
    );
    assert.equal(result.status, 'unconfirmed');
  }
});
test('stream events and the final output redact an echoed API key', async () => {
  const events: string[] = [];
  const result = await new ModelTester().run(
    input,
    scratch,
    async () =>
      new Response(
        frame({ type: 'response.output_text.delta', delta: input.apiKey }) +
          frame({ type: 'response.completed', response: { status: 'completed' } }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
    (text) => events.push(text),
  );
  assert.ok(!JSON.stringify({ result, events }).includes(input.apiKey));
});

test('partial echoed key fragments are withheld from incremental UI output', async () => {
  const observed: string[] = [];
  const data =
    frame({ type: 'response.output_text.delta', delta: input.apiKey.slice(0, 8) }) +
    frame({ type: 'response.output_text.delta', delta: input.apiKey.slice(8) });
  const result = await new ModelTester().run(
    input,
    scratch,
    async () => new Response(data, { headers: { 'Content-Type': 'text/event-stream' } }),
    (text) => observed.push(text),
  );
  assert.deepEqual(observed, ['', '[已隐藏密钥]']);
  assert.equal(result.text, '[已隐藏密钥]');
});

test('CLI relay authenticates the local child, preserves a prefixed endpoint and allows one generation only', async () => {
  const target = { ...input, baseUrl: 'https://upstream.example/prefix/v1' };
  const result = {
    status: 'unconfirmed',
    runner: 'codex-cli',
    protocol: input.protocol,
    route: 'direct',
    model: input.model,
    text: '',
    detail: '',
    elapsedMs: 0,
  } as ModelTestResult;
  const controller = new AbortController();
  let sends = 0;
  const relay = await startModelCliRelay(
    target,
    async (url, init) => {
      sends++;
      assert.equal(url, 'https://upstream.example/prefix/v1/responses');
      assert.equal(
        (init.headers as Record<string, string>).Authorization,
        `Bearer ${input.apiKey}`,
      );
      assert.equal(JSON.parse(String(init.body)).store, false);
      assert.equal(init.redirect, 'manual');
      return new Response(stream('openai-responses'), {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
    controller.signal,
    result,
    (text) => {
      result.text += String(text);
    },
  );
  const request = (path: string, token: string, prompt = '引号 "与反斜线\\及换行\n测试') =>
    fetch(relay.baseUrl + path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: input.model,
        stream: true,
        input: [{ role: 'user', content: [{ type: 'input_text', text: prompt }] }],
      }),
    });
  try {
    assert.notEqual(relay.key, input.apiKey);
    assert.equal((await request('/v1/responses', 'wrong')).status, 409);
    assert.equal((await request('/v1/responses/compact', relay.key)).status, 409);
    assert.equal(sends, 0);
    const res = await request('/v1/responses', relay.key, input.prompt);
    assert.equal(res.status, 200);
    await res.text();
    assert.equal((await request('/v1/responses', relay.key, input.prompt)).status, 409);
    assert.equal(sends, 1);
    assert.equal(result.protocolStatus, 'completed');
  } finally {
    await relay.close();
  }
  assert.equal(result.requestCount, 1);
  assert.equal(result.blockedRequests, 3);
});

test('CLI relay suppresses upstream redirect headers and private error body', async () => {
  const result = {
    status: 'unconfirmed',
    runner: 'codex-cli',
    protocol: input.protocol,
    route: 'direct',
    model: input.model,
    text: '',
    detail: '',
    elapsedMs: 0,
  } as ModelTestResult;
  const relay = await startModelCliRelay(
    input,
    async () =>
      new Response(input.apiKey, {
        status: 307,
        headers: { Location: 'https://other.example', 'Set-Cookie': 'private=secret' },
      }),
    new AbortController().signal,
    result,
    () => {},
  );
  try {
    const response = await fetch(relay.baseUrl + '/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${relay.key}` },
      body: JSON.stringify({ model: input.model, stream: true, input: input.prompt }),
    });
    assert.equal(response.status, 502);
    assert.equal(response.headers.get('location'), null);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.ok(!(await response.text()).includes(input.apiKey));
    assert.equal(result.httpStatus, 307);
    assert.equal(result.protocolStatus, 'failed');
  } finally {
    await relay.close();
  }
});
