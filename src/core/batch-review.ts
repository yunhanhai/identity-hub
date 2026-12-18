import type { BatchItem, CheckinSkip } from './types.ts';

const expectedLegacySkips = new Set([
  '账号已归档',
  '用户已暂停',
  '本周期已签到',
  '本周期已完成页面刷新',
  '此账号仅手动签到',
]);

export function skipNeedsReview(reason: CheckinSkip['reason']): boolean {
  return !['archived', 'paused', 'completed', 'refreshed', 'manual-only', 'site-page'].includes(
    reason,
  );
}

export function itemNeedsReview(item: BatchItem): boolean {
  if (item.status === 'skipped')
    return item.skipReason
      ? skipNeedsReview(item.skipReason)
      : !expectedLegacySkips.has(item.message);
  return ['failed', 'blocked', 'deferred', 'unknown'].includes(item.status);
}
