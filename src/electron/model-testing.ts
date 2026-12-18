import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ModelStream } from '../core/model-stream.ts';
import { startModelCliRelay } from './model-cli-relay.ts';
import { modelEndpoint, validateModelTest } from '../core/model-testing.ts';
import type { ModelCli, ModelTestInput, ModelTestResult } from '../core/model-testing.ts';

const maxBytes = 256 * 1024;
const maxText = 32000;
const timeoutMs = 60000;
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export async function findModelClis(): Promise<ModelCli[]> {
  const home = homedir();
  const candidates: ModelCli[] = [];
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir)
      for (const runner of ['claude-cli', 'codex-cli'] as const)
        candidates.push({
          runner,
          path: join(dir, runner === 'claude-cli' ? 'claude.exe' : 'codex.exe'),
        });
  }
  candidates.push({ runner: 'claude-cli', path: join(home, '.local/bin/claude.exe') });
  const extensions = join(home, '.vscode/extensions');
  for (const name of (await readdir(extensions).catch(() => []))
    .filter((n) => /^anthropic\.claude-code-.*-win32-x64$/.test(n))
    .sort()
    .reverse())
    candidates.push({
      runner: 'claude-cli',
      path: join(extensions, name, 'resources/native-binary/claude.exe'),
    });
  candidates.push({
    runner: 'codex-cli',
    path: join(
      process.env.APPDATA ?? '',
      'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
    ),
  });
  const found: ModelCli[] = [];
  for (const candidate of candidates) {
    if (found.some((c) => c.runner === candidate.runner)) continue;
    try {
      const { open } = await import('node:fs/promises');
      const file = await open(candidate.path, 'r');
      try {
        const magic = Buffer.alloc(2);
        await file.read(magic, 0, 2, 0);
        if ((await file.stat()).size > 1024 * 1024 && magic.toString() === 'MZ')
          found.push(candidate);
      } finally {
        await file.close();
      }
    } catch {
      /* Missing or invalid launchers are not executable CLI installations. */
    }
  }
  return found;
}

function value(input: unknown): Record<string, any> {
  return input !== null && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, any>)
    : {};
}

export class ModelTester {
  private controller?: AbortController;
  completion: Promise<void> = Promise.resolve();
  get busy(): boolean {
    return Boolean(this.controller);
  }
  cancel(): void {
    this.controller?.abort();
  }
  async run(
    input: ModelTestInput,
    scratch: string,
    fetcher: Fetch,
    onText: (text: string) => void,
  ): Promise<ModelTestResult> {
    const target = validateModelTest(input);
    if (this.controller) throw new Error('已有模型测试正在执行，请等待或取消。');
    const controller = new AbortController();
    this.controller = controller;
    let finished!: () => void;
    this.completion = new Promise<void>((done) => {
      finished = done;
    });
    const start = Date.now();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const result: ModelTestResult = {
      status: 'unconfirmed',
      runner: target.runner,
      protocol: target.protocol,
      route: target.route,
      model: target.model,
      text: '',
      protocolStatus: 'unconfirmed',
      detail: '未观察到完整文本终态。',
      elapsedMs: 0,
    };
    const redact = (text: string, streaming = false) => {
      let safe = text.split(target.apiKey).join('[已隐藏密钥]');
      if (streaming)
        for (let n = Math.min(target.apiKey.length - 1, safe.length); n > 0; n--) {
          if (safe.endsWith(target.apiKey.slice(0, n))) {
            safe = safe.slice(0, -n);
            break;
          }
        }
      return safe;
    };
    const append = (text: unknown) => {
      if (typeof text !== 'string' || !text) return;
      result.firstTextMs ??= Date.now() - start;
      result.text = (result.text + text).slice(0, maxText);
      onText(redact(result.text, true));
    };
    try {
      if (target.runner === 'api')
        await this.api(target, fetcher, controller.signal, result, append);
      else await this.cli(target, scratch, fetcher, controller.signal, result, append);
    } catch {
      if (!controller.signal.aborted) {
        result.status = 'failed';
        result.detail = '连接、协议或 CLI 执行失败。请检查 API 地址、密钥、模型及 CLI 版本。';
      }
    } finally {
      clearTimeout(timer);
      if (controller.signal.aborted) {
        result.status = timedOut ? 'timeout' : 'cancelled';
        result.detail = timedOut ? '等待超过 60 秒，已停止本机等待。' : '已取消本机等待。';
      }
      result.elapsedMs = Date.now() - start;
      this.controller = undefined;
      finished();
    }
    // A returned model field is evidence from the server, not proof of the underlying model identity.
    result.text = redact(result.text);
    if (result.returnedModel)
      result.returnedModel = result.returnedModel.split(target.apiKey).join('[已隐藏密钥]');
    return result;
  }

