export const earliestDailyTime = '12:00';
export const defaultDailyTime = '12:05';
export const minSiteGapSeconds = 60;
export const maxSiteGapSeconds = 180;

export function validDailyTime(value: unknown): value is string {
  return typeof value === 'string' && /^(1[2-9]|2[0-3]):[0-5]\d$/.test(value);
}

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function dailyTimeReached(now: Date, runAt: string): boolean {
  return clock.format(now) >= (validDailyTime(runAt) ? runAt : defaultDailyTime);
}
