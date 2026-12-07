import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ChevronDown, History } from 'lucide-react';
import { allRealSites } from '../core/batch-scope';
import { itemNeedsReview } from '../core/batch-review';
import { canRecordManualCheckin } from '../core/health';
import type {
  AccountView,
  BatchItem,
  CheckinSkip,
  HistoryTarget,
  ItemStatus,
  Snapshot,
} from '../core/types';

export const statusLabels: Record<ItemStatus, string> = {
  queued: '等待中',
  running: '执行中',
  success: '签到成功',
  already: '已签到',
  refreshed: '已刷新，签到未确认',
  failed: '签到失败',
  blocked: '待处理',
  deferred: '已延期',
  unknown: '待核实',
  skipped: '已跳过',
};

type Act = <Result>(
  operation: () => Promise<Result>,
  message?: string,
  onError?: (message: string) => void,
) => Promise<Result | undefined>;
type FormatTime = (value: string | null | undefined) => string;

export function RunHistory({
  snapshot,
  target,
  focusTarget,
  busy,
  heading,
  details,
  showAccounts,
  act,
  time,
}: {
  snapshot: Snapshot;
  target: HistoryTarget | null;
  focusTarget: (target: HistoryTarget) => void;
  busy: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  details: (id: string, review?: boolean) => void;
  showAccounts: () => void;
  act: Act;
  time: FormatTime;
}) {
  const [initialBatchId] = useState(() => snapshot.batches.at(-1)?.id);
  const [activeRecovery, setActiveRecovery] = useState<string | null>(null);
  const panel = useRef<HTMLElement>(null);
  const targetBatch = target && snapshot.batches.find((batch) => batch.id === target.batchId);
  const targetBatchPresent = Boolean(targetBatch);
  const targetRowPresent = Boolean(
    targetBatch && targetBatch.items.some((item) => item.accountId === target.accountId),
  );

  useLayoutEffect(() => {
    if (!target) return;
    const batch = panel.current?.querySelector<HTMLDetailsElement>(
      `[data-history-batch="${CSS.escape(target.batchId)}"]`,
    );
    if (batch) batch.open = true;
    const row = batch?.querySelector<HTMLElement>(
      `[data-history-account="${CSS.escape(target.accountId)}"]`,
    );
    (row ?? batch?.querySelector('summary') ?? heading.current)?.focus();
  }, [target, targetBatchPresent, targetRowPresent, heading]);

  const accounts = new Map(snapshot.accounts.map((account) => [account.id, account]));
  const sites = new Map(snapshot.sites.map((site) => [site.id, site.name]));
  const profiles = new Map(snapshot.profiles.map((profile) => [profile.id, profile.name]));
  const verifiable = new Set(snapshot.verifiableAccountIds);
  const openIdentities = new Set(snapshot.openIdentityIds);

  return (
    <>
      <div className="page-heading">
        <h1 ref={heading} tabIndex={-1}>
          执行记录
        </h1>
      </div>
      <section ref={panel} className="work-panel history-panel" aria-label="签到批次">
        {!snapshot.batches.length ? (
          <div className="empty">
            <History size={32} />
            <h3>还没有执行记录</h3>
            <p>回到账号工作台，完成账号登录绑定后再签到。</p>
            <button className="button primary" onClick={showAccounts}>
              前往账号工作台
            </button>
          </div>
        ) : (
          snapshot.batches.toReversed().map((batch) => (
            <details
              key={batch.id}
              data-history-batch={batch.id}
              open={batch.id === initialBatchId}
            >
              <summary>
                <span>
                  <strong>
                    {
                      {
                        all: '全部账号',
                        healthy: '仅正常账号',
                        selected: '选中账号',
                        scheduled: '定时签到',
                      }[batch.mode]
                    }
                  </strong>
                  <small>
                    {batch.scope === allRealSites
                      ? '全部站点'
                      : (sites.get(batch.scope) ?? '多个站点')}{' '}
                    · {time(batch.createdAt)} · {batch.items.length} 个账号
                  </small>
                </span>
                <span className="history-summary-state">
                  {{ running: '执行中', done: '已结束', interrupted: '已中断' }[batch.status]}
                  <ChevronDown size={17} aria-hidden="true" />
                </span>
              </summary>
              {batch.items.length > 0 && (
                <ul className="history-items">
                  {batch.items.map((item) => {
                    const account = accounts.get(item.accountId);
                    const rowKey = `${batch.id}/${item.accountId}`;
                    return (
                      <HistoryRow
                        key={item.accountId}
                        item={item}
                        account={account}
                        siteName={account && sites.get(account.siteId)}
                        profileName={account && (profiles.get(account.identityId) ?? '模拟身份')}
                        skip={snapshot.checkinSkips[item.accountId]}
                        verifiable={verifiable.has(item.accountId)}
                        profileOpen={!!account && openIdentities.has(account.identityId)}
                        busy={busy}
                        targeted={
                          target?.batchId === batch.id && target.accountId === item.accountId
                        }
                        announce={activeRecovery === rowKey}
                        act={(operation, message, onError) => {
                          setActiveRecovery(rowKey);
                          return act(operation, message, onError);
                        }}
                        focusTarget={focusTarget}
                        details={(review) => details(item.accountId, review)}
                        time={time}
                      />
                    );
                  })}
                </ul>
              )}
            </details>
          ))
        )}
      </section>
    </>
  );
}

