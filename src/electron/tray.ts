import { Menu, Tray, nativeImage, type BrowserWindow, type DisplayBalloonOptions } from 'electron';
import type { HistoryTarget, Settings } from '../core/types.ts';

interface TrayBalloon {
  options: DisplayBalloonOptions;
  target?: HistoryTarget;
}

// A small geometric layer mark. BGRA bitmap is generated in memory, not a build asset.
function trayIcon() {
  const size = 32;
  const buffer = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inside = x >= 2 && x < 30 && y >= 2 && y < 30;
      const mark = [10, 16, 22].some(
        (center) => Math.abs(Math.abs(x - 15.5) * 0.44 + center - y) < 1.3 && x >= 7 && x <= 24,
      );
      const offset = (y * size + x) * 4;
      buffer[offset] = mark ? 255 : 95;
      buffer[offset + 1] = mark ? 255 : 102;
      buffer[offset + 2] = mark ? 255 : 20;
      buffer[offset + 3] = inside ? 255 : 0;
    }
  }
  return nativeImage.createFromBitmap(buffer, { width: size, height: size, scaleFactor: 1 });
}

export class DesktopTray {
  tray?: Tray;
  quitting = false;
  closeBehaviorUsed = false;
  private balloon?: TrayBalloon;
  private pendingReview?: TrayBalloon;
  private balloonTimeout?: NodeJS.Timeout;
  private menuStatus?: string;
  private menuBusy?: boolean;
  constructor(
    public main: BrowserWindow,
    public settings: () => Settings,
    public quit: () => void,
  ) {
    try {
      this.tray = new Tray(trayIcon());
      this.tray.on('click', () => this.show());
      this.tray.on('double-click', () => this.show());
      this.tray.on('balloon-click', () => {
        const target = this.balloon?.target;
        this.show();
        if (target && !this.main.isDestroyed())
          this.main.webContents.send('hub:open-history', target);
        this.finishBalloon();
      });
      this.tray.on('balloon-closed', () => this.finishBalloon());
      this.update(false);
    } catch {
      this.tray?.destroy();
      this.tray = undefined;
    }
    main.on('close', (event) => {
      if (!this.quitting && this.available && this.settings().closeToTray) {
        event.preventDefault();
        main.hide();
        if (!this.closeBehaviorUsed && this.alertsAvailable) {
          this.closeBehaviorUsed = true;
          if (!this.balloon)
            this.display({
              options: {
                title: 'Identity Hub 仍在运行',
                content: '点击托盘图标返回工作台。右键选择“退出应用”可停止后台任务。',
                noSound: true,
              },
            });
        }
      }
    });
  }
  get available(): boolean {
    return Boolean(this.tray && !this.tray.isDestroyed());
  }
  get alertsAvailable(): boolean {
    return process.platform === 'win32' && this.available;
  }
  notifyScheduledReview(count: number, target: HistoryTarget): boolean {
    if (!this.alertsAvailable || this.quitting || !this.settings().scheduledAlerts) return false;
    const review = {
      target,
      options: {
        title: 'Identity Hub 定时签到',
        content: `${count} 个账号需要处理。点击查看执行记录。`,
        noSound: true,
        respectQuietTime: true,
      },
    };
    // Tray balloon events identify the icon, so only one balloon may own click routing.
    if (this.balloon) {
      this.pendingReview = review;
      return true;
    }
    return this.display(review);
  }
  private display(balloon: TrayBalloon): boolean {
    try {
      this.tray!.displayBalloon(balloon.options);
    } catch {
      return false;
    }
    this.balloon = balloon;
    // Windows can suppress a balloon without sending a close event.
    this.balloonTimeout = setTimeout(() => {
      if (this.available) this.tray!.removeBalloon();
      this.finishBalloon();
    }, 60000).unref();
    return true;
  }
  private finishBalloon(): void {
    clearTimeout(this.balloonTimeout);
    this.balloon = undefined;
    const next = this.pendingReview;
    this.pendingReview = undefined;
    if (next && this.alertsAvailable && !this.quitting && this.settings().scheduledAlerts)
      this.display(next);
  }
  show(): void {
    if (this.main.isDestroyed()) return;
    if (this.main.isMinimized()) this.main.restore();
    this.main.show();
    this.main.focus();
  }
  update(busy: boolean, pausedToday = false): void {
    if (!this.available) return;
    const settings = this.settings();
    const status =
      settings.scheduled && pausedToday
        ? '今日签到计划已暂停'
        : busy
          ? '任务执行中'
          : settings.scheduled
            ? `每日 ${settings.runAt} 自动签到`
            : '定时签到未开启';
    if (status === this.menuStatus && busy === this.menuBusy) return;
    this.tray!.setToolTip(`Identity Hub · ${status}`);
    this.tray!.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开工作台', click: () => this.show() },
        { label: status, enabled: false },
        { type: 'separator' },
        {
          label: busy ? '完成当前任务后退出' : '退出应用',
          click: () => {
            this.quitting = true;
            this.quit();
          },
        },
      ]),
    );
    this.menuStatus = status;
    this.menuBusy = busy;
  }
  destroy(): void {
    clearTimeout(this.balloonTimeout);
    this.tray?.destroy();
  }
}
