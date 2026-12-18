import { useState } from 'react';
import { ArrowUpRight, ChevronDown, Eye, EyeOff, RefreshCw, Wallet } from 'lucide-react';
import { balanceFreshness, balanceOverview, formatBalance } from '../core/balances';
import type {
  Account,
  BalanceRefreshProgress,
  BalanceUnit,
  BrowserProfile,
  Site,
} from '../core/types';

const date = (value?: string) =>
  value
    ? new Intl.DateTimeFormat('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(value))
    : '尚未读取';
export const balanceAmount = formatBalance;

function UnitSettings({
  site,
  disabled,
  save,
}: {
  site: Site;
  disabled: boolean;
  save: (siteId: string, unit: BalanceUnit | null) => Promise<void>;
}) {
  const [currency, setCurrency] = useState(site.balanceUnit?.currency ?? 'USD');
  const [ratio, setRatio] = useState(site.balanceUnit ? String(site.balanceUnit.quotaPerUnit) : '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  async function apply(unit: BalanceUnit | null) {
    setPending(true);
    setError('');
    setNotice('');
    try {
      await save(site.id, unit);
      setNotice(unit ? '换算设置已保存。' : '已恢复原始 quota 显示。');
    } catch (e) {
      setError(e instanceof Error ? e.message : '换算设置未能保存。');
    } finally {
      setPending(false);
    }
  }
  return (
    <details className="balance-unit-settings">
      <summary>额度单位设置</summary>
      <p>
        按该站点公布的规则填写每 1 USD 或 CNY 对应多少
        quota。未确认比例时保留原始额度；不同币种不互相换算。
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void apply({ currency, quotaPerUnit: Number(ratio) });
        }}
      >
        <label>
          币种
          <select
            aria-label={`${site.name}余额币种`}
            value={currency}
            disabled={disabled || pending}
            onChange={(e) => {
              setCurrency(e.target.value as 'USD' | 'CNY');
              setNotice('');
            }}
          >
            <option value="USD">USD</option>
            <option value="CNY">CNY</option>
          </select>
        </label>
        <label>
          每 1 单位对应 quota
          <input
            aria-label={`${site.name}换算比例`}
            type="number"
            min="0.000000001"
            max="1000000000000000"
            step="any"
            required
            placeholder="填写站点公布的比例"
            value={ratio}
            disabled={disabled || pending}
            onChange={(e) => {
              setRatio(e.target.value);
              setNotice('');
            }}
          />
        </label>
        <button type="submit" className="button small" disabled={disabled || pending || !ratio}>
          保存换算
        </button>
        {site.balanceUnit && (
          <button
            type="button"
            className="text-button"
            disabled={disabled || pending}
            onClick={() => void apply(null)}
          >
            恢复原始额度
          </button>
        )}
      </form>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}

