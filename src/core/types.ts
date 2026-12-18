export type Health =
  'healthy' | 'new' | 'recent' | 'quarantined' | 'blocked' | 'paused' | 'archived';
export type Block = 'login' | 'identity' | 'uncertain' | 'verification' | 'unsupported' | null;
export type SiteKind =
  'demo' | 'new-api' | 'new-api-session' | 'anyrouter' | 'agentrouter' | 'manual';
export type LoginMethod = 'manual' | 'linuxdo' | 'github';
export type LoginProvider = Exclude<LoginMethod, 'manual'>;
export type CheckinMethod = 'api' | 'relogin' | 'refresh';
export type RefreshCount = 3 | 4 | 5;
export interface CheckinPreference {
  method: CheckinMethod;
  refreshCount: RefreshCount;
}
export interface BrowserProfile {
  id: string;
  name: string;
}
export interface Site {
  id: string;
  name: string;
  origin: string;
  entryPath: string;
  kind: SiteKind;
  timezone: string;
  note: string;
  balanceUnit?: BalanceUnit;
}
export interface BalanceUnit {
  currency: 'USD' | 'CNY';
  quotaPerUnit: number;
}
export interface BalanceRefresh {
  at: string;
  status: 'ok' | 'error' | 'skipped';
  message: string;
}
export interface BalanceRefreshSummary {
  updated: number;
  failed: number;
  skipped: number;
  remaining?: number;
}
export interface BalanceRefreshProgress {
  total: number;
  completed: number;
  currentAccountId?: string;
  stopping?: boolean;
}
export interface SiteInput {
  name: string;
  url: string;
  kind: Exclude<SiteKind, 'demo'>;
  timezone: string;
}
export interface AccountInput {
  siteId: string;
  name: string;
  loginMethod: LoginMethod;
  identityId?: string;
  newProfileName?: string;
  checkin?: CheckinPreference;
  manualOnly?: boolean;
}
export type WindowResult = 'success' | 'failed' | 'unknown' | 'missed' | 'refreshed';
export type ManualCheckinResult = 'checked' | 'unchecked';
export interface Cycle {
  key: string;
  outcome: WindowResult;
  at: string;
  manualCheck?: ManualCheckinResult;
}
export interface SitePageCheckinUndo {
  key: string;
  markedAt: string;
  previousCycle?: Cycle;
  displacedCycle?: Cycle;
  lastSuccessAt: string | null;
  block: Block;
  quarantined: boolean;
  message: string;
}
export interface Account {
  id: string;
  siteId: string;
  identityId: string;
  name: string;
  remoteUserId: string;
  needsBinding?: true;
  loginMethod?: LoginMethod;
  checkin?: CheckinPreference;
  lastRefreshDay?: string;
  sessionOrigin?: string;
  quota?: number;
  balanceUpdatedAt?: string;
  balanceRefresh?: BalanceRefresh;
  enabled: boolean;
  manualOnly?: boolean;
  block: Block;
  quarantined: boolean;
  history: Cycle[];
  sitePageCheckinUndo?: SitePageCheckinUndo;
  lastSuccessAt: string | null;
  message: string;
  retryAt: string | null;
  archivedAt?: string;
  diagnostic?: DiagnosticReport;
}
export interface DiagnosticCheck {
  label: string;
  status: 'ok' | 'warning' | 'error' | 'info';
  detail: string;
}
export interface DiagnosticReport {
  checkedAt: string;
  checks: DiagnosticCheck[];
  nextAction: string;
}
export type BatchMode = 'healthy' | 'all' | 'selected' | 'scheduled';
export type Phase = 'healthy' | 'new' | 'recent' | 'quarantined';
export type ItemStatus =
  | 'queued'
  | 'running'
  | 'success'
  | 'already'
  | 'refreshed'
  | 'failed'
  | 'blocked'
  | 'deferred'
  | 'unknown'
  | 'skipped';
