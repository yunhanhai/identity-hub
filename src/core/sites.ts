import { randomUUID } from 'node:crypto';
import { defaultDailyTime, validDailyTime } from './schedule-time.ts';
import { defaultCheckin, validateCheckin } from './checkin-method.ts';
import { chatflowsSite, isChatflowsSite } from './chatflows.ts';
import type { Account, AccountInput, BrowserProfile, Site, SiteInput, State } from './types.ts';

export const suggestedSites: Site[] = [
  {
    id: 'anyrouter',
    name: 'AnyRouter',
    origin: 'https://anyrouter.top',
    entryPath: '/console',
    kind: 'anyrouter',
    timezone: 'Asia/Shanghai',
    note: '独立签到接口；可能需要先在身份窗口完成网站验证。',
  },
  {
    id: 'air-outer',
    name: 'Air Outer · AgentRouter',
    origin: 'https://ps.air-outer.com',
    entryPath: '/console/log',
    kind: 'agentrouter',
    timezone: 'Asia/Shanghai',
    note: '本站支持退出后重新登录签到，在账号详情选择此方式即可启用。',
  },
  {
    id: 'superapi',
    name: 'SuperAPI',
    origin: 'https://superapi.buzz',
    entryPath: '/dashboard/models',
    kind: 'new-api-session',
    timezone: 'Asia/Shanghai',
    note: '使用浏览器续期会话；登录后关闭身份窗口，再核验绑定。验证页面需人工处理。',
  },
  chatflowsSite,
];
export const demoDefinition: Site = {
  id: 'local-demo',
  name: '本地模拟站点',
  origin: 'http://127.0.0.1:48763',
  entryPath: '/',
  kind: 'demo',
  timezone: 'Asia/Shanghai',
  note: '所有账号与历史均为模拟数据。',
};
export const presetProfileNames = ['普通', '财务', '工作'];

export function createProfile(state: State, name: string): BrowserProfile {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 60)
    throw new Error('身份名称应为 1–60 字');
  if (state.profiles.some((profile) => profile.name === name.trim()))
    throw new Error('已有同名浏览器身份，请选择已有身份或使用其他名称');
  const profile = { id: randomUUID(), name: name.trim() };
  state.profiles.push(profile);
  return profile;
}

export function availableProfileName(state: State, name: string): string {
  let candidate = name;
  for (let n = 2; state.profiles.some((p) => p.name === candidate); n++) {
    const suffix = `（${n}）`;
    candidate = name.slice(0, 60 - suffix.length) + suffix;
  }
  return candidate;
}

export function migrateState(state: State): void {
  state.sites ??= [structuredClone(demoDefinition), ...structuredClone(suggestedSites)];
  const existingChatflows = state.sites.find(isChatflowsSite);
  if (existingChatflows) {
    existingChatflows.kind = chatflowsSite.kind;
    existingChatflows.entryPath = chatflowsSite.entryPath;
    existingChatflows.note = chatflowsSite.note;
  } else {
    state.sites.push({ ...chatflowsSite });
  }
  state.settings.closeToTray ??= true;
  state.settings.scheduledAlerts ??= true;
  if (!validDailyTime(state.settings.runAt)) state.settings.runAt = defaultDailyTime;
  const airOuter = state.sites.find(
    (site) => site.id === 'air-outer' && site.kind === 'agentrouter',
  );
  if (
    airOuter &&
    [
      '重新登录触发奖励；以本次登录返回的 checked_in 确认。',
      '先退出此站点，再用当前身份重新登录。本站确认本次登录已签到后计入成功。',
    ].includes(airOuter.note)
  )
    airOuter.note = suggestedSites.find((site) => site.id === 'air-outer')!.note;
  if (!state.profiles) {
    state.profiles = [];
    for (const a of state.accounts) {
      if (a.siteId === demoDefinition.id || state.profiles.some((p) => p.id === a.identityId))
        continue;
      state.profiles.push({ id: a.identityId, name: availableProfileName(state, a.name) });
    }
    for (const name of presetProfileNames)
      if (!state.profiles.some((p) => p.name === name)) createProfile(state, name);
  }
  state.schemaVersion = 4;
}
export function siteFor(state: State, a: Account): Site {
  const site = state.sites?.find((s) => s.id === a.siteId);
  if (!site) throw new Error('站点配置不存在');
  return a.sessionOrigin && isSiteOrigin(site, a.sessionOrigin)
    ? { ...site, origin: a.sessionOrigin }
    : site;
}
export function isSiteOrigin(site: Pick<Site, 'kind' | 'origin'>, origin: string): boolean {
  return (
    origin === site.origin ||
    (site.kind === 'agentrouter' &&
      ['https://agentrouter.org', 'https://ps.air-outer.com'].includes(site.origin) &&
      ['https://agentrouter.org', 'https://ps.air-outer.com'].includes(origin))
  );
}
export function siteEntryUrl(site: Site): string {
  const url = new URL(site.origin);
  url.pathname = isChatflowsSite(site) ? chatflowsSite.entryPath : site.entryPath;
  return url.href;
}

