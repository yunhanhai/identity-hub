import type { Account, State } from './types.ts';
import { dayKey, shiftDay } from './health.ts';
import { randomUUID } from 'node:crypto';
import { demoDefinition, presetProfileNames, suggestedSites } from './sites.ts';
import { defaultDailyTime } from './schedule-time.ts';
export function seedState(now = new Date()): State {
  const today = dayKey(now);
  const account = (id: string, name: string, success: number, failures = 0): Account => ({
    id,
    siteId: 'local-demo',
    identityId: `identity-${id}`,
    name,
    remoteUserId: id,
    enabled: true,
    block: null,
    quarantined: failures >= 3,
    history: Array.from({ length: failures || success }, (_, i) => ({
      key: shiftDay(today, -i - 1),
      outcome: failures ? ('failed' as const) : ('success' as const),
      at: `${shiftDay(today, -i - 1)}T01:00:00Z`,
    })),
    lastSuccessAt: success ? `${shiftDay(today, -1)}T01:00:00Z` : null,
    message: failures ? '模拟历史：签到接口返回账号错误' : '独立环境已准备好',
    retryAt: null,
  });
  const accounts = [
    account('alice', '工作账号', 12),
    account('bob', '个人账号', 8),
    account('carol', '备用账号', 0, 1),
    account('dora', '测试账号', 0, 3),
    account('erin', '新账号', 0),
    account('frank', '待登录账号', 0),
  ];
  accounts[5].block = 'login';
  accounts[5].message = '模拟登录已过期，请打开身份重新登录';
  return {
    schemaVersion: 4,
    profiles: presetProfileNames.map((name) => ({ id: randomUUID(), name })),
    sites: [structuredClone(demoDefinition), ...structuredClone(suggestedSites)],
    accounts,
    batches: [],
    settings: {
      scheduled: false,
      runAt: defaultDailyTime,
      failureThreshold: 3,
      closeToTray: true,
      scheduledAlerts: true,
    },
    lastScheduledDay: null,
  };
}
