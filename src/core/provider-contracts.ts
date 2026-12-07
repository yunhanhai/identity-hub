import type { Outcome } from './types.ts';

export interface HttpReply {
  status: number;
  contentType: string;
  data: unknown;
  retryAfter?: string;
}
export interface UserInfo {
  id: string;
  username: string;
  quota?: number;
  checkedIn?: boolean;
}
export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
export function userInfo(payload: unknown): UserInfo | null {
  const envelope = record(payload);
  const data = record(envelope?.data);
  if (
    envelope?.success !== true ||
    !data ||
    !(
      (typeof data.id === 'number' && Number.isSafeInteger(data.id) && data.id > 0) ||
      (typeof data.id === 'string' && /^[1-9]\d*$/.test(data.id))
    )
  )
    return null;
  return {
    id: String(data.id),
    username: typeof data.username === 'string' ? data.username.slice(0, 100) : String(data.id),
    quota: typeof data.quota === 'number' && Number.isFinite(data.quota) ? data.quota : undefined,
    checkedIn: typeof data.checked_in === 'boolean' ? data.checked_in : undefined,
  };
}
export function standardStatus(payload: unknown): { enabled: boolean; checked: boolean } | null {
  const envelope = record(payload);
  const data = record(envelope?.data);
  const stats = record(data?.stats);
  if (envelope?.success !== true || !data || typeof data.enabled !== 'boolean') return null;
  if (!data.enabled) return { enabled: false, checked: false };
  return typeof stats?.checked_in_today === 'boolean'
    ? { enabled: true, checked: stats.checked_in_today }
    : null;
}
export function readFailure(reply: HttpReply, now = new Date()): Outcome | null {
  if (reply.status === 429) {
    const seconds = Number(reply.retryAfter);
    const date = Date.parse(reply.retryAfter ?? '');
    const delay =
      Number.isFinite(seconds) && seconds >= 0
        ? seconds * 1000
        : Number.isFinite(date)
          ? Math.max(1000, date - now.getTime())
          : 60000;
    return {
      status: 'deferred',
      message: '站点限制请求频率，冷却后再试',
      retryAt: new Date(now.getTime() + Math.min(Math.max(delay, 1000), 86400000)).toISOString(),
    };
  }
  if (reply.status >= 500)
    return {
      status: 'deferred',
      message: '站点暂时不可用，未提交签到',
      retryAt: new Date(now.getTime() + 60000).toISOString(),
    };
  if (reply.contentType.includes('text/html'))
    return {
      status: 'blocked',
      block: 'verification',
      message: '网站要求浏览器验证，请打开身份完成验证后核实',
    };
  if (reply.status === 401)
    return { status: 'blocked', block: 'login', message: '登录已过期，请打开身份重新登录' };
  if ([403, 404, 405].includes(reply.status))
    return {
      status: 'blocked',
      block: 'unsupported',
      message: '当前接口不可用或权限不足，请在站点页面处理',
    };
  const data = record(reply.data);
  const message = typeof data?.message === 'string' ? data.message : '';
  if (/turnstile|captcha|验证|challenge/i.test(message))
    return {
      status: 'blocked',
      block: 'verification',
      message: '站点需要人工验证，请打开身份完成后核实状态',
    };
  if (data?.success === false && /login|登录|未授权|unauthorized|身份验证|token/i.test(message))
    return { status: 'blocked', block: 'login', message: '站点未接受当前登录会话，请重新登录' };
  return null;
}
export function anyRouterOutcome(reply: HttpReply): Outcome {
  if (reply.status >= 500)
    return {
      status: 'unknown',
      block: 'uncertain',
      message: '签到提交后站点异常，结果尚未确认；不会自动重放',
    };
  const knownFailure = readFailure(reply);
  if (knownFailure) return knownFailure;
  const data = record(reply.data);
  const message =
    typeof data?.message === 'string'
      ? data.message
      : typeof data?.msg === 'string'
        ? data.msg
        : '';
  if (
    reply.status >= 200 &&
    reply.status < 300 &&
    /已经?签到|已签过|already.*(?:check|sign)/i.test(message)
  )
    return { status: 'already', message: '站点确认当前领取周期已签到' };
  if (
    reply.status >= 200 &&
    reply.status < 300 &&
    data &&
    (data.success === true || data.ret === 1 || data.code === 0)
  )
    return { status: 'success', message: '站点签到接口已确认成功' };
  if (reply.status >= 200 && reply.status < 500 && data?.success === false)
    return { status: 'failed', message: '站点明确拒绝本次签到，请查看账号或站点规则' };
  return {
    status: 'unknown',
    block: 'uncertain',
    message: '签到已提交但结果无法确认，请到站点核实；不会自动重复提交',
  };
}
