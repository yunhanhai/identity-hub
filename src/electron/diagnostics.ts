import type { Account, DiagnosticReport, Site } from '../core/types.ts';
import { nextAccountAction } from '../core/account-management.ts';
import { readFailure, userInfo } from '../core/provider-contracts.ts';
import type { Session } from 'electron';
import { SiteSession } from './browser-transport.ts';

export async function diagnoseConnection(
  account: Account,
  site: Site,
  session: Session,
  windowOpen: boolean,
  accountWindowOpen = windowOpen,
): Promise<DiagnosticReport> {
  const report: DiagnosticReport = {
    checkedAt: new Date().toISOString(),
    checks: [
      {
        label: '账号绑定',
        status: account.remoteUserId ? 'ok' : 'warning',
        detail: account.remoteUserId
          ? '已保存服务端用户绑定，仍需用当前会话核验。'
          : '尚未绑定；请先在独立身份窗口登录。',
      },
      {
        label: '身份窗口',
        status: windowOpen ? 'warning' : 'ok',
        detail: windowOpen
          ? '窗口正在使用，本次不在后台访问该会话。'
          : '身份窗口已关闭，可以独立检查。',
      },
    ],
    nextAction: nextAccountAction(account, site, accountWindowOpen, windowOpen),
  };
  if (windowOpen) return report;
  const page = new SiteSession(site, session);
  try {
    await page.load(
      site.kind === 'demo'
        ? `/?account=${encodeURIComponent(account.remoteUserId)}`
        : '/api/status',
    );
    const response = await page.request(site.kind === 'demo' ? '/api/self' : '/api/status');
    const problem = readFailure(response);
    report.checks.push({
      label: '站点连接',
      status: problem ? 'warning' : response.status === 200 && response.data ? 'ok' : 'warning',
      detail:
        problem?.message ??
        (response.status === 200 && response.data
          ? '站点返回了结构化响应。'
          : '站点响应暂不能识别，请在网页检查。'),
    });
    if (problem) {
      report.nextAction =
        account.block === 'uncertain'
          ? report.nextAction
          : problem.block
            ? nextAccountAction({ ...account, block: problem.block }, site, false)
            : '稍后重新运行连接诊断；如仍失败，在身份窗口检查网站状态。';
      return report;
    }
    if (site.kind === 'new-api-session') {
      report.checks.push({
        label: '登录会话',
        status: 'info',
        detail: '此站点需要续期才能核验。诊断不会续期；关闭窗口后执行“核验并绑定账号”。',
      });
      return report;
    }
    if (site.kind === 'manual') {
      report.checks.push({
        label: '账号接口',
        status: 'info',
        detail: '当前站点只管理浏览器环境，未配置账号协议。',
      });
      return report;
    }
    const self =
      site.kind === 'demo'
        ? response
        : await page.request('/api/user/self', 'GET', account.remoteUserId || undefined);
    const selfIssue = readFailure(self);
    if (selfIssue) {
      report.checks.push({ label: '登录会话', status: 'warning', detail: selfIssue.message });
      if (account.block !== 'uncertain' && selfIssue.block)
        report.nextAction = nextAccountAction({ ...account, block: selfIssue.block }, site, false);
      return report;
    }
    const user =
      site.kind === 'demo' && self.data && typeof self.data === 'object' && 'id' in self.data
        ? { id: String(self.data.id) }
        : userInfo(self.data);
    report.checks.push({
      label: '登录会话',
      status: !user
        ? 'warning'
        : account.remoteUserId && user.id !== account.remoteUserId
          ? 'error'
          : 'ok',
      detail: !user
        ? '无法识别账号响应，请登录后核验绑定。'
        : account.remoteUserId && user.id !== account.remoteUserId
          ? '当前登录身份与绑定不一致，请切换回对应账号。'
          : account.remoteUserId
            ? '当前会话返回的用户 ID 与绑定一致。'
            : '已读取当前会话，请点击核验并绑定账号。',
    });
    if (
      user &&
      account.remoteUserId &&
      user.id !== account.remoteUserId &&
      account.block !== 'uncertain'
    )
      report.nextAction = nextAccountAction({ ...account, block: 'identity' }, site, false);
  } catch {
    report.checks.push({
      label: '站点连接',
      status: 'error',
      detail: '页面或请求未能完成。请打开身份检查网络、登录和网站验证。',
    });
    if (account.block !== 'uncertain')
      report.nextAction = '打开身份窗口检查网络和网站验证；连接恢复后再核实账号。';
  } finally {
    page.close();
  }
  return report;
}
