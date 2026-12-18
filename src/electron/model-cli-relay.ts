import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ModelStream, maxModelStreamBytes } from '../core/model-stream.ts';
import { modelEndpoint } from '../core/model-testing.ts';
import type { ModelTestInput, ModelTestResult } from '../core/model-testing.ts';

export type ModelFetch = (url: string, init: RequestInit) => Promise<Response>;

// Only the child CLI receives this ephemeral credential. The upstream key never enters its environment.
export async function startModelCliRelay(
  target: ModelTestInput,
  fetcher: ModelFetch,
  signal: AbortSignal,
  result: ModelTestResult,
  append: (text: unknown) => void,
) {
  const key = randomBytes(24).toString('hex');
  const endpoint = new URL(modelEndpoint(target.baseUrl, target.protocol));
  const allowedPath = target.protocol === 'anthropic-messages' ? '/v1/messages' : '/v1/responses';
  let requestCount = 0;
  let blockedRequests = 0;
  const tasks = new Set<Promise<void>>();
  const relayController = new AbortController();
  const requestSignal = AbortSignal.any([signal, relayController.signal]);
  const server = createServer((request, response) => {
    const task = (async () => {
      const authorized =
        request.headers['x-api-key'] === key || request.headers.authorization === `Bearer ${key}`;
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      // Claude Code adds beta=true. Other endpoints (models, telemetry, compaction) are local-only failures.
      if (
        !authorized ||
        request.method !== 'POST' ||
        url.pathname !== allowedPath ||
        requestCount > 0
      ) {
        blockedRequests++;
        response.writeHead(409, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({
            error: {
              type: 'single_request_only',
              message: 'Only one generation request is allowed in this test.',
            },
          }),
        );
        return;
      }
      let bytes = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) throw new Error('CLI request exceeds limit');
        chunks.push(chunk);
      }
      if (requestSignal.aborted) return;
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const messages = target.protocol === 'anthropic-messages' ? body.messages : body.input;
      const containsPrompt =
        typeof messages === 'string'
          ? messages.includes(target.prompt)
          : Array.isArray(messages) &&
            messages.some(
              (message) =>
                message?.role === 'user' &&
                (typeof message.content === 'string'
                  ? message.content.includes(target.prompt)
                  : Array.isArray(message.content) &&
                    message.content.some(
                      (part: any) =>
                        ['text', 'input_text'].includes(part?.type) &&
                        typeof part.text === 'string' &&
                        part.text.includes(target.prompt),
                    )),
            );
      if (body.model !== target.model || body.stream !== true || !containsPrompt)
        throw new Error('CLI request does not match the selected model and prompt');
      if (target.protocol === 'openai-responses') body.store = false;
      // Recheck after reading to reject a concurrent second child request.
      if (requestCount) {
        blockedRequests++;
        response.writeHead(409).end();
        return;
      }
      requestCount++;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      };
      if (target.protocol === 'anthropic-messages') {
        headers['x-api-key'] = target.apiKey;
        headers['anthropic-version'] = '2023-06-01';
        if (typeof request.headers['anthropic-beta'] === 'string')
          headers['anthropic-beta'] = request.headers['anthropic-beta'];
      } else headers.Authorization = `Bearer ${target.apiKey}`;
      const disconnect = () => {
        if (!response.writableEnded) relayController.abort();
      };
      response.on('close', disconnect);
      const upstream = await fetcher(endpoint.href, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        redirect: 'manual',
        credentials: 'omit',
        signal: requestSignal,
      });
      result.httpStatus = upstream.status;
      if (!upstream.ok) {
        result.protocolStatus = 'failed';
        result.detail = `上游返回 HTTP ${upstream.status}，本次未重发。`;
        await upstream.body?.cancel();
        // Do not forward Location, Set-Cookie, or raw error text to the client.
        response.writeHead(
          upstream.status >= 300 && upstream.status < 400 ? 502 : upstream.status,
          { 'Content-Type': 'application/json' },
        );
        response.end(
          JSON.stringify({
            error: {
              type: 'upstream_error',
              message: 'Upstream request did not succeed.',
            },
          }),
        );
        return;
      }
      if (!upstream.headers.get('content-type')?.includes('text/event-stream') || !upstream.body) {
        result.detail = '上游未返回 SSE 流，完成状态未确认。';
        await upstream.body?.cancel();
        response.writeHead(502).end();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      const evidence: ModelTestResult = { ...result, status: 'unconfirmed' };
      const observer = new ModelStream(target.protocol, evidence, (text) => {
        append(text);
        evidence.text = result.text;
      });
      const reader = upstream.body.getReader();
      let readBytes = 0;
      try {
        while (!observer.terminal && !requestSignal.aborted) {
          const next = await reader.read();
          if (next.done) break;
          readBytes += next.value.byteLength;
          observer.push(next.value);
          if (readBytes > maxModelStreamBytes) break;
          response.write(next.value);
        }
        observer.finish();
        result.protocolStatus =
          evidence.status === 'completed'
            ? 'completed'
            : evidence.status === 'failed'
              ? 'failed'
              : 'unconfirmed';
        result.returnedModel = evidence.returnedModel;
        result.inputTokens = evidence.inputTokens;
        result.outputTokens = evidence.outputTokens;
        result.detail = evidence.detail;
      } finally {
        await reader.cancel().catch(() => {});
      }
      response.end();
      response.removeListener('close', disconnect);
    })().catch(() => {
      if (!requestSignal.aborted) {
        result.protocolStatus = 'failed';
        result.detail = '本机转发或上游协议读取失败，未确认完成。';
      }
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
    tasks.add(task);
    void task.finally(() => tasks.delete(task));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  return {
    key,
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      relayController.abort();
      const closed = new Promise<void>((done) => server.close(() => done()));
      server.closeAllConnections();
      await Promise.allSettled([...tasks]);
      await closed;
      result.requestCount = requestCount;
      result.blockedRequests = blockedRequests;
    },
  };
}
