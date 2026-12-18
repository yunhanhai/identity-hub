import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Layers3,
  LayoutGrid,
  History,
  Settings2,
  ArrowUpRight,
  Check,
  Play,
  Search,
  ShieldCheck,
  ChevronRight,
  X,
  RefreshCw,
  Pause,
  CircleAlert,
  Clock3,
  FlaskConical,
  CheckCheck,
  Plus,
  Archive,
  Pencil,
  Stethoscope,
  UsersRound,
  Download,
  Upload,
} from 'lucide-react';
import { AddConnection } from './AddConnection';
import { CheckinSettings } from './CheckinSettings';
import { defaultCheckin } from '../core/checkin-method';
import { Profiles } from './Profiles';
import { RunHistory, statusLabels } from './RunHistory';
import { ManualCheckin } from './ManualCheckin';
import { UpdateSettings } from './UpdateSettings';
import { ModelTesting } from './ModelTesting';
import { BalanceOverview, balanceAmount } from './BalanceOverview';
import { balanceFreshness } from '../core/balances';
import { nextAccountAction } from '../core/account-management';
import { chatflowsSite, isChatflowsSite } from '../core/chatflows';
import { canRecordManualCheckin, canUndoSitePageCheckin, dayKey } from '../core/health';
import { allRealSites, inBatchScope } from '../core/batch-scope';
import {
  earliestDailyTime,
  validDailyTime,
  minSiteGapSeconds,
  maxSiteGapSeconds,
} from '../core/schedule-time';
import type {
  AccountView,
  BatchMode,
  CheckinSkip,
  Health,
  HistoryTarget,
  HubApi,
  Settings,
  SiteKind,
  Snapshot,
} from '../core/types';

