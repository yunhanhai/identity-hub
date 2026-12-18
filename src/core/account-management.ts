import type { Account, Site } from './types.ts';
import { checkinUnavailable } from './checkin-method.ts';
import { chatflowsSite, isChatflowsSite } from './chatflows.ts';

export function renameAccount(account: Account, name: unknown): void {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 60)
    throw new Error('账号备注应为 1–60 字');
  account.name = name.trim();
}

export function archiveAccount(account: Account, archived: boolean, now = new Date()): void {
  if (archived) {
    account.archivedAt ??= now.toISOString();
    account.enabled = false;
  } else if (account.archivedAt) {
    delete account.archivedAt;
    account.enabled = false;
  }
}

export function nextAccountAction(
  account: Account,
  site: Site,
  windowOpen: boolean,
  profileOpen = windowOpen,
): string {
  if (account.archivedAt) return '恢复账号后核查登录状态，再按需启用签到。';
  if (isChatflowsSite(site)) return chatflowsSite.note;
  if (account.block === 'uncertain' && !account.needsBinding)
    return '先核实签到状态。若原站没有查询接口，需在身份窗口查看结果；自动重试保持暂停。';
  if (profileOpen && !windowOpen)
    return '同一浏览器身份的其他站点正在打开。请先关闭该身份的站点窗口，再核验或签到。';
  const unavailable = checkinUnavailable(account, site.kind);
  if (unavailable && !account.needsBinding) return unavailable;
  if (
    account.checkin?.method === 'refresh' &&
    !account.block &&
    account.enabled &&
    (account.remoteUserId || site.kind === 'manual')
  ) {
    return site.kind === 'new-api-session' && profileOpen
      ? '请先关闭该身份的站点窗口，再从工作台执行页面刷新。'
      : '可从工作台执行页面刷新。打开的本站账号页优先使用，关闭时使用已保存的站点入口。';
  }
  if (windowOpen)
    return site.kind === 'new-api-session'
      ? '在此窗口完成登录，关闭该身份的所有站点窗口后点击“核验并绑定账号”。'
      : '在此窗口完成登录，回工作台核验绑定。签到前请关闭该身份的所有站点窗口。';
  if (!account.remoteUserId || account.needsBinding)
    return '打开身份窗口完成登录，再点击“核验并绑定账号”。';
  if (account.block === 'identity')
    return '打开身份，切换回已绑定的账号后重新核验，不要新建重复绑定。';
  if (account.block === 'verification') return '打开身份完成网站验证，然后关闭窗口并核实签到状态。';
  if (account.block === 'unsupported')
    return '接口暂不兼容，可在独立身份窗口手动处理，并查看连接诊断。';
  if (account.block === 'login') return '在独立身份窗口重新登录，随后核验绑定。';
  if (!account.enabled) return '账号目前暂停；确认准备就绪后点击“恢复此账号”。';
  return '关闭身份窗口后，可在列表中选中此账号签到；当天已完成会自动跳过。';
}