  private async api(
    target: ModelTestInput,
    fetcher: Fetch,
    signal: AbortSignal,
    result: ModelTestResult,
    append: (text: unknown) => void,
  ): Promise<void> {
    const anthropic = target.protocol === 'anthropic-messages';
    const responses = target.protocol === 'openai-responses';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    if (anthropic) {
      headers['x-api-key'] = target.apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else headers.Authorization = `Bearer ${target.apiKey}`;
    const body = responses
      ? {
          model: target.model,
          input: target.prompt,
          stream: true,
          store: false,
          max_output_tokens: 512,
        }
      : {
          model: target.model,
          messages: [{ role: 'user', content: target.prompt }],
          stream: true,
          max_tokens: 512,
        };
    result.requestCount = 1;
    const response = await fetcher(modelEndpoint(target.baseUrl, target.protocol), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'manual',
      credentials: 'omit',
      signal,
    });
    result.httpStatus = response.status;
    if (!response.ok) {
      result.status = 'failed';
      result.protocolStatus = 'failed';
      result.detail = `HTTP ${response.status}。请检查地址、凭据、模型权限或额度；本次未自动重试。`;
      await response.body?.cancel();
      return;
    }
    if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
      result.detail = '站点未返回 SSE 流，未确认协议完成。';
      await response.body?.cancel();
      return;
    }
    const reader = response.body.getReader();
    const observer = new ModelStream(target.protocol, result, append);
    try {
      while (!observer.terminal) {
        const chunk = await reader.read();
        if (chunk.done) break;
        observer.push(chunk.value);
      }
      observer.finish();
      result.protocolStatus =
        result.status === 'completed'
          ? 'completed'
          : result.status === 'failed'
            ? 'failed'
            : 'unconfirmed';
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  private async cli(
    target: ModelTestInput,
    scratch: string,
    fetcher: Fetch,
    signal: AbortSignal,
    result: ModelTestResult,
    append: (text: unknown) => void,
  ): Promise<void> {
    const candidate =
      target.executablePath ||
      (await findModelClis()).find((c) => c.runner === target.runner)?.path;
    const expected = target.runner === 'claude-cli' ? 'claude.exe' : 'codex.exe';
    if (!candidate || !isAbsolute(candidate) || basename(candidate).toLowerCase() !== expected)
      throw new Error('CLI executable missing');
    await mkdir(scratch, { recursive: true });
    const root = await mkdtemp(join(scratch, 'model-test-'));
    const work = join(root, 'work');
    const profile = join(root, 'profile');
    const temp = join(root, 'temp');
    let relay: Awaited<ReturnType<typeof startModelCliRelay>> | undefined;
    try {
      await Promise.all(
        [work, profile, temp, join(root, 'codex'), join(root, 'claude')].map((p) =>
          mkdir(p, { recursive: true }),
        ),
      );
      const env: NodeJS.ProcessEnv = {};
      for (const name of ['SystemRoot', 'WINDIR', 'SystemDrive', 'COMSPEC', 'PATH'])
        if (process.env[name]) env[name] = process.env[name];
      Object.assign(env, {
        HOME: profile,
        USERPROFILE: profile,
        APPDATA: profile,
        LOCALAPPDATA: profile,
        TEMP: temp,
        TMP: temp,
        DISABLE_AUTOUPDATER: '1',
        DISABLE_TELEMETRY: '1',
        DISABLE_ERROR_REPORTING: '1',
        RUST_LOG: 'off',
        NO_PROXY: '127.0.0.1,localhost,::1',
      });
      relay = await startModelCliRelay(target, fetcher, signal, result, append);
      let args: string[];
      if (target.runner === 'claude-cli') {
        Object.assign(env, {
          CLAUDE_CONFIG_DIR: join(root, 'claude'),
          ANTHROPIC_BASE_URL: relay.baseUrl,
          ANTHROPIC_API_KEY: relay.key,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          CLAUDE_CODE_MAX_RETRIES: '0',
        });
        args = [
          '--bare',
          '--setting-sources',
          '',
          '--strict-mcp-config',
          '--mcp-config',
          '{"mcpServers":{}}',
          '--disable-slash-commands',
          '--no-session-persistence',
          '--tools',
          '',
          '--max-turns',
          '1',
          '--model',
          target.model,
          '--print',
          '--output-format',
          'stream-json',
          '--verbose',
          '--include-partial-messages',
        ];
      } else {
        env.CODEX_HOME = join(root, 'codex');
        env.IDENTITY_HUB_TEST_API_KEY = relay.key;
        const base = relay.baseUrl + '/v1';
        const overrides: Record<string, unknown> = {
          model_provider: 'identity_hub_test',
          model: target.model,
          approval_policy: 'never',
          web_search: 'disabled',
          project_doc_max_bytes: 0,
          check_for_update_on_startup: false,
          'model_providers.identity_hub_test.name': 'Identity Hub test',
          'model_providers.identity_hub_test.base_url': base,
          'model_providers.identity_hub_test.wire_api': 'responses',
          'model_providers.identity_hub_test.env_key': 'IDENTITY_HUB_TEST_API_KEY',
          'model_providers.identity_hub_test.supports_websockets': false,
          'model_providers.identity_hub_test.request_max_retries': 0,
          'model_providers.identity_hub_test.stream_max_retries': 0,
          'features.shell_tool': false,
          'features.code_mode': false,
          'features.tool_search': false,
          'features.apps': false,
          'features.plugins': false,
          'features.hooks': false,
          'features.multi_agent': false,
          'features.goals': false,
          'features.view_image': false,
          'features.default_mode_request_user_input': false,
          'features.skip_host_skill_discovery': true,
          'features.remote_models': false,
          'analytics.enabled': false,
          'feedback.enabled': false,
        };
        args = [
          'exec',
          '--json',
          '--ephemeral',
          '--ignore-user-config',
          '--ignore-rules',
          '--skip-git-repo-check',
          '--sandbox',
          'read-only',
          '--color',
          'never',
          ...Object.entries(overrides).flatMap(([k, v]) => ['-c', `${k}=${JSON.stringify(v)}`]),
          '-',
        ];
      }
      let cliCompleted = false;
      let cliFailed = false;
      let clientText = '';
      let bytes = 0;
      let pending = '';
      await new Promise<void>((done, reject) => {
        const child = spawn(candidate, args, {
          cwd: work,
          env,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        const stop = () => child.kill();
        signal.addEventListener('abort', stop, { once: true });
        if (signal.aborted) stop();
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => {
          bytes += Buffer.byteLength(chunk);
          if (bytes > maxBytes) {
            cliFailed = true;
            stop();
            return;
          }
          pending += chunk;
          const lines = pending.split(/\r?\n/);
          pending = lines.pop()!;
          for (const line of lines) {
            if (!line.trim()) continue;
            let event: Record<string, any>;
            try {
              event = value(JSON.parse(line));
            } catch {
              cliFailed = true;
              continue;
            }
            if (target.runner === 'claude-cli') {
              if (event.type === 'result') {
                if (typeof event.result === 'string') clientText = event.result.slice(0, maxText);
                cliCompleted = event.is_error === false && event.subtype === 'success';
                cliFailed ||= event.is_error === true;
              }
            } else {
              if (event.type === 'item.completed' && value(event.item).type === 'agent_message')
                if (typeof value(event.item).text === 'string')
                  clientText += value(event.item).text;
              if (event.type === 'turn.completed') {
                cliCompleted = true;
              }
              if (event.type === 'turn.failed' || event.type === 'error') cliFailed = true;
            }
          }
        });
        // CLI stderr can contain headers or credentials. It is intentionally not forwarded or persisted.
        child.stderr.resume();
        child.stdin.on('error', () => {});
        child.stdin.end(target.prompt);
        child.on('error', reject);
        child.on('close', (code) => {
          signal.removeEventListener('abort', stop);
          if (code !== 0) cliFailed = true;
          done();
        });
      });
      result.clientStatus = cliFailed
        ? 'failed'
        : cliCompleted && clientText.trim()
          ? 'completed'
          : 'unconfirmed';
      if (result.protocolStatus === 'failed' || cliFailed) {
        result.status = 'failed';
        if (result.protocolStatus !== 'failed')
          result.detail = 'CLI 未能正常完成；已收到的协议证据及文本保留如下。';
      } else if (
        result.protocolStatus === 'completed' &&
        result.clientStatus === 'completed' &&
        clientText === result.text
      ) {
        result.status = 'completed';
        result.detail = '同一次请求的原生协议终态与 CLI 最终文本均已确认。';
      } else {
        result.status = 'unconfirmed';
        result.detail = 'CLI 完成报告、原生协议终态或最终文本未能同时确认。';
      }
    } finally {
      await relay?.close();
      const relativeRoot = resolve(root);
      if (
        relativeRoot.startsWith(resolve(scratch) + '\\') ||
        relativeRoot.startsWith(resolve(scratch) + '/')
      )
        await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
}
