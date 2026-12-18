import { defaultCheckin, validateCheckin } from './checkin-method.ts';
import { isChatflowsSite } from './chatflows.ts';
import { record } from './provider-contracts.ts';
import { validateBalanceUnit } from './balances.ts';
import {
  addSite,
  availableProfileName,
  createAccount,
  isSiteOrigin,
  sameSiteRegistration,
  siteEntryUrl,
  validateSite,
} from './sites.ts';
import type {
  Account,
  AccountImportResult,
  BalanceUnit,
  BrowserProfile,
  CheckinPreference,
  Cycle,
  LoginMethod,
  SiteInput,
  State,
} from './types.ts';

const format = 'identity-hub-accounts';
const version = 1;
const idPattern = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;

interface BackupAccount extends Pick<
  Account,
  | 'id'
  | 'siteId'
  | 'identityId'
  | 'name'
  | 'remoteUserId'
  | 'sessionOrigin'
  | 'manualOnly'
  | 'enabled'
  | 'quarantined'
  | 'history'
  | 'lastSuccessAt'
  | 'lastRefreshDay'
  | 'retryAt'
  | 'archivedAt'
> {
  loginMethod: LoginMethod;
  checkin: CheckinPreference;
  uncertain: boolean;
}

export function exportAccountBackup(state: State) {
  const sites = new Map(
    state.sites?.filter((site) => site.kind !== 'demo').map((site) => [site.id, site]),
  );
  const accountSiteIds = new Set<string>();
  const identityIds = new Set<string>();
  const accounts: BackupAccount[] = [];
  for (const account of state.accounts) {
    const site = sites.get(account.siteId);
    if (!site) continue;
    accountSiteIds.add(site.id);
    identityIds.add(account.identityId);
    accounts.push({
      id: account.id,
      siteId: account.siteId,
      identityId: account.identityId,
      name: account.name,
      remoteUserId: account.remoteUserId,
      loginMethod: account.loginMethod ?? 'manual',
      checkin: {
        method: account.checkin?.method ?? defaultCheckin.method,
        refreshCount: account.checkin?.refreshCount ?? defaultCheckin.refreshCount,
      },
      sessionOrigin:
        account.sessionOrigin &&
        isSiteOrigin(site, account.sessionOrigin) &&
        account.sessionOrigin !== site.origin
          ? account.sessionOrigin
          : undefined,
      manualOnly: Boolean(account.manualOnly),
      enabled: account.enabled,
      quarantined: account.quarantined,
      uncertain: account.block === 'uncertain',
      history: account.history.map(({ key, outcome, at, manualCheck }) => ({
        key,
        outcome,
        at,
        manualCheck,
      })),
      lastSuccessAt: account.lastSuccessAt,
      lastRefreshDay: account.lastRefreshDay,
      retryAt: account.retryAt,
      archivedAt: account.archivedAt,
    });
  }
  return {
    format,
    version,
    sites: [...sites.values()]
      .filter((site) => accountSiteIds.has(site.id))
      .map((site) => ({
        id: site.id,
        name: site.name,
        kind: site.kind,
        timezone: site.timezone,
        url: siteEntryUrl(site),
        balanceUnit: site.balanceUnit,
      })),
    profiles: state.profiles
      .filter((profile) => identityIds.has(profile.id))
      .map(({ id, name }) => ({ id, name })),
    accounts,
  };
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && idPattern.test(value);
}

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 60;
}

