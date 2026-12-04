/**
 * 安全熔断锁 —— 账号被封 / 命中验证码后的**独立最高优先级停机锁**。
 *
 * 为什么要单独一套（而不是复用 userStopped）：
 * - `userStopped` 表达「用户主动关了 AIbot」，start/resume 会 setUserStopped(false) 解除；
 * - 账号被封是**平台侧安全事件**，不是用户意图。若只写 campaign.status='aborted'，
 *   任何一条 resume 路径（外部 AI RPC、残留回执、重载自愈、用户误点继续）都会把它复活，
 *   在被封账号上继续猛点，加速处罚 —— 这正是「封了还在跑」的根因。
 *
 * 规则：
 * - 命中 block / captcha → 上锁；上锁期间**所有**启动/恢复路径必须先过 `canStartAutomation`；
 * - 只有用户**显式确认账号已恢复**（面板点「解除熔断」）才能解锁；
 * - 目标必达 / 看门狗 / 外部 AI 都不得自动解锁。
 */
import type { PlatformId } from './quota'

export const SAFETY_LOCKOUT_KEY = 'aibot_safety_lockout'

export interface SafetyLockout {
  locked: boolean
  reason: 'blocked' | 'captcha' | null
  platform: PlatformId | null
  lockedAt: number | null
  note?: string
}

export const NO_LOCKOUT: SafetyLockout = {
  locked: false, reason: null, platform: null, lockedAt: null,
}

export function normalizeLockout(raw: unknown): SafetyLockout {
  if (!raw || typeof raw !== 'object') return { ...NO_LOCKOUT }
  const input = raw as Partial<SafetyLockout>
  return {
    locked: input.locked === true,
    reason: input.reason === 'blocked' || input.reason === 'captcha' ? input.reason : null,
    platform: typeof input.platform === 'string' ? (input.platform as PlatformId) : null,
    lockedAt: typeof input.lockedAt === 'number' ? input.lockedAt : null,
    note: typeof input.note === 'string' ? input.note : undefined,
  }
}

/**
 * 纯决策：当前熔断状态下能否启动/恢复自动化。
 * 单独抽出来做真值表单测，确保「上锁必拒、解锁才放行」。
 */
export function canStartAutomation(lockout: SafetyLockout): boolean {
  return !normalizeLockout(lockout).locked
}

/** 生成上锁记录（纯函数）；同一 reason+platform 复用原 lockedAt，避免重复通知刷时间 */
export function makeLockout(
  reason: 'blocked' | 'captcha',
  platform: PlatformId | null,
  now: number,
  previous?: SafetyLockout | null,
): SafetyLockout {
  const prev = normalizeLockout(previous)
  return {
    locked: true,
    reason,
    platform,
    lockedAt: prev.locked && prev.reason === reason && prev.platform === platform && prev.lockedAt
      ? prev.lockedAt
      : now,
    note: reason === 'blocked' ? '账号被平台风控受限，已熔断全部投递' : '命中安全验证码，已熔断等待人工处理',
  }
}

/** 人类可读的拒绝原因，给日志/面板/通知用 */
export function describeLockout(lockout: SafetyLockout): string {
  const l = normalizeLockout(lockout)
  if (!l.locked) return ''
  const event = l.reason === 'blocked' ? '账号受限' : l.reason === 'captcha' ? '安全验证码' : '安全事件'
  const at = l.lockedAt ? new Date(l.lockedAt).toLocaleString('zh-CN') : '未知时间'
  return `${event}（${l.platform || '未知平台'}，${at}）触发的熔断尚未解除。请到「设置 → 安全熔断」确认账号已恢复后手动解除，AIbot 不会自动在被封账号上继续投递。`
}

// ── storage 读写（扩展上下文）──
export async function readSafetyLockout(): Promise<SafetyLockout> {
  try {
    const res = await chrome.storage.local.get(SAFETY_LOCKOUT_KEY)
    return normalizeLockout(res?.[SAFETY_LOCKOUT_KEY])
  } catch { return { ...NO_LOCKOUT } }
}

export async function writeSafetyLockout(lockout: SafetyLockout): Promise<void> {
  try {
    await chrome.storage.local.set({ [SAFETY_LOCKOUT_KEY]: normalizeLockout(lockout) })
  } catch { /* 写不进去不阻断停机主流程 */ }
}

export async function engageSafetyLockout(
  reason: 'blocked' | 'captcha',
  platform: PlatformId | null,
): Promise<SafetyLockout> {
  const previous = await readSafetyLockout()
  const next = makeLockout(reason, platform, Date.now(), previous)
  await writeSafetyLockout(next)
  return next
}

export async function releaseSafetyLockout(): Promise<void> {
  try { await chrome.storage.local.remove(SAFETY_LOCKOUT_KEY) } catch { /* ignore */ }
}