function HistoryRow({
  item,
  account,
  siteName,
  profileName,
  skip,
  verifiable,
  profileOpen,
  busy,
  targeted,
  announce,
  act,
  focusTarget,
  details,
  time,
}: {
  item: BatchItem;
  account?: AccountView;
  siteName?: string;
  profileName?: string;
  skip?: CheckinSkip;
  verifiable: boolean;
  profileOpen: boolean;
  busy: boolean;
  targeted: boolean;
  announce: boolean;
  act: Act;
  focusTarget: (target: HistoryTarget) => void;
  details: (review?: boolean) => void;
  time: FormatTime;
}) {
  const titleId = useId();
  const row = useRef<HTMLLIElement>(null);
  const [error, setError] = useState('');
  const review =
    itemNeedsReview(item) || item.status === 'refreshed' || item.skipReason === 'refreshed';
  const reason = skip?.reason;
  const resolved = reason === 'completed';
  const inactive = reason === 'archived' || reason === 'paused';
  const uncertain = reason === 'uncertain';
  const refreshed = reason === 'refreshed';
  const needsLogin = reason === 'login' || reason === 'identity' || reason === 'verification';
  const canReadStatus = Boolean(account?.remoteUserId) && verifiable;
  const manualCheck = account && canRecordManualCheckin(account, account.cycleKey, verifiable);
  const open = needsLogin || uncertain || refreshed;
  const verify = (needsLogin || uncertain || refreshed) && canReadStatus;

  let current = skip?.message ?? '本周期可补签';
  if (!account) current = '找不到原账号';
  else if (resolved)
    current = account.todayManualCheck === 'checked' ? '本周期已签到（人工核实）' : '本周期已签到';
  else if (refreshed) current = '本周期已刷新，签到待确认';
  else if (uncertain && manualCheck) current = '请在本站查看签到结果，再记录核实结果';
  else if (!skip && account.checkin?.method === 'refresh') current = '本周期可刷新页面';
  else if (reason === 'cooldown' && account.retryAt)
    current = `站点冷却至 ${time(account.retryAt)}`;
  else if (!skip && account.todayManualCheck === 'unchecked') current = '人工核实为未签到，可补签';

  const hint =
    verify && profileOpen
      ? '关闭此身份的所有站点窗口后可核实。'
      : !reason && account?.checkin?.method === 'relogin'
        ? '本次补签将退出本站后重新登录。'
        : announce &&
            account &&
            !resolved &&
            account.message !== item.message &&
            account.message !== current
          ? account.message
          : null;

  function recover<Result>(operation: () => Promise<Result>) {
    row.current?.focus({ preventScroll: true });
    setError('');
    return act(operation, undefined, setError);
  }

  return (
    <li
      ref={row}
      className="history-row"
      data-history-account={item.accountId}
      aria-labelledby={titleId}
      tabIndex={-1}
    >
      <div className="history-account">
        <strong id={titleId}>{account?.name ?? '未知账号'}</strong>
        {account && (
          <small className="cell-note">{[siteName, profileName].filter(Boolean).join(' · ')}</small>
        )}
      </div>
      <span className={`history-result ${item.status}`} role={targeted ? 'status' : undefined}>
        {statusLabels[item.status]}
      </span>
      <p className="history-message">{item.message}</p>
      {review && (
        <div className="history-recovery">
          <p role={announce ? 'status' : undefined}>
            <strong>当前</strong> {current}
            {hint && <small>{hint}</small>}
          </p>
          {announce && error && (
            <p className="history-error" role="alert">
              {error}
            </p>
          )}
          {account && !resolved && (
            <div className="history-actions">
              {!inactive && open && (
                <button
                  className="button small"
                  disabled={busy}
                  aria-describedby={titleId}
                  onClick={() => void recover(() => window.hub.openIdentity(account.id))}
                >
                  打开身份
                </button>
              )}
              {!inactive && verify && (
                <button
                  className="button small"
                  disabled={busy || profileOpen}
                  aria-describedby={titleId}
                  onClick={() => void recover(() => window.hub.verify(account.id))}
                >
                  核实签到状态
                </button>
              )}
              {!skip && (
                <button
                  className="button small"
                  disabled={busy}
                  aria-describedby={titleId}
                  onClick={async () => {
                    const id = await recover(() =>
                      window.hub.run('selected', [account.id], account.siteId),
                    );
                    if (id) focusTarget({ batchId: id, accountId: account.id });
                  }}
                >
                  {account.checkin?.method === 'refresh' ? '刷新此账号页面' : '补签此账号'}
                </button>
              )}
              {manualCheck && (
                <button
                  className="button small"
                  onClick={() => details(true)}
                  aria-describedby={titleId}
                >
                  记录原站核实结果
                </button>
              )}
              {!manualCheck && (
                <button
                  className="button small"
                  onClick={() => details()}
                  aria-label={`${account.name}详情`}
                >
                  账号详情
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
}