export interface BatchItem {
  accountId: string;
  phase: Phase;
  status: ItemStatus;
  message: string;
  skipReason?: CheckinSkip['reason'];
  startedAt?: string;
  finishedAt?: string;
}
export interface Batch {
  id: string;
  mode: BatchMode;
  scope: string;
  status: 'running' | 'done' | 'interrupted';
  phase: Phase | null;
  nextStartAt?: string;
  siteReadyAt?: Record<string, number>;
  createdAt: string;
  finishedAt?: string;
  reviewNotified?: true;
  items: BatchItem[];
}
export interface HistoryTarget {
  batchId: string;
  accountId: string;
}
export interface AccountExportResult {
  fileName: string;
  accountCount: number;
}
export interface AccountImportResult {
  added: number;
  skipped: number;
  siteConflicts: number;
}
export interface Settings {
  scheduled: boolean;
  runAt: string;
  failureThreshold: number;
  closeToTray?: boolean;
  scheduledAlerts?: boolean;
}
export interface State {
  schemaVersion?: number;
  sites?: Site[];
  profiles: BrowserProfile[];
  accounts: Account[];
  batches: Batch[];
  settings: Settings;
  lastScheduledDay: string | null;
  scheduledPausedDay?: string;
}
export interface AccountView extends Account {
  health: Health;
  cycleKey: string;
  todayManualCheck?: ManualCheckinResult;
  refreshComplete: boolean;
  successStreak: number;
  failureStreak: number;
  today: 'success' | 'failed' | 'unknown' | 'pending' | 'refreshed';
}
export interface CheckinSkip {
  reason:
    | 'archived'
    | 'paused'
    | 'completed'
    | 'refreshed'
    | 'uncertain'
    | 'login'
    | 'verification'
    | 'identity'
    | 'method'
    | 'cooldown'
    | 'window'
    | 'site-page'
    | 'manual-only'
    | 'quarantined';
  message: string;
}
export interface Snapshot {
  balanceRefresh?: BalanceRefreshProgress;
  sites: Site[];
  profiles: BrowserProfile[];
  activeSiteId: string;
  accounts: AccountView[];
  batches: Batch[];
  settings: Settings;
  today: string;
  scheduledPausedToday: boolean;
  busy: boolean;
  siteUrl: string;
  demo: boolean;
  trayAvailable: boolean;
  trayAlertsAvailable: boolean;
  appVersion: string;
  update: AppUpdate;
  openIdentityIds: string[];
  openAccountIds: string[];
  verifiableAccountIds: string[];
  checkinSkips: Partial<Record<string, CheckinSkip>>;
}
export type AppUpdate =
  | { status: 'unavailable' | 'idle' | 'checking' | 'current' }
  | { status: 'available' | 'ready' | 'installing'; version: string }
  | { status: 'downloading'; version: string; percent: number }
  | { status: 'error'; message: string };
export interface Outcome {
  status: 'success' | 'already' | 'refreshed' | 'failed' | 'blocked' | 'deferred' | 'unknown';
  message: string;
  block?: Block;
  retryAt?: string;
  cycleKey?: string;
  quota?: number;
}
export interface Adapter {
  execute(account: Account, signal?: AbortSignal): Promise<Outcome>;
  verify(account: Account): Promise<Outcome | null>;
  windowIssue?(account: Account): string | null;
}
export interface Repository {
  state: State;
  save(): void;
}
export type Behavior = 'success' | 'fail' | 'uncertain' | 'rate_limit' | 'wrong_identity';
export interface HubApi {
  refreshBalances(ids: string[]): Promise<BalanceRefreshSummary>;
  stopBalanceRefresh(): Promise<void>;
  setBalanceUnit(siteId: string, unit: BalanceUnit | null): Promise<void>;
  modelClis(): Promise<import('./model-testing.ts').ModelCli[]>;
  testModel(
    input: import('./model-testing.ts').ModelTestInput,
  ): Promise<import('./model-testing.ts').ModelTestResult>;
  cancelModelTest(): Promise<void>;
  onModelText(callback: (text: string) => void): () => void;
  snapshot(): Promise<Snapshot>;
  checkForAppUpdate(): Promise<void>;
  downloadAppUpdate(): Promise<void>;
  installAppUpdate(): Promise<void>;
  exportAccounts(): Promise<AccountExportResult | null>;
  importAccounts(): Promise<AccountImportResult | null>;
  run(mode: BatchMode, ids?: string[], scope?: string): Promise<string>;
  openIdentity(id: string): Promise<void>;
  openProviderLogin(identityId: string, provider: LoginProvider): Promise<void>;
  verify(id: string): Promise<void>;
  recordManualCheckin(id: string, cycleKey: string, result: ManualCheckinResult): Promise<void>;
  undoSitePageCheckin(id: string, cycleKey: string): Promise<void>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  setManualOnly(id: string, manualOnly: boolean): Promise<void>;
  setBehavior(id: string, behavior: Behavior): Promise<void>;
  expire(id: string): Promise<void>;
  settings(settings: Settings): Promise<void>;
  setScheduledPaused(paused: boolean, expectedDay: string): Promise<void>;
  addSite(input: SiteInput): Promise<string>;
  addProfile(name: string): Promise<string>;
  addAccount(input: AccountInput): Promise<string>;
  bindAccount(id: string): Promise<void>;
  setLoginMethod(id: string, method: LoginMethod): Promise<void>;
  setCheckin(id: string, preference: CheckinPreference): Promise<void>;
  renameAccount(id: string, name: string): Promise<void>;
  archiveAccount(id: string, archived: boolean): Promise<void>;
  diagnoseAccount(id: string): Promise<DiagnosticReport>;
  onChange(callback: () => void): () => void;
  onOpenHistory(callback: (target: HistoryTarget) => void): () => void;
}
