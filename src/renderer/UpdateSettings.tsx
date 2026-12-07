import type { AppUpdate } from '../core/types';

export function UpdateSettings({
  version,
  update,
  busy,
  check,
  download,
  install,
}: {
  version: string;
  update: AppUpdate;
  busy: boolean;
  check: () => void;
  download: () => void;
  install: () => void;
}) {
  const status = update.status;
  const messages = {
    unavailable: '请从 GitHub Releases 安装 Windows 版以使用应用内更新。',
    idle: '可以从 GitHub Releases 检查新版本。',
    checking: '正在检查更新…',
    current: '已是最新版本。',
  };
  const updateMessage =
    status === 'available'
      ? `发现新版本 ${update.version}。`
      : status === 'downloading'
        ? `正在下载 ${update.version}，已完成 ${update.percent}%。`
        : status === 'ready'
          ? busy
            ? `${update.version} 已下载。当前任务完成后可安装。`
            : `${update.version} 已下载，可以安装并重启。`
          : status === 'installing'
            ? '正在保存数据并启动更新…'
            : status === 'error'
              ? update.message
              : messages[status];
  return (
    <section className="work-panel settings-panel update-settings" aria-labelledby="updates-title">
      <h2 id="updates-title">应用更新</h2>
      <p className="update-version">当前版本 {version}</p>
      <p role="status" aria-atomic="true">
        {updateMessage}
      </p>
      {['idle', 'current', 'error', 'checking'].includes(status) && (
        <button className="button secondary" disabled={status === 'checking'} onClick={check}>
          检查更新
        </button>
      )}
      {status === 'available' && (
        <button className="button secondary" onClick={download}>
          下载更新
        </button>
      )}
      {status === 'ready' && (
        <button className="button primary" disabled={busy} onClick={install}>
          安装并重启
        </button>
      )}
    </section>
  );
}