declare global {
  interface Window {
    hub: HubApi;
  }
}
const labels: Record<Health, string> = {
  healthy: '正常',
  new: '待验证',
  recent: '近期失败',
  quarantined: '连续失败',
  blocked: '待处理',
  paused: '已暂停',
  archived: '已归档',
};
const phaseLabels: Record<string, string> = {
  healthy: '正常账号',
  new: '新账号',
  recent: '近期失败',
  quarantined: '连续失败',
};
const time = (value: string | null | undefined) =>
  value
    ? new Intl.DateTimeFormat('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date(value))
    : '暂无成功记录';
const abnormal = (a: AccountView) => ['recent', 'quarantined', 'blocked'].includes(a.health);
const blockLabels = {
  login: '需登录',
  identity: '登录账号不符',
  uncertain: '结果待核实',
  verification: '需完成网站验证',
  unsupported: '需手动处理',
};
const skipLabels: Record<CheckinSkip['reason'], string> = {
  archived: '已归档',
  paused: '已暂停',
  completed: '已签到',
  refreshed: '已刷新',
  uncertain: '结果待核实',
  login: '待登录或绑定',
  verification: '待网站验证',
  identity: '待切回账号',
  method: '签到方式待检查',
  cooldown: '冷却中',
  window: '身份窗口占用',
  'site-page': '需在原站签到',
  'manual-only': '仅手动签到',
  quarantined: '连续失败',
};
const needsUserAction = new Set<CheckinSkip['reason']>([
  'uncertain',
  'login',
  'verification',
  'identity',
  'method',
  'window',
  'site-page',
]);
const manualCheckSaved = '原站核实结果已保存。';
const sitePageCheckSaved = '已记录今日签到。';
const sitePageCheckUndone = '已撤回今日的手动标记。';
const bindingRequiresClosedWindow = (
  kind: SiteKind | undefined,
  profileOpen: boolean,
  accountOpen: boolean,
) => profileOpen && (!accountOpen || kind === 'new-api-session');
export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [section, setSection] = useState<
    'accounts' | 'profiles' | 'history' | 'settings' | 'models'
  >('accounts');
  const [historyTarget, setHistoryTarget] = useState<HistoryTarget | null>(null);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [detail, setDetail] = useState<string | null>(null);
  const [openManualCheck, setOpenManualCheck] = useState(false);
  const [notice, setNotice] = useState('');
  const [lastMarkedSitePage, setLastMarkedSitePage] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [balancesHidden, setBalancesHidden] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [siteId, setSiteId] = useState<string | null>(null);
  const [adding, setAdding] = useState<'site' | 'account' | null>(null);
  const [renameDraft, setRenameDraft] = useState<string | null>(null);
  const detailRef = useRef<HTMLDialogElement>(null);
  const detailTrigger = useRef<HTMLElement | null>(null);
  const detailHistoryRow = useRef<HTMLElement | null>(null);
  const detailError = useRef<HTMLDivElement>(null);
  const detailNotice = useRef<HTMLDivElement>(null);
  const manualCheckPicker = useRef<HTMLSelectElement>(null);
  const previewSummary = useRef<HTMLParagraphElement>(null);
  const accountTable = useRef<HTMLDivElement>(null);
  const rowActionFocus = useRef<HTMLButtonElement | null>(null);
  const feedbackVersion = useRef(0);
  const mainHeading = useRef<HTMLHeadingElement>(null);
  const accountLookup = (id: string) =>
    document.querySelector<HTMLButtonElement>(`[data-detail-id="${CSS.escape(id)}"]`);
  function clearFeedback() {
    feedbackVersion.current++;
    setError('');
    setNotice('');
  }
  function openDetail(id: string, review = false) {
    detailTrigger.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    detailHistoryRow.current =
      detailTrigger.current?.closest<HTMLElement>('[data-history-account]') ?? null;
    setRenameDraft(null);
    setOpenManualCheck(review);
    clearFeedback();
    setDetail(id);
  }
  function closeDetail() {
    setDetail(null);
    clearFeedback();
  }
  useLayoutEffect(() => {
    if (!detail) return;
    const dialog = detailRef.current!;
    const original = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    return () => {
      dialog.close();
      document.body.style.overflow = original;
      const trigger = detailTrigger.current;
      if (trigger?.isConnected && trigger !== document.body && !trigger.matches(':disabled')) {
        trigger.focus();
      } else {
        const row = detailHistoryRow.current;
        (row?.isConnected ? row : (accountLookup(detail) ?? mainHeading.current))?.focus();
      }
    };
  }, [detail]);
  useEffect(() => {
    if (detail && error) detailError.current?.focus();
  }, [detail, error]);
  useLayoutEffect(() => {
    if (openManualCheck && detail) manualCheckPicker.current?.focus();
  }, [detail, openManualCheck]);
  useLayoutEffect(() => {
    if (
      detail &&
      (notice === manualCheckSaved ||
        notice === sitePageCheckSaved ||
        notice === sitePageCheckUndone)
    )
      detailNotice.current?.focus();
  }, [detail, notice]);
  useLayoutEffect(() => {
    const target = rowActionFocus.current;
    if (!target || target.isConnected) return;
    if (document.activeElement === document.body) accountTable.current?.focus();
    rowActionFocus.current = null;
  });
  async function reload() {
    const next = await window.hub.snapshot();
    setSnapshot(next);
    setSiteId((previous) => previous ?? next.activeSiteId);
    return next;
  }
  useEffect(() => {
    if (!window.hub) {
      setError('请从桌面应用打开此工作台。');
      return;
    }
    void reload().catch((e) => setError(e.message));
    const off = window.hub.onChange(() => {
      void reload().catch((e) => setError(e.message));
    });
    const offHistory = window.hub.onOpenHistory((target) => {
      clearFeedback();
      setAdding(null);
      setDetail(null);
      setHistoryTarget(target);
      setSection('history');
      void reload().catch((e) => setError(e.message));
    });
    const timer = setInterval(() => {
      void reload().catch((e) => setError(e.message));
    }, 30000);
    return () => {
      off();
      offHistory();
      clearInterval(timer);
    };
  }, []);
  async function act<Result>(
    operation: () => Promise<Result>,
    message?: string,
    onError: (message: string) => void = setError,
  ) {
    const version = feedbackVersion.current;
    setPending(true);
    setError('');
    setNotice('');
    try {
      const result = await operation();
      await reload();
      if (version === feedbackVersion.current) {
        if (message) setNotice(message);
        return result;
      }
    } catch (e) {
      if (version !== feedbackVersion.current) return;
      onError(
        e instanceof Error
          ? e.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
          : String(e),
      );
    } finally {
      setPending(false);
    }
  }
  function actFromRow(
    button: HTMLButtonElement,
    operation: () => Promise<unknown>,
    message?: string,
  ) {
    const name = button.closest('tr')?.querySelector<HTMLButtonElement>('.account-name');
    if (name) {
      rowActionFocus.current = name;
      name.focus({ preventScroll: true });
    }
    void act(operation, message);
  }
  function sitePageCheckAction(account: AccountView) {
    if (account.archivedAt) return;
    if (account.today === 'success') {
      if (!canUndoSitePageCheckin(account, account.cycleKey)) return;
      return {
        label: '撤回今日标记',
        notice: sitePageCheckUndone,
        run: () => window.hub.undoSitePageCheckin(account.id, account.cycleKey),
      };
    }
    return {
      label: '标记今日已签到',
      notice: sitePageCheckSaved,
      run: async () => {
        await window.hub.recordManualCheckin(account.id, account.cycleKey, 'checked');
        setLastMarkedSitePage(account.id);
      },
    };
  }
  const busy = pending || snapshot?.busy;
  const allAccounts = snapshot?.accounts ?? [];
  const allSitesView = siteId === allRealSites;
  const sitesById = new Map(snapshot?.sites.map((site) => [site.id, site]));
  const activeSite = siteId ? sitesById.get(siteId) : undefined;
  const scopeSites = snapshot?.sites.filter((site) => siteId && inBatchScope(site, siteId)) ?? [];
  const scopeSiteIds = new Set(scopeSites.map((site) => site.id));
  const accounts = allAccounts.filter((a) => scopeSiteIds.has(a.siteId));
  const accountsById = new Map(allAccounts.map((a) => [a.id, a]));
  const markedSitePage = lastMarkedSitePage ? accountsById.get(lastMarkedSitePage) : undefined;
  const undoNoticeAction =
    notice === sitePageCheckSaved && markedSitePage && markedSitePage.today === 'success'
      ? sitePageCheckAction(markedSitePage)
      : undefined;
  const scopeAccountIds = new Set(accounts.map((a) => a.id));
  const profileNames = new Map(snapshot?.profiles.map((p) => [p.id, p.name]));
  const activeAccounts = accounts.filter((a) => !a.archivedAt);
  const hasExportAccounts = allAccounts.some((account) => {
    const site = sitesById.get(account.siteId);
    return site && site.kind !== 'demo';
  });
  const checkinSkips = snapshot?.checkinSkips ?? {};
  const methodNeedsChoice = (a: AccountView) => checkinSkips[a.id]?.reason === 'method';
  const needsAttention = (a: AccountView) => abnormal(a) || (a.enabled && methodNeedsChoice(a));
  const eligible = (a: AccountView) => !checkinSkips[a.id];
  const ready = activeAccounts.filter(eligible);
  const actionRequired = activeAccounts.filter((a) => {
    const reason = checkinSkips[a.id]?.reason;
    return reason && needsUserAction.has(reason);
  });
  const actionRequiredIds = new Set(actionRequired.map((a) => a.id));
  const healthy = ready.filter((a) => a.health === 'healthy');
  const relogin = ready.filter((a) => a.checkin?.method === 'relogin');
  const skippedCounts = new Map<CheckinSkip['reason'], number>();
  for (const a of activeAccounts) {
    const reason = checkinSkips[a.id]?.reason;
    if (reason) skippedCounts.set(reason, (skippedCounts.get(reason) ?? 0) + 1);
  }
  const previewFilter = filter.startsWith('skip:') || filter === 'relogin';
  const current = detail ? accountsById.get(detail) : undefined;
  const detailSite = current && sitesById.get(current.siteId);
  const detailSitePage = isChatflowsSite(detailSite);
  const detailSitePageAction = current && detailSitePage ? sitePageCheckAction(current) : undefined;
  const openAccountIds = new Set(snapshot?.openAccountIds);
  const openIdentityIds = new Set(snapshot?.openIdentityIds);
  const verifiableAccountIds = new Set(snapshot?.verifiableAccountIds);
  const currentWindowOpen = Boolean(current && openAccountIds.has(current.id));
  const currentProfileOpen = Boolean(current && openIdentityIds.has(current.identityId));
  const canVerifyCurrent = Boolean(
    !detailSitePage && current?.remoteUserId && verifiableAccountIds.has(current.id),
  );
  const needsManualCheck =
    current &&
    detailSite &&
    !detailSitePage &&
    snapshot &&
    canRecordManualCheckin(current, current.cycleKey, verifiableAccountIds.has(current.id));
  const latestBatch = snapshot?.batches.findLast(
    (b) =>
      b.scope === siteId ||
      ((!allSitesView || b.mode === 'selected') &&
        b.items.some((item) => scopeAccountIds.has(item.accountId))),
  );
  const latest = latestBatch
    ? {
        ...latestBatch,
        items: latestBatch.items.filter((item) => scopeAccountIds.has(item.accountId)),
      }
    : undefined;
  const batchIssues =
    latest?.items.filter((i) => ['failed', 'unknown', 'blocked'].includes(i.status)).length ?? 0;
  const allSkipped = latest?.items.every((i) => i.status === 'skipped');
  const runningItem = latest?.items.find((i) => i.status === 'running');
  const runningAccount = runningItem && accountsById.get(runningItem.accountId);
  const runningProfile =
    runningAccount && (profileNames.get(runningAccount.identityId) ?? runningAccount.name);
  const scheduleTime = settings?.runAt ?? snapshot?.settings.runAt ?? '';
  const currentScheduledBatch =
    snapshot &&
    latest?.mode === 'scheduled' &&
    dayKey(new Date(latest.createdAt)) === snapshot.today;
  const waitingToday =
    latest?.nextStartAt &&
    new Date(latest.nextStartAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' }) ===
      snapshot?.today;
  const refreshed = latest?.items.filter((i) => i.status === 'refreshed').length ?? 0;
  const visible = accounts.filter(
    (a) =>
      (filter === 'archived' ? Boolean(a.archivedAt) : !a.archivedAt) &&
      (filter === 'all' ||
        (filter === 'balance-known' && balanceFreshness(a) !== 'missing') ||
        (filter === 'balance-stale' && balanceFreshness(a) === 'stale') ||
        (filter === 'balance-missing' && balanceFreshness(a) === 'missing') ||
        (filter === 'ready' && eligible(a)) ||
        (filter === 'action-required' && actionRequiredIds.has(a.id)) ||
        (filter === 'abnormal' && needsAttention(a)) ||
        (filter === 'relogin' && eligible(a) && a.checkin?.method === 'relogin') ||
        filter === `skip:${checkinSkips[a.id]?.reason}` ||
        filter === a.health) &&
      `${a.name} ${a.remoteUserId} ${profileNames.get(a.identityId) ?? ''} ${sitesById.get(a.siteId)?.name ?? ''}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const visibleSelectable = visible.filter(eligible).map((a) => a.id);
  const selectAll =
    visibleSelectable.length > 0 && visibleSelectable.every((id) => selected.includes(id));
  const selectedEligible = selected.filter((id) => {
    const account = accountsById.get(id);
    return account && scopeAccountIds.has(id) && eligible(account);
  });
  const selectedRelogin = relogin.filter((a) => selectedEligible.includes(a.id)).length;
  const tabs = [
    { id: 'all', name: '全部账号', n: activeAccounts.length },
    { id: 'ready', name: '可签到', n: ready.length },
    { id: 'action-required', name: '待处理', n: actionRequired.length },
    { id: 'healthy', name: '正常', n: activeAccounts.filter((a) => a.health === 'healthy').length },
    { id: 'abnormal', name: '异常', n: activeAccounts.filter(needsAttention).length },
    { id: 'new', name: '待验证', n: activeAccounts.filter((a) => a.health === 'new').length },
    { id: 'paused', name: '已暂停', n: activeAccounts.filter((a) => a.health === 'paused').length },
    { id: 'archived', name: '已归档', n: accounts.filter((a) => a.archivedAt).length },
  ];
  if (filter === 'balance-known' || filter === 'balance-stale' || filter === 'balance-missing')
    tabs.push({
      id: filter,
      name:
        filter === 'balance-known'
          ? '余额有读数'
          : filter === 'balance-stale'
            ? '余额待刷新'
            : '余额无数据',
      n: visible.length,
    });
  const start = (mode: BatchMode) =>
    act(async () => {
      await window.hub.run(
        mode,
        mode === 'selected' ? selectedEligible : undefined,
        siteId ?? undefined,
      );
      setSelected([]);
    });
  async function exportAccounts() {
    const result = await act(() => window.hub.exportAccounts());
    if (result) setNotice(`已将 ${result.accountCount} 个账号导出为 ${result.fileName}。`);
  }
  async function updateApp(action: () => Promise<void>) {
    clearFeedback();
    try {
      await action();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
          : String(e),
      );
    }
  }
  async function importAccounts() {
    const result = await act(() => window.hub.importAccounts());
    if (!result) return;
    const { added, skipped, siteConflicts } = result;
    if (added) {
      setFilter('all');
      setSearch('');
      setSelected([]);
    }
    const counts = [
      added ? `已导入 ${added} 个账号` : '',
      skipped ? `跳过 ${skipped} 个已有账号` : '',
      siteConflicts ? `${siteConflicts} 个账号因本机站点配置不同而跳过` : '',
    ].filter(Boolean);
    setNotice(counts.length ? counts.join('。') + '。' : '此文件没有账号。');
  }
  function toggle(id: string) {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  }
  function selectPreviewFilter(next: string) {
    setFilter((previous) => (previous === next ? 'all' : next));
    setSearch('');
    setSelected([]);
  }
  function showAccountResults(
    next:
      'ready' | 'action-required' | 'all' | 'balance-known' | 'balance-stale' | 'balance-missing',
  ) {
    setFilter(next);
    setSearch('');
    setSelected([]);
    accountTable.current?.focus();
  }
  function selectSite(id: string) {
    setSection('accounts');
    setFilter('all');
    setSiteId(id);
    setSelected([]);
    setAdding(null);
    setDetail(null);
    setSearch('');
    clearFeedback();
  }

  const scheduledPaused = Boolean(snapshot?.scheduledPausedToday);
  const pausingSchedule =
    scheduledPaused &&
    snapshot?.batches.some((batch) => batch.mode === 'scheduled' && batch.status === 'running');
  const scheduleControlBusy = pending || (scheduledPaused && busy);
  const scheduleControl = snapshot && (
    <div className="schedule-info">
      <span role="status" aria-atomic="true">
        <Clock3 size={17} aria-hidden="true" />
        {snapshot.settings.scheduled
          ? pausingSchedule
            ? '正在暂停，等待当前签到结束'
            : scheduledPaused
              ? '今日计划已暂停'
              : `每日 ${snapshot.settings.runAt} 自动签到`
          : '定时签到未开启'}
      </span>
      {snapshot.settings.scheduled && (
        <button
          className="button small"
          type="button"
          aria-disabled={scheduleControlBusy || undefined}
          onClick={() => {
            if (!scheduleControlBusy)
              void act(
                () => window.hub.setScheduledPaused(!scheduledPaused, snapshot.today),
                undefined,
                (message) => {
                  setError(message);
                  void reload().catch(() => {});
                },
              );
          }}
        >
          {scheduledPaused ? '恢复今日计划' : '暂停今日计划'}
        </button>
      )}
    </div>
  );

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <Layers3 size={27} strokeWidth={1.8} />
          <span>Identity Hub</span>
        </div>
        <nav aria-label="主导航">
          <button
            className={section === 'accounts' ? 'nav-item active' : 'nav-item'}
            aria-current={section === 'accounts' ? 'page' : undefined}
            onClick={() => selectSite(allRealSites)}
          >
            <LayoutGrid size={19} />
            账号工作台
          </button>
          <button
            className={section === 'profiles' ? 'nav-item active' : 'nav-item'}
            aria-current={section === 'profiles' ? 'page' : undefined}
            onClick={() => {
              setSection('profiles');
              setAdding(null);
              clearFeedback();
            }}
          >
            <UsersRound size={19} />
            浏览器身份
          </button>
          <button
            className={section === 'history' ? 'nav-item active' : 'nav-item'}
            aria-current={section === 'history' ? 'page' : undefined}
            onClick={() => {
              clearFeedback();
              setHistoryTarget(null);
              setSection('history');
            }}
          >
            <History size={19} />
            执行记录<span>{snapshot?.batches.length ?? 0}</span>
          </button>
          <button
            className={section === 'models' ? 'nav-item active' : 'nav-item'}
            aria-current={section === 'models' ? 'page' : undefined}
            onClick={() => {
              setSection('models');
              setAdding(null);
              clearFeedback();
            }}
          >
            <FlaskConical size={19} />
            模型测试
          </button>
          <button
            className={section === 'settings' ? 'nav-item active' : 'nav-item'}
            aria-current={section === 'settings' ? 'page' : undefined}
            onClick={() => {
              setSection('settings');
              clearFeedback();
              setSettings(snapshot?.settings ?? null);
            }}
          >
            <Settings2 size={19} />
            签到设置
          </button>
        </nav>
        {section === 'accounts' && snapshot && (
          <label className="compact-site-picker">
            当前站点
            <select
              aria-label="当前站点"
              value={siteId ?? ''}
              onChange={(e) => {
                if (e.target.value === 'add') setAdding('site');
                else selectSite(e.target.value);
              }}
            >
              <option value={allRealSites}>全部站点</option>
              {snapshot.sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
              <option value="add">添加站点…</option>
            </select>
          </label>
        )}
        <div className="sidebar-site">
          <span className="section-label">我的站点</span>
          <button
            className={section === 'accounts' && allSitesView ? 'current-site' : ''}
            aria-label="全部站点"
            aria-current={section === 'accounts' && allSitesView ? 'page' : undefined}
            onClick={() => selectSite(allRealSites)}
          >
            <span className="site-symbol">
              <Layers3 size={16} />
            </span>
            <span>全部站点</span>
            <ChevronRight size={16} />
          </button>
          {snapshot?.sites.map((site) => (
            <button
              key={site.id}
              className={section === 'accounts' && siteId === site.id ? 'current-site' : ''}
              onClick={() => selectSite(site.id)}
            >
              <span className="site-symbol">{site.name.slice(0, 1)}</span>
              <span>
                {site.name}
                <small>
                  {allAccounts.filter((a) => a.siteId === site.id && !a.archivedAt).length} 个账号
                </small>
              </span>
              <ChevronRight size={16} />
            </button>
          ))}
          <button
            onClick={() => {
              setAdding('site');
              setSection('accounts');
            }}
          >
            <Plus size={17} />
            添加站点
          </button>
        </div>
        <div className="sidebar-foot">
          <ShieldCheck size={18} />
          <div>数据保存在本机{snapshot && <small>预览 {snapshot.appVersion}</small>}</div>
        </div>
      </aside>

      <main>
        <header className="topbar">
          <span>
            工作空间 <ChevronRight size={14} />{' '}
            {section === 'accounts'
              ? '账号工作台'
              : section === 'profiles'
                ? '浏览器身份'
                : section === 'history'
                  ? '执行记录'
                  : section === 'models'
                    ? '模型测试'
                    : '签到设置'}
          </span>
          <span className="local-indicator">
            <i />
            本地运行
          </span>
        </header>
        <div className="main-content">
          {section === 'accounts' && activeSite && (
            <div className="demo-notice">
              <FlaskConical size={18} />
              <span>
                <strong>
                  {activeSite?.kind === 'demo' ? '可运行的模拟环境' : '真实站点接入预览'}
                </strong>{' '}
                {activeSite?.kind === 'demo'
                  ? '体验身份隔离、分批签到与异常恢复；所有账号与历史记录均为模拟数据。'
                  : '首次使用请在独立身份窗口登录并核验绑定；需要网站验证时会保留处理入口。'}
              </span>
            </div>
          )}
          {error && !current && (
            <div className="message error" role="alert">
              <CircleAlert size={18} />
              <span>{error}</span>
              <button aria-label="关闭错误提示" onClick={() => setError('')}>
                <X size={16} />
              </button>
            </div>
          )}
          {notice && !current && (
            <div className="message success" role="status">
              <Check size={18} />
              <span>{notice}</span>
              {undoNoticeAction && (
                <button
                  type="button"
                  className="notice-action"
                  disabled={busy}
                  onClick={() => {
                    accountTable.current?.focus();
                    void act(undoNoticeAction.run, undoNoticeAction.notice);
                  }}
                >
                  撤回
                </button>
              )}
              <button aria-label="关闭提示" onClick={() => setNotice('')}>
                <X size={16} />
              </button>
            </div>
          )}
          {!snapshot ? (
            <div className="loading" role="status">
              {error ? '工作台尚未就绪' : '正在读取本地账号…'}
            </div>
          ) : (
            <>
              {section === 'profiles' && (
                <Profiles
                  snapshot={snapshot}
                  busy={Boolean(busy)}
                  reload={reload}
                  open={(a) => void act(() => window.hub.openIdentity(a.id))}
                  openProvider={(identityId, provider) =>
                    void act(() => window.hub.openProviderLogin(identityId, provider))
                  }
                  details={(a) => openDetail(a.id)}
                />
              )}
              {section === 'accounts' && (
                <>
                  <div className="page-heading">
                    <div>
                      <h1 ref={mainHeading} tabIndex={-1}>
                        账号工作台
                      </h1>
                      <p>先完成正常账号，再处理需要补签的账号。</p>
                    </div>
                    <span className="date-label">
                      {snapshot.today} <small>北京时间</small>
                    </span>
                  </div>
                  {adding && (
                    <AddConnection
                      key={`${adding}-${siteId}`}
                      mode={adding}
                      site={activeSite}
                      profiles={snapshot.profiles}
                      accounts={snapshot.accounts}
                      cancel={() => setAdding(null)}
                      done={async (id) => {
                        await reload();
                        if (adding === 'site') {
                          setSiteId(id);
                          setSelected([]);
                          setSearch('');
                          setFilter('all');
                        } else openDetail(id);
                        setAdding(null);
                      }}
                    />
                  )}
                  {(allSitesView || activeSite?.kind !== 'demo') && (
                    <BalanceOverview
                      sites={scopeSites}
                      accounts={accounts}
                      busy={Boolean(busy)}
                      profiles={snapshot.profiles}
                      progress={snapshot.balanceRefresh}
                      stop={() => window.hub.stopBalanceRefresh()}
                      hidden={balancesHidden}
                      setHidden={setBalancesHidden}
                      openAccount={openDetail}
                      filter={showAccountResults}
                      openSite={selectSite}
                      refresh={async (ids) => {
                        await act(async () => {
                          const result = await window.hub.refreshBalances(
                            ids ?? activeAccounts.map((a) => a.id),
                          );
                          setNotice(
                            `余额刷新：更新 ${result.updated} 个，失败 ${result.failed} 个，跳过 ${result.skipped} 个。${result.remaining ? ` 已停止，${result.remaining} 个尚未刷新。` : ''}`,
                          );
                        });
                      }}
                      saveUnit={async (id, unit) => {
                        await window.hub.setBalanceUnit(id, unit);
                        await reload();
                      }}
                    />
                  )}
                  <div className="overview-line">
                    <span>
                      <CheckCheck size={18} />
                      今日已完成 <b>{activeAccounts.filter((a) => a.today === 'success').length}</b>
                      <span className="muted">/ {activeAccounts.length}</span>
                    </span>
                    <button
                      type="button"
                      className="overview-filter"
                      aria-pressed={filter === 'action-required'}
                      aria-controls="checkin-accounts"
                      onClick={() => showAccountResults('action-required')}
                    >
                      <CircleAlert size={18} />
                      待处理 <b>{actionRequired.length}</b>
                    </button>
                    <button
                      type="button"
                      className="overview-filter"
                      aria-pressed={filter === 'ready'}
                      aria-controls="checkin-accounts"
                      onClick={() => showAccountResults('ready')}
                    >
                      可签到 <b>{ready.length}</b>
                    </button>
                    {scheduleControl}
                  </div>
                  <section className="work-panel" aria-label="账号列表">
                    <div className="action-bar">
                      <div>
                        <h2>{allSitesView ? '全部站点' : activeSite?.name}</h2>
                        <span>
                          {allSitesView
                            ? `${new Set(activeAccounts.map((a) => a.identityId)).size} 个身份 · ${new Set(activeAccounts.map((a) => a.siteId)).size} 个已关联站点 · ${activeAccounts.length} 个账号`
                            : isChatflowsSite(activeSite)
                              ? chatflowsSite.note
                              : activeSite?.note}
                        </span>
                      </div>
                      <div className="batch-buttons">
                        {activeSite && activeSite.kind !== 'demo' && (
                          <button
                            className="button secondary"
                            disabled={busy}
                            onClick={() => setAdding('account')}
                          >
                            <Plus size={16} />
                            添加账号
                          </button>
                        )}
                        <button
                          className="button secondary"
                          disabled={busy || !ready.length}
                          onClick={() => void start('all')}
                        >
                          <Layers3 size={16} />
                          {allSitesView ? '一键签到所有身份' : '签到全部'}
                          <span className="button-note">按身份依次执行</span>
                        </button>
                        <button
                          className="button primary"
                          disabled={busy || !healthy.length}
                          onClick={() => void start('healthy')}
                        >
                          <Play size={16} />
                          仅签到正常账号 <span>{healthy.length}</span>
                        </button>
                      </div>
                    </div>
                    {activeAccounts.length > 0 && (
                      <section
                        className="checkin-preview"
                        aria-label="全部签到预览"
                        id="checkin-preview"
                      >
                        <p role="status" aria-atomic="true" ref={previewSummary} tabIndex={-1}>
                          全部签到 · <strong>可执行 {ready.length} 个</strong> · 跳过{' '}
                          {activeAccounts.length - ready.length} 个
                        </p>
                        <div
                          className="checkin-preview-filters"
                          role="group"
                          aria-label="按签到预览筛选账号"
                        >
                          {relogin.length > 0 && (
                            <button
                              type="button"
                              aria-pressed={filter === 'relogin'}
                              aria-controls="checkin-accounts"
                              onClick={() => selectPreviewFilter('relogin')}
                            >
                              将退出并重新登录 {relogin.length} 个
                            </button>
                          )}
                          {[...skippedCounts].map(([reason, count]) => (
                            <button
                              type="button"
                              key={reason}
                              aria-pressed={filter === `skip:${reason}`}
                              aria-controls="checkin-accounts"
                              onClick={() => selectPreviewFilter(`skip:${reason}`)}
                            >
                              {skipLabels[reason]} {count} 个
                            </button>
                          ))}
                          {previewFilter && (
                            <button
                              type="button"
                              aria-controls="checkin-accounts"
                              onClick={() => {
                                selectPreviewFilter(filter);
                                previewSummary.current?.focus();
                              }}
                            >
                              清除预览筛选
                            </button>
                          )}
                        </div>
                      </section>
                    )}
                    {latest && (
                      <div
                        className={`batch-progress ${latest.status === 'running' ? 'is-running' : batchIssues || latest.status === 'interrupted' ? 'needs-review' : ''}`}
                      >
                        <div role="status" aria-atomic="true">
                          <span className="progress-dot" />
                          <strong>
                            {latest.status === 'running'
                              ? latest.nextStartAt
                                ? waitingToday
                                  ? `同站间隔中，最早北京时间 ${new Date(latest.nextStartAt).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })} 继续`
                                  : '同站等待时间已超过今天的签到时段'
                                : latest.mode === 'all' && runningProfile
                                  ? `正在处理「${runningProfile}」· ${sitesById.get(runningAccount!.siteId)?.name}`
                                  : `正在处理${phaseLabels[latest.phase ?? 'healthy']}`
                              : latest.status === 'done'
                                ? batchIssues
                                  ? '本批次有账号需要处理'
                                  : allSkipped
                                    ? '本批次没有可执行的签到'
                                    : '本次批量签到已结束'
                                : currentScheduledBatch &&
                                    latest.items.some((i) => i.status === 'queued')
                                  ? scheduledPaused
                                    ? '本次定时签到等待手动恢复'
                                    : '本次定时计划已暂停，等待恢复'
                                  : '上次任务已中断，请查看执行记录'}
                          </strong>
                          <span>
                            {
                              latest.items.filter((i) => ['success', 'already'].includes(i.status))
                                .length
                            }{' '}
                            已完成 · {batchIssues} 需处理 ·{' '}
                            {
                              latest.items.filter((i) => ['skipped', 'deferred'].includes(i.status))
                                .length
                            }{' '}
                            跳过或延期
                            {refreshed > 0 && ` · ${refreshed} 已刷新待确认`}
                          </span>
                        </div>
                        <button
                          disabled={busy || !ready.length}
                          aria-controls="checkin-accounts"
                          onClick={() => showAccountResults('ready')}
                        >
                          查看可签到（{ready.length}）<ChevronRight size={15} />
                        </button>
                      </div>
                    )}
                    <div className="filter-bar">
                      <div className="filter-tabs" role="group" aria-label="账号状态筛选">
                        {tabs.map((tab) => (
                          <button
                            aria-pressed={filter === tab.id}
                            className={filter === tab.id ? 'selected' : ''}
                            key={tab.id}
                            onClick={() => {
                              setFilter(tab.id);
                              setSelected([]);
                            }}
                          >
                            {tab.name}
                            <span>{tab.n}</span>
                          </button>
                        ))}
                      </div>
                      <label className="search">
                        <Search size={16} />
                        <input
                          aria-label={allSitesView ? '搜索站点、身份或账号' : '搜索账号或身份'}
                          placeholder={allSitesView ? '搜索站点、身份或账号' : '搜索账号或身份'}
                          value={search}
                          onChange={(e) => {
                            setSearch(e.target.value);
                            setSelected([]);
                          }}
                        />
                      </label>
                    </div>
                    <div
                      className="account-table"
                      id="checkin-accounts"
                      ref={accountTable}
                      role="region"
                      aria-label="签到账号筛选结果"
                      tabIndex={-1}
                    >
                      <table aria-label="账号签到状态">
                        <thead>
                          <tr>
                            <th scope="col" className="check-cell">
                              <input
                                type="checkbox"
                                aria-label="选择当前列表可签到账号"
                                checked={selectAll}
                                ref={(el) => {
                                  if (el)
                                    el.indeterminate =
                                      !selectAll &&
                                      visibleSelectable.some((id) => selected.includes(id));
                                }}
                                disabled={busy || !visibleSelectable.length}
                                onChange={() => setSelected(selectAll ? [] : visibleSelectable)}
                              />
                              <span className="compact-label" aria-hidden="true">
                                全选可签到账号
                              </span>
                            </th>
                            <th scope="col">
                              {allSitesView ? '账号 / 站点 / 身份' : '账号 / 身份'}
                            </th>
                            <th scope="col">历史状态</th>
                            <th scope="col">今日结果</th>
                            <th scope="col">最近成功</th>
                            <th scope="col" className="row-actions-heading">
                              操作
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {visible.map((a, index) => {
                            const item = latest?.items.find((i) => i.accountId === a.id);
                            const skip = checkinSkips[a.id];
                            const site = sitesById.get(a.siteId);
                            const sitePage = isChatflowsSite(site);
                            const markAction = sitePage ? sitePageCheckAction(a) : undefined;
                            const reason = skip?.reason;
                            const nameId = `account-name-${a.id}`;
                            const profileOpen = openIdentityIds.has(a.identityId);
                            const canVerify = verifiableAccountIds.has(a.id);
                            const loginRecovery =
                              reason === 'login' ||
                              reason === 'identity' ||
                              reason === 'verification';
                            const bind =
                              loginRecovery &&
                              site &&
                              site.kind !== 'demo' &&
                              site.kind !== 'manual';
                            const verify =
                              a.remoteUserId &&
                              canVerify &&
                              (reason === 'uncertain' ||
                                reason === 'refreshed' ||
                                (loginRecovery && site?.kind === 'demo'));
                            const manualCheck =
                              reason === 'uncertain' &&
                              canRecordManualCheckin(a, a.cycleKey, canVerify);
                            const accountOpen = openAccountIds.has(a.id);
                            const bindNeedsClosedWindow = bindingRequiresClosedWindow(
                              site?.kind,
                              profileOpen,
                              accountOpen,
                            );
                            const readyAction =
                              a.checkin?.method === 'relogin'
                                ? '退出本站并重登签到'
                                : a.checkin?.method === 'refresh'
                                  ? '刷新此账号页面'
                                  : a.today === 'failed' || a.todayManualCheck === 'unchecked'
                                    ? '补签此账号'
                                    : '签到此账号';
                            const live =
                              latest?.status === 'running' &&
                              item &&
                              ['queued', 'running'].includes(item.status)
                                ? statusLabels[item.status]
                                : null;
                            return (
                              <tr
                                key={a.id}
                                data-account={a.id}
                                className={selected.includes(a.id) ? 'checked-row' : ''}
                              >
                                <td className="check-cell">
                                  <input
                                    type="checkbox"
                                    aria-label={`选择${a.name}`}
                                    disabled={busy || !eligible(a)}
                                    checked={selected.includes(a.id)}
                                    onChange={() => toggle(a.id)}
                                  />
                                </td>
                                <td>
                                  <button className="account-name" onClick={() => openDetail(a.id)}>
                                    <span className={`avatar tone-${index % 4}`}>
                                      {a.name.slice(0, 1)}
                                    </span>
                                    <span>
                                      <strong id={nameId}>{a.name}</strong>
                                      <small>
                                        {allSitesView && `${sitesById.get(a.siteId)?.name} · `}
                                        {profileNames.get(a.identityId) ?? '模拟身份'} ·{' '}
                                        {sitePage
                                          ? '原站签到'
                                          : a.needsBinding
                                            ? '待核验绑定'
                                            : a.remoteUserId || '尚未绑定'}
                                        {a.manualOnly ? ' · 仅手动' : ''}
                                      </small>
                                    </span>
                                  </button>
                                </td>
                                <td>
                                  <span className="compact-label" aria-hidden="true">
                                    历史状态
                                  </span>
                                  <span className={`badge ${a.health}`}>{labels[a.health]}</span>
                                  <small className="cell-note">
                                    {sitePage
                                      ? '请在原站查看签到状态'
                                      : a.block
                                        ? blockLabels[a.block]
                                        : a.enabled && methodNeedsChoice(a)
                                          ? '请选择可用的签到方式'
                                          : a.successStreak
                                            ? `连续成功 ${a.successStreak} 天`
                                            : a.failureStreak
                                              ? `连续失败 ${a.failureStreak} 天`
                                              : a.health === 'new'
                                                ? '等待首次签到'
                                                : '查看详情处理'}
                                  </small>
                                </td>
                                <td>
                                  <span className="compact-label" aria-hidden="true">
                                    今日结果
                                  </span>
                                  <span className={`today ${a.today}`}>
                                    {sitePage && a.today !== 'success'
                                      ? '在原站查看'
                                      : (live ??
                                        {
                                          pending: '待签到',
                                          success:
                                            a.todayManualCheck === 'checked'
                                              ? sitePage
                                                ? '已签到（手动标记）'
                                                : '已签到（人工核实）'
                                              : '已签到',
                                          failed: '失败',
                                          refreshed: '已刷新，签到未确认',
                                          unknown: '待核实',
                                        }[a.today])}
                                  </span>
                                  {!live && a.todayManualCheck === 'unchecked' && (
                                    <small className="cell-note">人工核实为未签到</small>
                                  )}
                                  {a.retryAt && new Date(a.retryAt).getTime() > Date.now() && (
                                    <small className="cell-note">冷却至 {time(a.retryAt)}</small>
                                  )}
                                  {!live &&
                                    skip &&
                                    !['completed', 'refreshed', 'archived', 'cooldown'].includes(
                                      skip.reason,
                                    ) && (
                                      <small className="cell-note checkin-skip-note">
                                        {skip.message}
                                      </small>
                                    )}
                                  {!live && !skip && a.checkin?.method === 'relogin' && (
                                    <small className="cell-note checkin-skip-note">
                                      执行时将退出并重新登录
                                    </small>
                                  )}
                                  {!live &&
                                    ((bind && bindNeedsClosedWindow) ||
                                      (verify && profileOpen)) && (
                                      <small className="cell-note">
                                        请先关闭此身份的窗口，再核验。
                                      </small>
                                    )}
                                  {!live && a.today === 'failed' && (
                                    <small className="cell-note failure-reason">
                                      {item?.status === 'failed'
                                        ? item.message
                                        : '打开详情查看处理建议'}
                                    </small>
                                  )}
                                </td>
                                <td className="last-success">
                                  <span className="compact-label" aria-hidden="true">
                                    最近成功
                                  </span>
                                  {time(a.lastSuccessAt)}
                                </td>
                                <td>
                                  <div className="row-actions">
                                    {!skip && (
                                      <button
                                        type="button"
                                        className="row-next-action"
                                        aria-describedby={nameId}
                                        disabled={busy}
                                        onClick={(event) =>
                                          actFromRow(event.currentTarget, () =>
                                            window.hub.run('selected', [a.id], a.siteId),
                                          )
                                        }
                                      >
                                        {readyAction}
                                      </button>
                                    )}
                                    <button
                                      disabled={busy || Boolean(a.archivedAt)}
                                      className={sitePage ? 'row-next-action' : undefined}
                                      onClick={() =>
                                        void act(
                                          () => window.hub.openIdentity(a.id),
                                          sitePage
                                            ? chatflowsSite.note
                                            : '独立身份窗口已打开；操作完成后关闭窗口并核实状态。',
                                        )
                                      }
                                    >
                                      {accountOpen
                                        ? '返回身份窗口'
                                        : sitePage
                                          ? '打开签到页'
                                          : reason === 'login'
                                            ? a.remoteUserId && !a.needsBinding
                                              ? '重新登录'
                                              : '登录站点'
                                            : '打开身份'}
                                      <ArrowUpRight size={14} />
                                    </button>
                                    {markAction && (
                                      <button
                                        type="button"
                                        aria-describedby={nameId}
                                        disabled={busy}
                                        onClick={(event) =>
                                          actFromRow(
                                            event.currentTarget,
                                            markAction.run,
                                            markAction.notice,
                                          )
                                        }
                                      >
                                        {markAction.label}
                                      </button>
                                    )}
                                    {bind && (
                                      <button
                                        type="button"
                                        className="row-next-action"
                                        aria-describedby={nameId}
                                        disabled={busy || bindNeedsClosedWindow}
                                        onClick={(event) =>
                                          actFromRow(
                                            event.currentTarget,
                                            () => window.hub.bindAccount(a.id),
                                            '账号身份已核验并绑定。',
                                          )
                                        }
                                      >
                                        核验并绑定账号
                                      </button>
                                    )}
                                    {verify && (
                                      <button
                                        type="button"
                                        className="row-next-action"
                                        aria-describedby={nameId}
                                        disabled={busy || profileOpen}
                                        onClick={(event) =>
                                          actFromRow(event.currentTarget, () =>
                                            window.hub.verify(a.id),
                                          )
                                        }
                                      >
                                        核实签到状态
                                      </button>
                                    )}
                                    {manualCheck && (
                                      <button
                                        type="button"
                                        className="row-next-action"
                                        aria-describedby={nameId}
                                        disabled={busy}
                                        onClick={() => openDetail(a.id, true)}
                                      >
                                        记录原站核实结果
                                      </button>
                                    )}
                                    <button
                                      aria-label={`${a.name}详情`}
                                      data-detail-id={a.id}
                                      onClick={() => openDetail(a.id)}
                                    >
                                      <span className="compact-label" aria-hidden="true">
                                        账号详情
                                      </span>
                                      <ChevronRight size={18} />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {!visible.length && (
                      <div className="empty">
                        <Search size={28} />
                        <h3>
                          {accounts.length
                            ? '没有符合条件的账号'
                            : allSitesView
                              ? '还没有关联站点的账号'
                              : '这个站点还没有账号'}
                        </h3>
                        <p>
                          {accounts.length
                            ? '更换筛选条件，或清除搜索内容。'
                            : allSitesView
                              ? '在浏览器身份里关联第一个站点账号，登录并核验后即可签到。'
                              : '添加账号时，选择登录这个站点要使用的浏览器身份。'}
                        </p>
                        <button
                          className="button secondary"
                          onClick={() => {
                            setFilter('all');
                            setSearch('');
                            if (!accounts.length) {
                              if (allSitesView) setSection('profiles');
                              else if (activeSite?.kind !== 'demo') setAdding('account');
                            }
                          }}
                        >
                          {accounts.length
                            ? '显示全部账号'
                            : allSitesView
                              ? '前往浏览器身份'
                              : '添加第一个账号'}
                        </button>
                      </div>
                    )}
                    <div className="table-footer">
                      <span>
                        {selectedEligible.length
                          ? `已选 ${selectedEligible.length} 个可签到账号`
                          : `显示 ${visible.length} 个账号 · 连续失败 ${snapshot.settings.failureThreshold} 个周期后自动归类`}
                        {selectedRelogin > 0 && ` · ${selectedRelogin} 个将退出并重新登录`}
                      </span>
                      <button
                        className="button small"
                        disabled={busy || !selectedEligible.length}
                        onClick={() => void start('selected')}
                      >
                        <RefreshCw size={14} />
                        签到选中账号（{selectedEligible.length}）
                      </button>
                    </div>
                  </section>
                  <div className="footnote">
                    <ShieldCheck size={16} />
                    <span>
                      已签到账号自动跳过。登录失效或结果待核实的账号可在「待处理」中查看。
                    </span>
                  </div>
                  {allSitesView && (
                    <div className="account-transfer">
                      <div
                        className="account-transfer-actions"
                        role="group"
                        aria-label="账号导入导出"
                      >
                        <button
                          type="button"
                          className="button secondary"
                          aria-describedby="account-transfer-note"
                          aria-disabled={Boolean(busy || !hasExportAccounts)}
                          onClick={() => {
                            if (!busy && hasExportAccounts) void exportAccounts();
                          }}
                        >
                          <Download size={15} aria-hidden="true" /> 导出全部账号
                        </button>
                        <button
                          type="button"
                          className="button secondary"
                          aria-describedby="account-transfer-note"
                          aria-disabled={Boolean(busy)}
                          onClick={() => {
                            if (!busy) void importAccounts();
                          }}
                        >
                          <Upload size={15} aria-hidden="true" /> 导入账号
                        </button>
                      </div>
                      <p id="account-transfer-note">
                        JSON 保存账号、身份关联和签到记录。换设备后请在对应身份重新登录。
                      </p>
                    </div>
                  )}
                </>
              )}

              <div hidden={section !== 'models'}>
                <ModelTesting snapshot={snapshot} />
              </div>
              {section === 'history' && (
                <RunHistory
                  snapshot={snapshot}
                  target={historyTarget}
                  focusTarget={setHistoryTarget}
                  busy={Boolean(busy)}
                  heading={mainHeading}
                  details={openDetail}
                  showAccounts={() => setSection('accounts')}
                  act={act}
                  time={time}
                />
              )}

              {section === 'settings' && (
                <>
                  <div className="page-heading">
                    <div>
                      <h1>签到设置</h1>
                      <p>让正常任务持续运行，把需要处理的账号留给你。</p>
                    </div>
                  </div>
                  <section className="work-panel settings-panel">
                    <h2>自动签到</h2>
                    <p>
                      应用或托盘运行时，到设定时间开始签到。同站上一个身份完成后随机等待{' '}
                      {minSiteGapSeconds / 60}–{maxSiteGapSeconds / 60}{' '}
                      分钟，再处理下一个身份。站点要求更长冷却时按站点时间等待。
                    </p>
                    {scheduleControl}
                    <label className="setting-toggle">
                      <span>
                        关闭窗口后留在托盘
                        <small>
                          {snapshot.trayAvailable
                            ? '点击托盘图标返回工作台；右键菜单可彻底退出。'
                            : '当前系统托盘不可用，关闭窗口将退出应用。'}
                        </small>
                      </span>
                      <input
                        type="checkbox"
                        disabled={!snapshot.trayAvailable}
                        checked={(settings ?? snapshot.settings).closeToTray ?? true}
                        onChange={(e) =>
                          setSettings({
                            ...(settings ?? snapshot.settings),
                            closeToTray: e.target.checked,
                          })
                        }
                      />
                    </label>
                    <label className="setting-toggle">
                      <span>
                        启用每日签到
                        <small>正常账号优先。标记为仅手动、连续失败或仍待核验的账号会跳过。</small>
                      </span>
                      <input
                        type="checkbox"
                        checked={(settings ?? snapshot.settings).scheduled}
                        onChange={(e) =>
                          setSettings({
                            ...(settings ?? snapshot.settings),
                            scheduled: e.target.checked,
                          })
                        }
                      />
                    </label>
                    <label className="setting-toggle">
                      <span>
                        提醒处理定时签到异常
                        <small>
                          {snapshot.trayAlertsAvailable
                            ? 'Windows 托盘消息只显示账号数量。点击消息可查看对应的执行记录。'
                            : '当前环境不支持 Windows 托盘消息。'}
                        </small>
                      </span>
                      <input
                        type="checkbox"
                        disabled={!snapshot.trayAlertsAvailable}
                        checked={(settings ?? snapshot.settings).scheduledAlerts ?? true}
                        onChange={(e) =>
                          setSettings({
                            ...(settings ?? snapshot.settings),
                            scheduledAlerts: e.target.checked,
                          })
                        }
                      />
                    </label>
                    <label className="setting-field">
                      执行时间（北京时间）
                      <input
                        type="time"
                        min={earliestDailyTime}
                        max="23:59"
                        required
                        aria-invalid={!validDailyTime(scheduleTime) || undefined}
                        aria-describedby="daily-time-hint"
                        value={scheduleTime}
                        onChange={(e) =>
                          setSettings({ ...(settings ?? snapshot.settings), runAt: e.target.value })
                        }
                      />
                    </label>
                    <p
                      className="helper"
                      id="daily-time-hint"
                      role={!validDailyTime(scheduleTime) ? 'alert' : undefined}
                    >
                      请选择北京时间 12:00 至 23:59。当天恢复就绪的账号会加入原定时计划。
                    </p>
                    <label className="setting-field">
                      连续失败归类门槛
                      <select
                        value={(settings ?? snapshot.settings).failureThreshold}
                        onChange={(e) =>
                          setSettings({
                            ...(settings ?? snapshot.settings),
                            failureThreshold: Number(e.target.value),
                          })
                        }
                      >
                        {[2, 3, 4, 5, 6, 7].map((n) => (
                          <option key={n} value={n}>
                            {n} 个签到周期
                          </option>
                        ))}
                      </select>
                    </label>
                    <p className="helper">
                      同一天多次失败只记一个周期。未执行、站点冷却和未知结果不累计为明确失败。
                    </p>
                    <button
                      className="button primary"
                      disabled={busy || !validDailyTime(scheduleTime)}
                      onClick={() =>
                        void act(
                          () => window.hub.settings(settings ?? snapshot.settings),
                          '签到设置已保存',
                        )
                      }
                    >
                      保存设置
                    </button>
                  </section>
                  <UpdateSettings
                    version={snapshot.appVersion}
                    update={snapshot.update}
                    busy={Boolean(busy)}
                    check={() => void updateApp(() => window.hub.checkForAppUpdate())}
                    download={() => void updateApp(() => window.hub.downloadAppUpdate())}
                    install={() => void updateApp(() => window.hub.installAppUpdate())}
                  />
                </>
              )}
            </>
          )}
        </div>
      </main>
      {current && (
        <dialog
          ref={detailRef}
          className="detail-panel"
          role="dialog"
          aria-modal="true"
          aria-labelledby="detail-title"
          onCancel={(e) => {
            e.preventDefault();
            closeDetail();
          }}
          onClick={(e) => {
            if (
              e.target === e.currentTarget &&
              e.clientX < e.currentTarget.getBoundingClientRect().left
            )
              closeDetail();
          }}
        >
          <div className="detail-heading">
            <h2 id="detail-title">{current.name}</h2>
            <button
              className="icon-button"
              aria-label="关闭账号详情"
              onClick={closeDetail}
              autoFocus
            >
              <X size={20} />
            </button>
          </div>
          <span className={`badge ${current.health}`}>{labels[current.health]}</span>
          {renameDraft === null ? (
            <button
              className="text-button"
              disabled={busy}
              onClick={() => setRenameDraft(current.name)}
            >
              <Pencil size={14} />
              修改账号备注
            </button>
          ) : (
            <form
              className="rename-form"
              onSubmit={(event) => {
                event.preventDefault();
                void act(async () => {
                  await window.hub.renameAccount(current.id, renameDraft);
                  setRenameDraft(null);
                });
              }}
            >
              <label>
                账号备注
                <input
                  aria-label="修改账号备注"
                  autoFocus
                  value={renameDraft}
                  required
                  maxLength={60}
                  onChange={(e) => setRenameDraft(e.target.value)}
                />
              </label>
              <div>
                <button className="button small" disabled={busy} type="submit">
                  保存备注
                </button>
                <button
                  className="button small"
                  disabled={busy}
                  type="button"
                  onClick={() => setRenameDraft(null)}
                >
                  取消修改
                </button>
              </div>
            </form>
          )}
          <dl>
            <div>
              <dt>站点</dt>
              <dd>{detailSite?.name}</dd>
            </div>
            <div>
              <dt>浏览器身份</dt>
              <dd>{profileNames.get(current.identityId) ?? '模拟身份'}</dd>
            </div>
            <div>
              <dt>站点用户 ID</dt>
              <dd>
                {detailSitePage ? '使用当前浏览器身份登录' : current.remoteUserId || '尚未核验绑定'}
                {!detailSitePage && current.needsBinding && current.remoteUserId && '（待核验）'}
              </dd>
            </div>
            <div>
              <dt>最近成功</dt>
              <dd>{time(current.lastSuccessAt)}</dd>
            </div>
          </dl>
          {typeof current.quota === 'number' && (
            <p className="helper">
              站点剩余额度：
              {balancesHidden
                ? '••••••'
                : detailSite?.balanceUnit
                  ? `${balanceAmount(current.quota / detailSite.balanceUnit.quotaPerUnit, detailSite.balanceUnit.currency)} ${detailSite.balanceUnit.currency}`
                  : `${balanceAmount(current.quota)} quota（原始单位）`}
              {current.balanceUpdatedAt && (
                <small className="cell-note">读取于 {time(current.balanceUpdatedAt)}</small>
              )}
            </p>
          )}
          {current.balanceRefresh && (
            <p className="helper">
              余额读取：{current.balanceRefresh.message}（{time(current.balanceRefresh.at)}）
            </p>
          )}
          {current.siteId !== 'local-demo' && (
            <label className="setting-field">
              登录方式
              <select
                value={current.loginMethod ?? 'manual'}
                disabled={busy}
                onChange={(e) =>
                  void act(() =>
                    window.hub.setLoginMethod(
                      current.id,
                      e.target.value as 'manual' | 'linuxdo' | 'github',
                    ),
                  )
                }
              >
                <option value="manual">账号密码 / 手动</option>
                <option value="linuxdo">Linux DO</option>
                <option value="github">GitHub</option>
              </select>
            </label>
          )}
          {detailSite && detailSite.kind !== 'demo' && (
            <CheckinSettings
              site={detailSite}
              login={current.loginMethod ?? 'manual'}
              value={current.checkin ?? defaultCheckin}
              manualOnly={Boolean(current.manualOnly)}
              disabled={Boolean(busy || current.archivedAt)}
              change={(next) =>
                void act(() => window.hub.setCheckin(current.id, next), '签到方式已保存。')
              }
              changeManualOnly={(value) =>
                void act(() => window.hub.setManualOnly(current.id, value), '定时签到设置已保存。')
              }
            />
          )}
          {!detailSitePage && current.message !== error && (
            <div className="detail-message">
              <CircleAlert size={18} />
              <p>{current.message}</p>
            </div>
          )}
          {detailSite && !detailSitePage && (
            <p className="helper next-action">
              {needsManualCheck
                ? '请先在身份窗口核对原站，再记录本周期的签到状态。'
                : nextAccountAction(current, detailSite, currentWindowOpen, currentProfileOpen)}
            </p>
          )}
          {error && (
            <div className="message error" role="alert" tabIndex={-1} ref={detailError}>
              {error}
            </div>
          )}
          {notice && (
            <div className="message success" role="status" tabIndex={-1} ref={detailNotice}>
              <Check size={16} />
              {notice}
            </div>
          )}
          <div className="detail-buttons">
            {current.siteId !== 'local-demo' &&
              !detailSitePage &&
              detailSite?.kind !== 'manual' && (
                <button
                  className="button secondary"
                  disabled={
                    busy ||
                    Boolean(current.archivedAt) ||
                    bindingRequiresClosedWindow(
                      detailSite?.kind,
                      currentProfileOpen,
                      currentWindowOpen,
                    )
                  }
                  onClick={() =>
                    void act(() => window.hub.bindAccount(current.id), '账号身份已核验并绑定。')
                  }
                >
                  核验并绑定账号
                </button>
              )}
            <button
              className="button primary"
              disabled={busy || Boolean(current.archivedAt)}
              onClick={() => void act(() => window.hub.openIdentity(current.id))}
            >
              {detailSitePage ? '打开签到页' : '打开身份 / 重新登录'}
              <ArrowUpRight size={15} />
            </button>
            {detailSitePageAction && (
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => void act(detailSitePageAction.run, detailSitePageAction.notice)}
              >
                {detailSitePageAction.label}
              </button>
            )}
            {canVerifyCurrent && (
              <button
                className="button secondary"
                disabled={busy || currentProfileOpen || Boolean(current.archivedAt)}
                onClick={() => void act(() => window.hub.verify(current.id))}
              >
                核实签到状态
              </button>
            )}
            <button
              className="button secondary"
              disabled={busy || Boolean(current.archivedAt)}
              onClick={() => void act(() => window.hub.setEnabled(current.id, !current.enabled))}
            >
              <Pause size={15} />
              {current.enabled ? '暂停此账号' : '恢复此账号'}
            </button>
          </div>
          {needsManualCheck && detailSite && (
            <ManualCheckin
              key={`${current.id}/${current.cycleKey}`}
              cycleKey={current.cycleKey}
              siteName={detailSite.name}
              disabled={Boolean(busy)}
              openInitially={openManualCheck}
              pickerRef={manualCheckPicker}
              save={(result) =>
                void act(
                  () =>
                    window.hub
                      .recordManualCheckin(current.id, current.cycleKey, result)
                      .catch(async (error) => {
                        await reload().catch(() => {});
                        throw error;
                      }),
                  manualCheckSaved,
                )
              }
            />
          )}
          {!current.archivedAt && !detailSitePage && (
            <section className="account-diagnostics">
              <h3>连接诊断</h3>
              <p>只检查连接和当前会话，不提交签到，也不解除待核实状态。</p>
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => void act(() => window.hub.diagnoseAccount(current.id))}
              >
                <Stethoscope size={15} />
                运行连接诊断
              </button>
              {current.diagnostic && (
                <div className="diagnostic-results" role="status">
                  <small>检查于 {time(current.diagnostic.checkedAt)}</small>
                  <ul>
                    {current.diagnostic.checks.map((check) => (
                      <li key={check.label}>
                        <strong>
                          <span className={`diagnostic-status ${check.status}`}>
                            {
                              { ok: '通过', warning: '待处理', error: '异常', info: '说明' }[
                                check.status
                              ]
                            }
                          </span>
                          {check.label}
                        </strong>
                        <p>{check.detail}</p>
                      </li>
                    ))}
                  </ul>
                  <p>{current.diagnostic.nextAction}</p>
                </div>
              )}
            </section>
          )}
          <section className="account-archive">
            <h3>{current.archivedAt ? '恢复归档账号' : '暂时不再使用'}</h3>
            <p>
              {current.archivedAt
                ? '恢复后保持暂停，原有登录环境、记录和异常状态都会保留。'
                : '归档会退出日常列表与签到队列，保留登录环境和历史，不删除文件。'}
            </p>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() =>
                void act(() => window.hub.archiveAccount(current.id, !current.archivedAt))
              }
            >
              <Archive size={15} />
              {current.archivedAt ? '恢复账号（保持暂停）' : '归档此账号'}
            </button>
          </section>
          {current.siteId === 'local-demo' && !current.archivedAt && (
            <section className="simulation">
              <h3>
                <FlaskConical size={16} />
                模拟故障与恢复
              </h3>
              <p>仅改变本地模拟站点的响应，方便验证异常处理。</p>
              <button
                className="button secondary"
                disabled={busy}
                onClick={() =>
                  void act(
                    () => window.hub.setBehavior(current.id, 'success'),
                    '模拟响应已恢复正常；核实后可补签。',
                  )
                }
              >
                将模拟响应恢复正常
              </button>
              <button
                className="text-button"
                disabled={busy}
                onClick={() => void act(() => window.hub.expire(current.id))}
              >
                模拟登录过期
              </button>
              <button
                className="text-button"
                disabled={busy}
                onClick={() =>
                  void act(
                    () => window.hub.setBehavior(current.id, 'uncertain'),
                    '下次提交将模拟结果不明，请随后核实状态。',
                  )
                }
              >
                模拟提交后结果不明
              </button>
            </section>
          )}
        </dialog>
      )}
    </div>
  );
}
