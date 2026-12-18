import { contextBridge, ipcRenderer } from 'electron';
import type { HistoryTarget, HubApi } from '../core/types.ts';
const api: HubApi = {
  refreshBalances: (ids) => ipcRenderer.invoke('hub:refresh-balances', ids),
  stopBalanceRefresh: () => ipcRenderer.invoke('hub:stop-balance-refresh'),
  setBalanceUnit: (siteId, unit) => ipcRenderer.invoke('hub:balance-unit', siteId, unit),
  modelClis: () => ipcRenderer.invoke('hub:model-clis'),
  testModel: (input) => ipcRenderer.invoke('hub:model-test', input),
  cancelModelTest: () => ipcRenderer.invoke('hub:model-test-cancel'),
  onModelText: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, text: string) => callback(text);
    ipcRenderer.on('hub:model-text', listener);
    return () => {
      ipcRenderer.removeListener('hub:model-text', listener);
    };
  },
  snapshot: () => ipcRenderer.invoke('hub:snapshot'),
  checkForAppUpdate: () => ipcRenderer.invoke('hub:update-check'),
  downloadAppUpdate: () => ipcRenderer.invoke('hub:update-download'),
  installAppUpdate: () => ipcRenderer.invoke('hub:update-install'),
  exportAccounts: () => ipcRenderer.invoke('hub:export-accounts'),
  importAccounts: () => ipcRenderer.invoke('hub:import-accounts'),
  run: (mode, ids, scope) => ipcRenderer.invoke('hub:run', mode, ids, scope),
  openIdentity: (id) => ipcRenderer.invoke('hub:open', id),
  openProviderLogin: (identityId, provider) =>
    ipcRenderer.invoke('hub:open-provider-login', identityId, provider),
  verify: (id) => ipcRenderer.invoke('hub:verify', id),
  recordManualCheckin: (id, cycleKey, result) =>
    ipcRenderer.invoke('hub:record-manual-checkin', id, cycleKey, result),
  undoSitePageCheckin: (id, cycleKey) =>
    ipcRenderer.invoke('hub:record-manual-checkin', id, cycleKey, 'undo'),
  setEnabled: (id, enabled) => ipcRenderer.invoke('hub:enabled', id, enabled),
  setManualOnly: (id, manualOnly) => ipcRenderer.invoke('hub:manual-only', id, manualOnly),
  setBehavior: (id, behavior) => ipcRenderer.invoke('hub:behavior', id, behavior),
  expire: (id) => ipcRenderer.invoke('hub:expire', id),
  settings: (settings) => ipcRenderer.invoke('hub:settings', settings),
  setScheduledPaused: (paused, expectedDay) =>
    ipcRenderer.invoke('hub:scheduled-paused', paused, expectedDay),
  addSite: (input) => ipcRenderer.invoke('hub:add-site', input),
  addProfile: (name) => ipcRenderer.invoke('hub:add-profile', name),
  addAccount: (input) => ipcRenderer.invoke('hub:add-account', input),
  bindAccount: (id) => ipcRenderer.invoke('hub:bind', id),
  setLoginMethod: (id, method) => ipcRenderer.invoke('hub:login-method', id, method),
  setCheckin: (id, preference) => ipcRenderer.invoke('hub:checkin-method', id, preference),
  renameAccount: (id, name) => ipcRenderer.invoke('hub:rename-account', id, name),
  archiveAccount: (id, archived) => ipcRenderer.invoke('hub:archive-account', id, archived),
  diagnoseAccount: (id) => ipcRenderer.invoke('hub:diagnose-account', id),
  onChange: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('hub:changed', listener);
    return () => {
      ipcRenderer.removeListener('hub:changed', listener);
    };
  },
  onOpenHistory: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, target: HistoryTarget) => callback(target);
    ipcRenderer.on('hub:open-history', listener);
    return () => {
      ipcRenderer.removeListener('hub:open-history', listener);
    };
  },
};
contextBridge.exposeInMainWorld('hub', api);
