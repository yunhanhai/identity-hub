import type { Account, CheckinPreference, SiteKind } from './types.ts';

export const defaultCheckin: Readonly<CheckinPreference> = { method: 'api', refreshCount: 3 };
export const refreshIntervalSeconds = 10;
export const checkinLabels = {
  api: '接口自动签到',
  relogin: '退出后重新登录',
  refresh: '间隔刷新页面',
};

export function checkinUnavailable(
  account: Pick<Account, 'checkin' | 'loginMethod'>,
  kind?: SiteKind,
): string | null {
  const method = account.checkin?.method ?? 'api';
  if (method === 'relogin' && kind !== 'agentrouter') return '此站点尚未适配重新登录签到';
  if (method === 'relogin' && !['github', 'linuxdo'].includes(account.loginMethod ?? 'manual'))
    return '重新登录签到需要在账号详情选择 GitHub 或 Linux DO 并完成首次登录';
  if (method === 'api' && kind === 'agentrouter')
    return '本站通过重新登录签到，请在账号详情选择签到方式';
  if (method === 'api' && kind === 'manual')
    return '此站点需在身份窗口手动签到，或选择间隔刷新页面';
  return null;
}

export function validateCheckin(preference: CheckinPreference, kind: SiteKind): CheckinPreference {
  if (
    !preference ||
    typeof preference.method !== 'string' ||
    !Object.hasOwn(checkinLabels, preference.method) ||
    ![3, 4, 5].includes(preference.refreshCount)
  )
    throw new Error('请选择有效的签到方式和 3 至 5 次的刷新次数');
  if (kind === 'demo' || (preference.method === 'relogin' && kind !== 'agentrouter'))
    throw new Error('此站点不支持所选签到方式');
  return { method: preference.method, refreshCount: preference.refreshCount };
}

export function setCheckinPreference(
  a: Account,
  kind: SiteKind,
  preference: CheckinPreference,
): void {
  if (a.archivedAt) throw new Error('请先恢复已归档账号');
  const next = validateCheckin(preference, kind);
  const previous = a.checkin?.method ?? 'api';
  a.checkin = next;
  if (previous === next.method) return;
  const browserOnly = kind === 'manual' && next.method === 'refresh';
  if (
    (a.block === 'unsupported' && (a.remoteUserId || browserOnly)) ||
    (browserOnly && a.block === 'login')
  ) {
    a.block = null;
    a.message = '签到方式已更新';
  }
}
