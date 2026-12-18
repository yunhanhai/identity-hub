export type ModelTestRunner = 'api' | 'claude-cli' | 'codex-cli';
export type ModelProtocol = 'anthropic-messages' | 'openai-responses' | 'chat-completions';
export interface ModelTestInput {
  runner: ModelTestRunner;
  protocol: ModelProtocol;
  route: 'direct' | 'ccs';
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  accountId?: string;
  executablePath?: string;
}
export interface ModelTestResult {
  status: 'completed' | 'unconfirmed' | 'failed' | 'cancelled' | 'timeout';
  runner: ModelTestRunner;
  protocol: ModelProtocol;
  route: 'direct' | 'ccs';
  model: string;
  returnedModel?: string;
  text: string;
  detail: string;
  elapsedMs: number;
  firstTextMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  httpStatus?: number;
  protocolStatus?: 'completed' | 'unconfirmed' | 'failed';
  clientStatus?: 'completed' | 'unconfirmed' | 'failed';
  requestCount?: number;
  blockedRequests?: number;
}
export interface ModelCli {
  runner: 'claude-cli' | 'codex-cli';
  path: string;
}
export const modelTestPrompts = [
  { id: 'connection', name: '基础连通', text: '请只回复 IDENTITY_HUB_OK，不要添加其他内容。' },
  { id: 'chinese', name: '中文输出', text: '请用两句话解释什么是 API，并举一个日常生活中的类比。' },
  {
    id: 'code',
    name: '代码生成',
    text: '请写一个 TypeScript 函数 unique<T>(items: T[]): T[]，保持原顺序去重，并给出一个调用示例。不要调用工具。',
  },
  {
    id: 'json',
    name: 'JSON 输出',
    text: '请仅输出合法 JSON，不使用 Markdown。对象包含 ok: true、language: "zh-CN" 和 numbers: [1, 2, 3]。',
  },
] as const;

export function validateModelTest(value: ModelTestInput): ModelTestInput {
  if (!value || !['api', 'claude-cli', 'codex-cli'].includes(value.runner))
    throw new Error('请选择测试方式。');
  if (!['anthropic-messages', 'openai-responses', 'chat-completions'].includes(value.protocol))
    throw new Error('请选择请求协议。');
  if (!['direct', 'ccs'].includes(value.route)) throw new Error('请选择连接路径。');
  let base: URL;
  try {
    base = new URL(value.baseUrl);
  } catch {
    throw new Error('请输入完整 API 地址。');
  }
  if (
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    (base.protocol !== 'https:' &&
      !(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)))
  )
    throw new Error(
      'API 地址须使用 HTTPS；本机代理可以使用 HTTP，地址不能包含凭据、查询参数或片段。',
    );
  if (
    typeof value.apiKey !== 'string' ||
    !value.apiKey.trim() ||
    value.apiKey.length > 4096 ||
    /[\r\n]/.test(value.apiKey)
  )
    throw new Error('请输入有效的 API Key。');
  if (
    typeof value.model !== 'string' ||
    !value.model.trim() ||
    value.model.length > 256 ||
    /[\x00-\x1f]/.test(value.model)
  )
    throw new Error('请输入 1–256 字的模型 ID。');
  if (typeof value.prompt !== 'string' || !value.prompt.trim() || value.prompt.length > 12000)
    throw new Error('测试提示词应为 1–12000 字。');
  if (value.accountId !== undefined && typeof value.accountId !== 'string')
    throw new Error('请选择有效的关联账号。');
  if (value.executablePath !== undefined && typeof value.executablePath !== 'string')
    throw new Error('CLI 路径无效。');
  const protocol =
    value.runner === 'claude-cli'
      ? 'anthropic-messages'
      : value.runner === 'codex-cli'
        ? 'openai-responses'
        : value.protocol;
  const expectedSuffix =
    protocol === 'anthropic-messages'
      ? '/messages'
      : protocol === 'openai-responses'
        ? '/responses'
        : '/chat/completions';
  const path = base.pathname.replace(/\/$/, '');
  if (/\/(messages|responses|chat\/completions)$/.test(path) && !path.endsWith(expectedSuffix))
    throw new Error('API 地址的接口路径与所选请求协议不一致。请填写基础地址或对应接口。');
  return {
    ...value,
    protocol,
    baseUrl: base.href.replace(/\/$/, ''),
    model: value.model.trim(),
    apiKey: value.apiKey.trim(),
  };
}

export function modelEndpoint(base: string, protocol: ModelProtocol): string {
  const url = new URL(base);
  let path = url.pathname.replace(/\/$/, '');
  if (/\/(messages|responses|chat\/completions)$/.test(path)) return url.href;
  if (!path.endsWith('/v1')) path += '/v1';
  url.pathname =
    path +
    (protocol === 'anthropic-messages'
      ? '/messages'
      : protocol === 'openai-responses'
        ? '/responses'
        : '/chat/completions');
  return url.href;
}
