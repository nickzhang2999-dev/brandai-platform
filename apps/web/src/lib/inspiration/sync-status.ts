import type { InspirationSyncChannel, InspirationSyncStatus } from '@brandai/contracts';

export const CONTENT_SYNC_ERROR = '内容同步失败，请管理员检查发布连接或校验结果。';
export const WITHDRAWAL_SYNC_ERROR = '撤回检查失败，最新撤回状态尚未确认，请管理员检查发布连接。';
export const LEGACY_SYNC_ERROR = '历史同步检查曾失败，等待新一轮检查确认。';
export const DAILY_IMAGE_LIMIT_CODE = 'DAILY_IMAGE_LIMIT';
export const IMAGE_BATCH_LIMIT_CODE = 'IMAGE_BATCH_EXCEEDS_DAY';
export const IMAGE_BATCH_LIMIT_MESSAGE = '这批新增图片超过整日接收上限，等到明天也无法整包接收。请联系发布方拆分并重新签发，再由管理员手动接收。';
export const DAILY_IMAGE_LIMIT_MANUAL = '本批新增图片超过今日剩余接收额度，本批未入库，已有内容保留。北京时间次日可再接收。';
export const DAILY_IMAGE_LIMIT_AUTOMATIC = '本批新增图片超过今日剩余接收额度，本批未入库，已有内容保留。北京时间次日系统会自动再次检查。';
export const dailyImageLimitMessage=(mode:'manual'|'automatic')=>mode==='manual'?DAILY_IMAGE_LIMIT_MANUAL:DAILY_IMAGE_LIMIT_AUTOMATIC;
export const isDailyImageLimitMessage=(value:unknown)=>value===DAILY_IMAGE_LIMIT_MANUAL||value===DAILY_IMAGE_LIMIT_AUTOMATIC;
export const CONTENT_STALE_MS = 10 * 60_000;
export const WITHDRAWAL_STALE_MS = 3 * 60_000;

export function receptionStopReason(status: string, result: unknown) {
  if (status !== 'FAILED' || !result || typeof result !== 'object' || !('failureCode' in result)) return;
  if (result.failureCode === 'RECEPTION_PAUSED') return 'paused' as const;
  if (result.failureCode === 'SCHEDULE_DISABLED') return 'manual' as const;
}

type State = {
  lastSyncAt?: Date | null; lastError?: string | null;
  lastSyncAttemptAt?: Date | null; lastSyncFailedAt?: Date | null; syncError?: string | null;
  lastWithdrawalAttemptAt?: Date | null; lastWithdrawalAt?: Date | null; lastWithdrawalFailedAt?: Date | null;
  withdrawalError?: string | null; withdrawalHash?: string | null;
};
const iso = (value?: Date | null) => value?.toISOString() ?? null;
const hash = (value?: string | null) => value && /^[a-f0-9]{64}$/.test(value) ? value : null;

export function inspirationSyncStatus(state: State | null, manifestHash: string | null, enabled: boolean, configured: boolean, now = Date.now(), mode: 'manual' | 'automatic' = 'automatic', intervalMinutes = 5): InspirationSyncStatus {
  function channel(attempt: Date | null | undefined, success: Date | null | undefined, failure: Date | null | undefined, error: string | null, maxAge: number): InspirationSyncChannel {
    const status = !enabled ? 'disabled' : !configured ? 'unconfigured' : error ? 'error' : !success ? 'unknown'
      : now - success.getTime() > maxAge || success.getTime() > now + 60_000 ? 'stale' : 'healthy';
    return {state: status, lastAttemptAt: iso(attempt), lastSuccessAt: iso(success), lastFailureAt: iso(failure), error};
  }
  const contentError = state?.syncError===IMAGE_BATCH_LIMIT_CODE ? IMAGE_BATCH_LIMIT_MESSAGE
    : state?.syncError===DAILY_IMAGE_LIMIT_CODE ? dailyImageLimitMessage(mode) : state?.syncError ? CONTENT_SYNC_ERROR : state?.lastError ? LEGACY_SYNC_ERROR : null;
  return {
    // Manual reception does not promise periodic content freshness. Preserve
    // failures and clock-skew detection; withdrawal freshness remains mandatory.
    content: channel(state?.lastSyncAttemptAt, state?.lastSyncAt, state?.lastSyncFailedAt, contentError, mode === 'manual' ? Infinity : Math.max(CONTENT_STALE_MS, (intervalMinutes + 5) * 60_000)),
    withdrawals: channel(state?.lastWithdrawalAttemptAt, state?.lastWithdrawalAt, state?.lastWithdrawalFailedAt, state?.withdrawalError ? WITHDRAWAL_SYNC_ERROR : null, WITHDRAWAL_STALE_MS),
    activeManifestHash: hash(manifestHash), withdrawalHash: hash(state?.withdrawalHash),
  };
}
