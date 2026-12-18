import { useEffect, useState } from 'react';
import { Play, Square, RefreshCw } from 'lucide-react';
import { modelEndpoint, modelTestPrompts } from '../core/model-testing';
import type {
  ModelCli,
  ModelProtocol,
  ModelTestInput,
  ModelTestResult,
  ModelTestRunner,
} from '../core/model-testing';
import type { Snapshot } from '../core/types';

const protocols: Record<ModelProtocol, string> = {
  'anthropic-messages': 'Anthropic Messages',
  'openai-responses': 'OpenAI Responses',
  'chat-completions': 'Chat Completions',
};
const statusLabels = {
  completed: '已完成',
  unconfirmed: '完成未确认',
  failed: '失败',
  cancelled: '已取消',
  timeout: '等待超时',
};

export function ModelTesting({ snapshot }: { snapshot: Snapshot }) {
  const [input, setInput] = useState<ModelTestInput>({
    runner: 'api',
    protocol: 'anthropic-messages',
    route: 'direct',
    baseUrl: '',
    apiKey: '',
    model: '',
    prompt: modelTestPrompts[0].text,
  });
  const [preset, setPreset] = useState('connection');
  const [clis, setClis] = useState<ModelCli[]>([]);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ModelTestResult | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const update = (patch: Partial<ModelTestInput>) => {
    setInput((previous) => ({ ...previous, ...patch }));
    setResult(null);
    setText('');
    setError('');
  };
  useEffect(() => {
    void window.hub
      .modelClis()
      .then(setClis)
      .catch(() => setError('无法检测本机 CLI，可填写可执行文件的绝对路径。'));
    return window.hub.onModelText(setText);
  }, []);
  const accounts = snapshot.accounts.filter((a) => a.siteId !== 'local-demo' && !a.archivedAt);
  const cli = clis.find((c) => c.runner === input.runner);
  let endpoint = '';
  try {
    endpoint = modelEndpoint(input.baseUrl, input.protocol);
  } catch {
    /* Show the preview when the URL is valid. */
  }
  async function run() {
    setRunning(true);
    setResult(null);
    setText('');
    setError('');
    try {
      const next = await window.hub.testModel(input);
      setResult(next);
      setText(next.text);
    } catch (e) {
      setError(e instanceof Error ? e.message : '测试未能启动。');
    } finally {
      setRunning(false);
      setInput((previous) => ({ ...previous, apiKey: '' }));
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>模型测试</h1>
          <p>指定模型和提示词，查看返回内容及这一次请求的完成状态。</p>
        </div>
      </div>
      <section className="work-panel model-testing">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run();
          }}
        >
          <fieldset disabled={running}>
            <legend>测试连接</legend>
            <div className="model-fields">
              <label className="setting-field">
                关联账号
                <select
                  value={input.accountId ?? ''}
                  onChange={(e) => {
                    const account = accounts.find((a) => a.id === e.target.value);
                    const site = snapshot.sites.find((s) => s.id === account?.siteId);
                    update({
                      accountId: account?.id,
                      apiKey: '',
                      ...(site ? { baseUrl: site.origin } : {}),
                    });
                  }}
                >
                  <option value="">独立 API 连接</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {snapshot.sites.find((s) => s.id === a.siteId)?.name} · {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="setting-field">
                测试方式
                <select
                  value={input.runner}
                  onChange={(e) => {
                    const runner = e.target.value as ModelTestRunner;
                    update({
                      runner,
                      executablePath: '',
                      protocol: runner === 'codex-cli' ? 'openai-responses' : 'anthropic-messages',
                    });
                  }}
                >
                  <option value="api">API 原生请求</option>
                  <option value="claude-cli">Claude Code CLI</option>
                  <option value="codex-cli">Codex CLI</option>
                </select>
              </label>
              <label className="setting-field">
                连接路径
                <select
                  value={input.route}
                  onChange={(e) =>
                    update({ route: e.target.value as 'direct' | 'ccs', apiKey: '' })
                  }
                >
                  <option value="direct">直接连接上游</option>
                  <option value="ccs">CCS / YunSwitch 本地代理</option>
                </select>
              </label>
              <label className="setting-field">
                请求协议
                <select
                  value={input.protocol}
                  disabled={input.runner !== 'api'}
                  onChange={(e) => update({ protocol: e.target.value as ModelProtocol })}
                >
                  {Object.entries(protocols).map(([key, name]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="setting-field model-wide">
                API 地址
                <input
                  type="url"
                  required
                  placeholder={
                    input.route === 'ccs' ? 'http://127.0.0.1:端口/v1' : 'https://example.com/v1'
                  }
                  value={input.baseUrl}
                  onChange={(e) => update({ baseUrl: e.target.value, apiKey: '' })}
                  autoComplete="off"
                />
              </label>
              <label className="setting-field">
                模型 ID
                <input
                  required
                  maxLength={256}
                  value={input.model}
                  onChange={(e) => update({ model: e.target.value })}
                  placeholder="填写该渠道实际支持的模型 ID"
                  autoComplete="off"
                />
              </label>
              <label className="setting-field">
                API Key
                <input
                  type="password"
                  required
                  maxLength={4096}
                  value={input.apiKey}
                  onChange={(e) => update({ apiKey: e.target.value })}
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            </div>
            <p className="helper">
              使用该账号的模型调用密钥。网页登录 Cookie 不会替代 API Key；关联账号仅标识归属。
            </p>
            {input.runner !== 'api' && (
              <label className="setting-field">
                CLI 可执行文件
                <input
                  value={input.executablePath ?? ''}
                  placeholder={cli?.path ?? '填写 claude.exe 或 codex.exe 的绝对路径'}
                  onChange={(e) => update({ executablePath: e.target.value })}
                  autoComplete="off"
                />
                <span className="helper">
                  {cli ? `已检测到：${cli.path}` : '未检测到可运行的 CLI，请填写已安装的路径。'}
                </span>
              </label>
            )}
            {input.route === 'ccs' && (
              <p className="helper">
                填写 CCS 实际监听地址与代理要求的凭据。先在 CCS
                选择渠道和模型映射；协议转换及上游路由由 CCS 配置决定。
              </p>
            )}
            <label className="setting-field">
              测试提示词
              <select
                value={preset}
                onChange={(e) => {
                  setPreset(e.target.value);
                  const prompt = modelTestPrompts.find((p) => p.id === e.target.value);
                  update(prompt ? { prompt: prompt.text } : {});
                }}
              >
                {modelTestPrompts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                <option value="custom">自定义提示词</option>
              </select>
            </label>
            <label className="setting-field">
              将发送的提示词
              <textarea
                required
                maxLength={12000}
                rows={5}
                value={input.prompt}
                onChange={(e) => {
                  setPreset('custom');
                  update({ prompt: e.target.value });
                }}
              />
            </label>
            <div className="model-request-preview">
              <strong>
                {input.runner === 'api'
                  ? 'API 请求'
                  : input.runner === 'claude-cli'
                    ? 'Claude Code CLI'
                    : 'Codex CLI'}{' '}
                · {protocols[input.protocol]}
              </strong>
              {endpoint && <code>{endpoint}</code>}
              <p>
                {input.runner === 'api'
                  ? '原生 API 文本流，最多 512 个输出 token。'
                  : '使用独立临时配置和空工作目录；CLI 会发送自身系统提示，本机转发只放行一次生成请求，并同时检查协议与客户端完成。'}
                等待上限 60 秒。密钥、提示词和回复不保存到签到记录。
              </p>
              {input.runner === 'codex-cli' && (
                <p>
                  Codex 使用只读模式，关闭 shell、搜索和子代理；部分 CLI 版本仍会声明内置交互工具。
                </p>
              )}
            </div>
            <p className="helper">开始测试可能消耗额度，取消等待不保证上游停止计费。</p>
          </fieldset>
          <div className="form-buttons">
            <button
              className="button primary"
              type="submit"
              disabled={running || !input.apiKey || !input.model || !input.baseUrl}
            >
              {running ? (
                <RefreshCw size={16} aria-hidden="true" />
              ) : (
                <Play size={16} aria-hidden="true" />
              )}
              {running ? '测试进行中…' : '开始测试'}
            </button>
            {running && (
              <button
                className="button secondary"
                type="button"
                onClick={() =>
                  void window.hub.cancelModelTest().catch(() => setError('取消请求失败，请重试。'))
                }
              >
                <Square size={15} aria-hidden="true" />
                取消等待
              </button>
            )}
          </div>
          {error && (
            <p className="message error" role="alert">
              {error}
            </p>
          )}
        </form>
        <section className="model-test-output" aria-label="测试结果" aria-busy={running}>
          <h2>测试结果</h2>
          <p role="status">
            {running
              ? text
                ? '已收到文本，等待完成状态…'
                : '正在连接，等待文本…'
              : result
                ? statusLabels[result.status]
                : '选择连接与提示词后，点击“开始测试”。'}
          </p>
          {result && (
            <>
              <p>{result.detail}</p>
              <dl>
                <div>
                  <dt>测试链路</dt>
                  <dd>
                    {result.route === 'ccs' ? 'CCS / YunSwitch 代理' : '直接连接上游'} ·{' '}
                    {protocols[result.protocol]}
                  </dd>
                </div>
                <div>
                  <dt>原生协议完成</dt>
                  <dd>
                    {result.protocolStatus === 'completed'
                      ? '已确认'
                      : result.protocolStatus === 'failed'
                        ? '失败'
                        : '未确认'}
                  </dd>
                </div>
                {result.runner !== 'api' && (
                  <div>
                    <dt>CLI 本轮完成</dt>
                    <dd>
                      {result.clientStatus === 'completed'
                        ? '已确认'
                        : result.clientStatus === 'failed'
                          ? '失败'
                          : '未确认'}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>本工具发出请求</dt>
                  <dd>
                    {result.requestCount ?? 0} 次
                    {result.blockedRequests ? ` · 拦截 ${result.blockedRequests} 次后续请求` : ''}
                  </dd>
                </div>
                <div>
                  <dt>请求模型</dt>
                  <dd>{result.model}</dd>
                </div>
                <div>
                  <dt>服务端声明模型</dt>
                  <dd>{result.returnedModel ?? '未提供'}</dd>
                </div>
                <div>
                  <dt>总耗时</dt>
                  <dd>{(result.elapsedMs / 1000).toFixed(2)} 秒</dd>
                </div>
                <div>
                  <dt>首段文本</dt>
                  <dd>
                    {result.firstTextMs === undefined
                      ? '未收到'
                      : `${(result.firstTextMs / 1000).toFixed(2)} 秒`}
                  </dd>
                </div>
                <div>
                  <dt>输入 / 输出 token</dt>
                  <dd>
                    {result.inputTokens ?? '未提供'} / {result.outputTokens ?? '未提供'}
                  </dd>
                </div>
              </dl>
              <p className="helper">
                服务端声明的模型名不能证明底层模型身份。当前结果只覆盖这一次文本请求。
              </p>
              {result.route === 'ccs' && (
                <p className="helper">
                  协议状态指代理返回给客户端的协议；代理内部的路由、模型映射和上游重试以 CCS
                  配置及日志为准。
                </p>
              )}
            </>
          )}
          {text && (
            <pre tabIndex={0} aria-label="模型返回正文">
              {text}
            </pre>
          )}
        </section>
      </section>
    </>
  );
}
