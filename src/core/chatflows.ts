import type { Site } from './types.ts';

export const chatflowsSite = {
  id: 'chatflows',
  name: 'ChatFlows AI',
  origin: 'https://ai.chatflowsai.com',
  entryPath: '/custom/daily-checkin',
  kind: 'manual',
  timezone: 'Asia/Shanghai',
  note: '每天 12:00 后，在原站专用签到页点击「签到」。原站显示成功后，可在工作台标记今日已签到。',
} satisfies Site;

export const isChatflowsSite = (site?: Pick<Site, 'origin'>): boolean =>
  site?.origin === chatflowsSite.origin;
