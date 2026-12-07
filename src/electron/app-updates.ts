import type { AppUpdater } from 'electron-updater';
import type { AppUpdate } from '../core/types.ts';

type UpdateClient = Pick<
  AppUpdater,
  'autoDownload' | 'autoInstallOnAppQuit' | 'downloadUpdate' | 'quitAndInstall'
> & {
  checkForUpdates(): Promise<{
    isUpdateAvailable: boolean;
    updateInfo: { version: string };
  } | null>;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'download-progress', listener: (progress: { percent: number }) => void): unknown;
};

export class AppUpdates {
  state: AppUpdate;
  private readonly updater: UpdateClient | undefined;
  private readonly changed: () => void;

  constructor(updater: UpdateClient | undefined, changed: () => void) {
    this.updater = updater;
    this.changed = changed;
    this.state = { status: updater ? 'idle' : 'unavailable' };
    if (!updater) return;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.on('error', () => {
      if (this.state.status === 'installing')
        this.set({ status: 'error', message: '无法启动安装程序，请重新检查更新。' });
    });
    updater.on('download-progress', ({ percent }) => {
      if (this.state.status !== 'downloading') return;
      const next = Math.min(100, Math.max(0, Math.floor(percent)));
      if (Number.isFinite(next) && next !== this.state.percent)
        this.set({ ...this.state, percent: next });
    });
  }

  async check(): Promise<void> {
    if (!this.updater || !['idle', 'current', 'error'].includes(this.state.status)) return;
    this.set({ status: 'checking' });
    try {
      const result = await this.updater.checkForUpdates();
      if (!result) {
        this.set({ status: 'unavailable' });
      } else if (result.isUpdateAvailable) {
        this.set({ status: 'available', version: result.updateInfo.version });
      } else {
        this.set({ status: 'current' });
      }
    } catch {
      this.set({ status: 'error', message: '无法检查更新，请确认能访问 GitHub 后重试。' });
    }
  }

  async download(): Promise<void> {
    if (!this.updater || this.state.status !== 'available') return;
    const { version } = this.state;
    this.set({ status: 'downloading', version, percent: 0 });
    try {
      await this.updater.downloadUpdate();
      this.set({ status: 'ready', version });
    } catch {
      this.set({ status: 'error', message: '下载或校验更新失败，请重新检查更新。' });
    }
  }

  async install(prepare: () => Promise<void>): Promise<void> {
    if (!this.updater || this.state.status !== 'ready') return;
    const { version } = this.state;
    this.set({ status: 'installing', version });
    try {
      await prepare();
    } catch (error) {
      this.set({ status: 'ready', version });
      throw error;
    }
    try {
      this.updater.quitAndInstall(false, true);
    } catch {
      this.set({ status: 'error', message: '无法启动安装程序，请重新检查更新。' });
    }
  }

  private set(state: AppUpdate): void {
    this.state = state;
    this.changed();
  }
}