export function sameSiteRegistration(
  left: Pick<Site, 'origin' | 'kind'>,
  right: Pick<Site, 'origin' | 'kind'>,
): boolean {
  return (
    left.origin === right.origin || (left.kind === 'agentrouter' && right.kind === 'agentrouter')
  );
}

export function isLoopbackHost(hostname: string): boolean {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(hostname);
}
export function validateSite(input: SiteInput, allowLocal = false): Omit<Site, 'id'> {
  if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 60)
    throw new Error('请输入 1–60 字的站点名称');
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new Error('请输入完整的网站地址，例如 https://example.com/console');
  }
  const loopback = isLoopbackHost(url.hostname);
  if (
    url.username ||
    url.password ||
    (url.protocol !== 'https:' && !(allowLocal && loopback && url.protocol === 'http:'))
  )
    throw new Error('网站地址须使用 HTTPS，且不能包含账号密码');
  if (!['new-api', 'new-api-session', 'anyrouter', 'agentrouter', 'manual'].includes(input.kind))
    throw new Error('请选择支持的站点类型');
  if (typeof input.timezone !== 'string' || !input.timezone.trim())
    throw new Error('请选择站点时区');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: input.timezone }).format();
  } catch {
    throw new Error('请选择有效的站点时区');
  }
  const known = suggestedSites.find(
    (s) =>
      s.origin === url.origin || (s.id === 'air-outer' && url.origin === 'https://agentrouter.org'),
  );
  const kind = known?.kind ?? input.kind;
  return {
    name: input.name.trim(),
    origin: url.origin,
    entryPath: isChatflowsSite(url) ? chatflowsSite.entryPath : url.pathname || '/',
    kind,
    timezone: input.timezone,
    note: known?.note ?? '标准接口需要通过登录后核验确认兼容性。',
  };
}
export function addSite(state: State, input: SiteInput, allowLocal = false): Site {
  const value = validateSite(input, allowLocal);
  if (state.sites?.some((site) => sameSiteRegistration(site, value)))
    throw new Error('该站点或共享账号体系的镜像已经存在');
  const site = { id: randomUUID(), ...value };
  state.sites!.push(site);
  return site;
}
export function createAccount(state: State, input: AccountInput): Account {
  const site = state.sites?.find((s) => s.id === input?.siteId);
  if (!site || site.kind === 'demo') throw new Error('请选择真实站点');
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 60)
    throw new Error('请输入 1–60 字的账号名称');
  if (!['manual', 'linuxdo', 'github'].includes(input.loginMethod))
    throw new Error('请选择登录方式');
  if (input.manualOnly !== undefined && typeof input.manualOnly !== 'boolean')
    throw new Error('请选择有效的定时签到设置');
  const checkin = validateCheckin(
    input.checkin === undefined ? defaultCheckin : input.checkin,
    site.kind,
  );
  const sitePage = isChatflowsSite(site);
  const browserOnly = sitePage || (site.kind === 'manual' && checkin.method === 'refresh');
  let identityId = input.identityId;
  if (identityId !== undefined) {
    if (input.newProfileName !== undefined || !state.profiles.some((p) => p.id === identityId))
      throw new Error('请选择有效的浏览器身份');
    const existing = state.accounts.find(
      (a) => a.siteId === site.id && a.identityId === identityId,
    );
    if (existing)
      throw new Error(
        existing.archivedAt
          ? '此身份在该站点已有归档账号，请从“已归档”中恢复'
          : '此身份已关联该站点。添加同站其他账号时请选择另一个身份',
      );
  } else {
    identityId = createProfile(
      state,
      input.newProfileName === undefined
        ? availableProfileName(state, input.name.trim())
        : input.newProfileName,
    ).id;
  }
  const account: Account = {
    id: randomUUID(),
    siteId: site.id,
    identityId,
    name: input.name.trim(),
    remoteUserId: '',
    loginMethod: input.loginMethod,
    checkin,
    enabled: true,
    manualOnly: input.manualOnly,
    block: browserOnly ? null : 'login',
    quarantined: false,
    history: [],
    lastSuccessAt: null,
    message: sitePage
      ? chatflowsSite.note
      : browserOnly
        ? '使用此身份刷新站点页面，签到结果需在原站查看'
        : '请打开独立身份窗口登录，然后核验并绑定账号',
    retryAt: null,
  };
  state.accounts.push(account);
  return account;
}