function validTime(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function validDay(value: unknown): value is string {
  if (typeof value !== 'string' || !dayPattern.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value + 'T');
}

function readHistory(raw: unknown, error: string): Cycle[] {
  if (!Array.isArray(raw) || raw.length > 90) throw new Error(error);
  const keys = new Set<string>();
  return raw.map((entry) => {
    const cycle = record(entry);
    if (!cycle) throw new Error(error);
    const { key, outcome, at, manualCheck } = cycle;
    if (
      !validDay(key) ||
      keys.has(key) ||
      !validTime(at) ||
      (outcome !== 'success' &&
        outcome !== 'failed' &&
        outcome !== 'unknown' &&
        outcome !== 'missed' &&
        outcome !== 'refreshed') ||
      (manualCheck !== undefined && manualCheck !== 'checked' && manualCheck !== 'unchecked')
    )
      throw new Error(error);
    keys.add(key);
    return { key, outcome, at, manualCheck };
  });
}

export function mergeAccountBackup(
  state: State,
  payload: unknown,
  allowLocal = false,
): { state: State; result: AccountImportResult } {
  const backup = record(payload);
  if (backup?.format !== format) throw new Error('请选择 Identity Hub 导出的账号 JSON 文件。');
  if (backup.version !== version) throw new Error('此账号文件版本暂不支持，请更新 Identity Hub。');
  if (
    !Array.isArray(backup.sites) ||
    !Array.isArray(backup.profiles) ||
    !Array.isArray(backup.accounts)
  )
    throw new Error('账号文件不完整，请从原设备重新导出。');

  const sourceSites = new Map<
    string,
    { input: SiteInput; value: ReturnType<typeof validateSite> }
  >();
  for (const [index, entry] of backup.sites.entries()) {
    const site = record(entry);
    const error = `账号文件中的第 ${index + 1} 个站点无效。`;
    if (
      !site ||
      !validId(site.id) ||
      site.id === 'local-demo' ||
      sourceSites.has(site.id) ||
      typeof site.url !== 'string' ||
      !validName(site.name) ||
      typeof site.timezone !== 'string' ||
      (site.kind !== 'new-api' &&
        site.kind !== 'new-api-session' &&
        site.kind !== 'anyrouter' &&
        site.kind !== 'agentrouter' &&
        site.kind !== 'manual')
    )
      throw new Error(error);
    const input: SiteInput = {
      name: site.name,
      url: site.url,
      kind: site.kind,
      timezone: site.timezone,
    };
    try {
      const value = validateSite(input, allowLocal);
      if (site.balanceUnit !== undefined)
        value.balanceUnit = validateBalanceUnit(site.balanceUnit as BalanceUnit);
      sourceSites.set(site.id, { input, value });
    } catch {
      throw new Error(error);
    }
  }

  const demoIdentityIds = new Set(
    state.accounts
      .filter((account) => account.siteId === 'local-demo')
      .map((account) => account.identityId),
  );
  const profiles = new Map<string, BrowserProfile>();
  for (const [index, entry] of backup.profiles.entries()) {
    const profile = record(entry);
    if (
      !profile ||
      !validId(profile.id) ||
      !validName(profile.name) ||
      profiles.has(profile.id) ||
      demoIdentityIds.has(profile.id)
    )
      throw new Error(`账号文件中的第 ${index + 1} 个浏览器身份无效。`);
    profiles.set(profile.id, { id: profile.id, name: profile.name.trim() });
  }

  const next: State = {
    ...state,
    sites: [...(state.sites ?? [])],
    profiles: [...state.profiles],
    accounts: [...state.accounts],
  };
  const result: AccountImportResult = { added: 0, skipped: 0, siteConflicts: 0 };
  const accountIds = new Set(next.accounts.map((account) => account.id));
  const profileIds = new Set(next.profiles.map((profile) => profile.id));
  for (const [index, entry] of backup.accounts.entries()) {
    const account = record(entry);
    const error = `账号文件中的第 ${index + 1} 个账号无效。`;
    if (!account) throw new Error(error);
    const {
      id,
      siteId,
      identityId,
      name,
      loginMethod,
      checkin,
      remoteUserId,
      sessionOrigin,
      enabled,
      manualOnly,
      quarantined,
      uncertain,
      lastSuccessAt,
      lastRefreshDay,
      retryAt,
      archivedAt,
    } = account;
    if (
      !validId(id) ||
      typeof siteId !== 'string' ||
      typeof identityId !== 'string' ||
      !validName(name) ||
      (loginMethod !== 'manual' && loginMethod !== 'github' && loginMethod !== 'linuxdo') ||
      typeof remoteUserId !== 'string' ||
      (remoteUserId !== '' && !/^[1-9]\d*$/.test(remoteUserId)) ||
      typeof enabled !== 'boolean' ||
      typeof manualOnly !== 'boolean' ||
      typeof quarantined !== 'boolean' ||
      typeof uncertain !== 'boolean' ||
      (lastSuccessAt !== null && !validTime(lastSuccessAt)) ||
      (retryAt !== null && !validTime(retryAt)) ||
      (lastRefreshDay !== undefined && !validDay(lastRefreshDay)) ||
      (archivedAt !== undefined && !validTime(archivedAt))
    )
      throw new Error(error);
    const source = sourceSites.get(siteId);
    const profile = profiles.get(identityId);
    if (!source || !profile) throw new Error(error);
    const sourceSite = source.value;
    if (
      sessionOrigin !== undefined &&
      (typeof sessionOrigin !== 'string' || !isSiteOrigin(sourceSite, sessionOrigin))
    )
      throw new Error(error);
    const history = readHistory(account.history, error);
    let preference: CheckinPreference;
    try {
      preference = validateCheckin(checkin as CheckinPreference, sourceSite.kind);
    } catch {
      throw new Error(error);
    }

    const existingSite = next.sites!.find((site) => sameSiteRegistration(site, sourceSite));
    const sameAccount =
      existingSite &&
      next.accounts.some(
        (existing) =>
          existing.siteId === existingSite.id &&
          (existing.identityId === identityId ||
            (remoteUserId !== '' && existing.remoteUserId === remoteUserId)),
      );
    const incompatibleSite =
      existingSite &&
      (existingSite.kind !== sourceSite.kind ||
        (existingSite.timezone !== sourceSite.timezone &&
          new Intl.DateTimeFormat('en-US', { timeZone: existingSite.timezone }).resolvedOptions()
            .timeZone !==
            new Intl.DateTimeFormat('en-US', { timeZone: sourceSite.timezone }).resolvedOptions()
              .timeZone) ||
        !isSiteOrigin(existingSite, sourceSite.origin));
    if (accountIds.has(id) || sameAccount) {
      result.skipped++;
      continue;
    }
    if (incompatibleSite) {
      result.siteConflicts++;
      continue;
    }

    const site = existingSite ?? addSite(next, source.input, allowLocal);
    if (!existingSite && sourceSite.balanceUnit) site.balanceUnit = sourceSite.balanceUnit;
    if (!profileIds.has(identityId)) {
      next.profiles.push({ id: identityId, name: availableProfileName(next, profile.name) });
      profileIds.add(identityId);
    }
    const imported = createAccount(next, {
      siteId: site.id,
      identityId,
      name,
      loginMethod,
      checkin: preference,
      manualOnly,
    });
    const importedOrigin = sessionOrigin ?? sourceSite.origin;
    const browserRefresh =
      site.kind === 'manual' && preference.method === 'refresh' && !isChatflowsSite(site);
    Object.assign(imported, {
      id,
      remoteUserId,
      history,
      lastSuccessAt,
      lastRefreshDay,
      retryAt,
      archivedAt,
      needsBinding: site.kind === 'manual' ? undefined : true,
      enabled: enabled && !archivedAt && !browserRefresh,
      quarantined,
      sessionOrigin: importedOrigin === site.origin ? undefined : importedOrigin,
    });
    if (uncertain) {
      imported.block = 'uncertain';
      imported.message = '此前的签到结果待核实，请在对应身份中查看原站。';
    } else if (imported.needsBinding) {
      imported.message = '账号已导入，请打开对应身份并核验绑定。';
    }
    accountIds.add(id);
    result.added++;
  }
  return { state: next, result };
}
