import { useId } from 'react';
import { checkinLabels, checkinUnavailable, refreshIntervalSeconds } from '../core/checkin-method';
import { chatflowsSite, isChatflowsSite } from '../core/chatflows';
import type {
  CheckinMethod,
  CheckinPreference,
  LoginMethod,
  RefreshCount,
  Site,
} from '../core/types';

export function CheckinSettings({
  site,
  login,
  value,
  manualOnly,
  disabled,
  change,
  changeManualOnly,
}: {
  site: Site;
  login: LoginMethod;
  value: CheckinPreference;
  manualOnly: boolean;
  disabled?: boolean;
  change: (next: CheckinPreference) => void;
  changeManualOnly: (value: boolean) => void;
}) {
  const hint = useId();
  if (isChatflowsSite(site)) return <p className="helper">{chatflowsSite.note}</p>;
  const unavailable = checkinUnavailable({ checkin: value, loginMethod: login }, site.kind);
  const help =
    unavailable ??
    (value.method === 'refresh'
      ? `每隔 ${refreshIntervalSeconds} 秒刷新一次。站点确认今日已签到时提前结束。`
      : value.method === 'relogin'
        ? '先退出本站，再用这个身份已登录的提供方重新授权。'
        : '使用本站的签到接口，成功后记录服务端确认结果。');
  return (
    <div className="checkin-settings">
      <label>
        签到方式
        <select
          aria-label="签到方式"
          aria-describedby={hint}
          value={value.method}
          disabled={disabled}
          onChange={(e) => change({ ...value, method: e.target.value as CheckinMethod })}
        >
          {Object.entries(checkinLabels).map(([key, label]) => (
            <option
              key={key}
              value={key}
              disabled={key === 'relogin' && site.kind !== 'agentrouter'}
            >
              {label}
            </option>
          ))}
        </select>
      </label>
      {value.method === 'refresh' && (
        <label>
          刷新次数
          <select
            aria-label="刷新次数"
            value={value.refreshCount}
            disabled={disabled}
            onChange={(e) =>
              change({ ...value, refreshCount: Number(e.target.value) as RefreshCount })
            }
          >
            {[3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n} 次
              </option>
            ))}
          </select>
        </label>
      )}
      <p id={hint} className="helper">
        {help}
      </p>
      <label className="manual-only-toggle">
        <input
          type="checkbox"
          checked={manualOnly}
          disabled={disabled}
          aria-describedby={`${hint}-schedule`}
          onChange={(e) => changeManualOnly(e.target.checked)}
        />
        仅手动签到
      </label>
      <p id={`${hint}-schedule`} className="helper">
        勾选后每日计划会跳过此账号。手动批量和勾选签到仍可使用。
      </p>
    </div>
  );
}