export function BalanceOverview({
  sites,
  accounts,
  busy,
  refresh,
  saveUnit,
  filter,
  openSite,
  openAccount,
  profiles,
  progress,
  stop,
  hidden,
  setHidden,
}: {
  sites: Site[];
  accounts: Account[];
  busy: boolean;
  refresh: (ids?: string[]) => Promise<void>;
  saveUnit: (siteId: string, unit: BalanceUnit | null) => Promise<void>;
  filter: (next: 'balance-known' | 'balance-stale' | 'balance-missing') => void;
  openSite: (id: string) => void;
  openAccount: (id: string) => void;
  profiles: BrowserProfile[];
  progress?: BalanceRefreshProgress;
  stop: () => Promise<void>;
  hidden: boolean;
  setHidden: (hidden: boolean) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [stopError, setStopError] = useState('');
  const portfolio = balanceOverview(sites, accounts);
  const pending = portfolio.stale + portfolio.missing;
  const current = accounts.find((a) => a.id === progress?.currentAccountId);
  return (
    <section className="work-panel balance-overview" aria-label="余额总览">
      <div className="balance-heading">
        <h2>
          <Wallet size={18} aria-hidden="true" />
          余额总览
        </h2>
        <div>
          <button
            type="button"
            className="text-button"
            aria-pressed={hidden}
            onClick={() => setHidden(!hidden)}
          >
            {hidden ? (
              <Eye size={15} aria-hidden="true" />
            ) : (
              <EyeOff size={15} aria-hidden="true" />
            )}
            {hidden ? '显示余额' : '隐藏余额'}
          </button>
          {!progress && (
            <button
              type="button"
              className="button secondary small"
              disabled={busy || !portfolio.accounts}
              onClick={() => void refresh()}
            >
              <RefreshCw size={15} aria-hidden="true" />
              刷新余额
            </button>
          )}
          {progress && (
            <button
              type="button"
              className="button secondary small"
              disabled={progress.stopping}
              onClick={() => {
                setStopError('');
                void stop().catch(() => setStopError('停止请求未能送达，请重试。'));
              }}
            >
              {progress.stopping ? '等待当前账号完成…' : '停止后续刷新'}
            </button>
          )}
        </div>
      </div>
      {progress && (
        <p className="balance-refresh-progress" role="status" aria-atomic="true">
          {progress.stopping ? '已请求停止。' : '正在刷新余额。'} 已完成 {progress.completed} /{' '}
          {progress.total} 个账号。
          {current ? `当前：${current.name}。` : ''}{' '}
          {progress.stopping ? '当前读取结束后停止，不再访问后续账号。' : ''}
        </p>
      )}
      {stopError && progress && (
        <p className="field-error" role="alert">
          {stopError}
        </p>
      )}
      <div className="balance-summary">
        <div className="balance-reading">
          <span>最后已知余额</span>
          <div className="balance-values">
            {hidden ? (
              <strong>••••••</strong>
            ) : portfolio.totals.length ? (
              portfolio.totals.map((total) => (
                <strong key={total.currency}>
                  {balanceAmount(total.amount, total.currency)}
                  <small>{total.currency}</small>
                </strong>
              ))
            ) : (
              <strong>{portfolio.known ? '按站点查看额度' : '暂无余额数据'}</strong>
            )}
          </div>
          <p>
            {portfolio.totals.length
              ? `已换算 ${portfolio.converted} / ${portfolio.accounts} 个账号`
              : portfolio.known
                ? '尚未配置币种换算，原始 quota 在明细中分站展示。'
                : '登录并核验绑定后，点击“刷新余额”读取。'}
          </p>
          <p>最早读数：{date(portfolio.oldestAt)} · 本地缓存，非实时余额</p>
        </div>
        <div className="balance-coverage" role="group" aria-label="按余额状态筛选">
          <button type="button" onClick={() => filter('balance-known')}>
            <span>有读数</span>
            <strong>
              {portfolio.known}
              <small> / {portfolio.accounts}</small>
            </strong>
          </button>
          <button type="button" onClick={() => filter('balance-stale')}>
            <span>待刷新</span>
            <strong>{portfolio.stale}</strong>
          </button>
          <button type="button" onClick={() => filter('balance-missing')}>
            <span>无数据</span>
            <strong>{portfolio.missing}</strong>
          </button>
        </div>
      </div>
      <div className="balance-foot">
        <p>
          {pending
            ? `${pending} 个账号待更新。`
            : portfolio.accounts
              ? '当前读数均在 15 分钟内。'
              : '真实账号与模拟账号分开统计。'}{' '}
          刷新失败保留原值；不会用余额变化推断签到或收入。
          需要续期的站点会更新当前身份会话，不提交签到。
        </p>
        <button
          type="button"
          className="text-button"
          aria-expanded={expanded}
          aria-controls="balance-site-details"
          onClick={() => setExpanded(!expanded)}
        >
          {portfolio.sites} 个站点 <ChevronDown size={15} aria-hidden="true" />
          {expanded ? '收起明细' : '查看明细'}
        </button>
      </div>
      {expanded && (
        <div id="balance-site-details" className="balance-sites">
          {!portfolio.rows.length ? (
            <p className="helper">
              尚未关联真实站点账号。可从左侧站点添加账号，或在“浏览器身份”关联站点。
            </p>
          ) : (
            portfolio.rows.map((row) => (
              <div className="balance-site" key={row.site.id}>
                <div className="balance-site-reading">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => openSite(row.site.id)}
                  >
                    {row.site.name}
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </button>
                  <span>
                    {row.accounts} 个账号 · {row.known} 个有读数
                    {row.stale ? ` · ${row.stale} 个待刷新` : ''}
                    {row.missing ? ` · ${row.missing} 个无数据` : ''}
                  </span>
                </div>
                <div className="balance-site-amount">
                  <strong>
                    {hidden
                      ? '••••••'
                      : row.amount === undefined
                        ? '未读取'
                        : balanceAmount(row.amount, row.unit?.currency)}
                  </strong>
                  <small>{row.unit?.currency ?? '本站原始 quota'}</small>
                </div>
                <span className="balance-site-time">
                  {row.oldestAt ? `最早 ${date(row.oldestAt)}` : '暂无有效读数'}
                </span>
                <details className="balance-account-details">
                  <summary>按账号查看余额与刷新结果</summary>
                  <ul aria-label={`${row.site.name}账号余额明细`}>
                    {accounts
                      .filter((a) => a.siteId === row.site.id && !a.archivedAt)
                      .map((a) => {
                        const freshness = balanceFreshness(a);
                        const readable = freshness !== 'missing';
                        const canRefresh =
                          row.site.kind !== 'manual' && Boolean(a.remoteUserId) && !a.needsBinding;
                        return (
                          <li key={a.id}>
                            <div className="balance-account-name">
                              <button
                                type="button"
                                className="text-button"
                                aria-label={`查看${a.name}账号详情`}
                                onClick={() => openAccount(a.id)}
                              >
                                {a.name}
                                <ArrowUpRight size={14} aria-hidden="true" />
                              </button>
                              <small>
                                {profiles.find((p) => p.id === a.identityId)?.name ?? '独立身份'} ·{' '}
                                {freshness === 'fresh'
                                  ? '已读取'
                                  : freshness === 'stale'
                                    ? '待刷新'
                                    : '无数据'}
                              </small>
                            </div>
                            <div className="balance-account-value">
                              <strong>
                                {hidden
                                  ? '••••••'
                                  : !readable
                                    ? '未读取'
                                    : balanceAmount(
                                        a.quota! / (row.unit?.quotaPerUnit ?? 1),
                                        row.unit?.currency,
                                      )}
                              </strong>
                              <small>
                                {row.unit?.currency ?? '本站原始 quota'}
                                {readable ? ` · ${date(a.balanceUpdatedAt)}` : ''}
                              </small>
                            </div>
                            <p className="balance-account-message">
                              {a.balanceRefresh?.message ??
                                (a.needsBinding || !a.remoteUserId
                                  ? '请先登录并核验绑定账号。'
                                  : row.site.kind === 'manual'
                                    ? '本站余额接口尚未适配，请在原站查看。'
                                    : '可读取当前账号余额。')}
                            </p>
                            {canRefresh && (
                              <button
                                type="button"
                                className="button small"
                                disabled={busy}
                                aria-label={`刷新${a.name}余额`}
                                onClick={() => void refresh([a.id])}
                              >
                                刷新此账号
                              </button>
                            )}
                          </li>
                        );
                      })}
                  </ul>
                </details>
                <UnitSettings site={row.site} disabled={busy} save={saveUnit} />
              </div>
            ))
          )}
          <p className="helper">
            币种及比例由你按原站规则设置；不同站点未确认含义的 quota
            不合并。暂停账号仍在资产范围，归档账号不计入。
          </p>
          <p className="helper">今日收入、消耗与 Token 尚未接入，不能从余额差额可靠推算。</p>
        </div>
      )}
    </section>
  );
}
