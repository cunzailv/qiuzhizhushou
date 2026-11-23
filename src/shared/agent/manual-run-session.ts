/**
 * 半自动批量沟通「跨页面续跑」会话。
 *
 * 现场问题（2026-11-17）：半自动发两个沟通就停在 Boss 聊天页 /web/geek/chat。
 * 根因是 Boss 点「立即沟通」在某些路径下是**整页跳转**，会直接销毁 content script
 * 上下文；内存里的 for 循环、cleanupUi()、returnToJobListAfterChat() 都来不及执行，
 * 所以旧版加的 history.back() 恢复日志一次都没出现，页面就卡在聊天页了。
 *
 * 解法：把「正在跑半自动 + 来自哪个列表页 + 本次参数」落到 chrome.storage.local。
 *  - 启动半自动时写会话；
 *  - content script 在新页面 init() 时：
 *      聊天页 + 有会话 → 自动导航回来源列表页（保留会话）；
 *      列表页 + 有会话 → 清标记后重启 startApply（靠 shared applied ids 跳过已沟通岗位，天然幂等）；
 *  - 正常结束 / 用户停止 / 全局关 bot 时清会话，避免误续跑。
 */
import type { ApplyFilters } from '../types/filters'
import { log, logWarn } from '../utils/logger'

const MOD = 'ManualRunSession'
export const MANUAL_RUN_SESSION_KEY = 'aibot_manual_run_session'

export type ManualRunMode = 'batch' | 'recommend'

export interface ManualRunSession {
  sourceUrl: string
  mode: ManualRunMode
  filters: ApplyFilters | null
  startedAt: number
}

/** 存储键与字段都做校验，避免旧数据 / 脏数据导致误跳转 */
export function isValidManualRunSession(value: unknown): value is ManualRunSession {
  if (!value || typeof value !== 'object') return false
  const s = value as Partial<ManualRunSession>
  return (
    typeof s.sourceUrl === 'string' &&
    s.sourceUrl.length > 0 &&
    (s.mode === 'batch' || s.mode === 'recommend')
  )
}

export async function saveManualRunSession(input: {
  sourceUrl: string
  mode: ManualRunMode
  filters?: ApplyFilters | null
}): Promise<void> {
  try {
    const session: ManualRunSession = {
      sourceUrl: input.sourceUrl,
      mode: input.mode,
      filters: input.filters ?? null,
      startedAt: Date.now(),
    }
    await chrome.storage.local.set({ [MANUAL_RUN_SESSION_KEY]: session })
    log(MOD, 'save', `mode=${session.mode} url=${session.sourceUrl}`)
  } catch (err) {
    // 写不进去最多退化成旧行为（停在聊天页），不阻断主链路
    logWarn(MOD, 'save', '保存续跑会话失败', err)
  }
}

export async function readManualRunSession(): Promise<ManualRunSession | null> {
  try {
    const res = await chrome.storage.local.get(MANUAL_RUN_SESSION_KEY)
    const raw = res?.[MANUAL_RUN_SESSION_KEY]
    return isValidManualRunSession(raw) ? raw : null
  } catch {
    return null
  }
}

export async function clearManualRunSession(): Promise<void> {
  try {
    await chrome.storage.local.remove(MANUAL_RUN_SESSION_KEY)
  } catch {
    // 清不掉不影响主链路，最多下次多续跑一次（仍会被 applied ids 去重）
  }
}

/**
 * 纯决策：聊天页 init 时是否应跳回列表页。
 * 单独抽成纯函数便于测试；sourceUrl 自身也是聊天页时直接拒绝，避免来回跳死循环。
 */
export function shouldReturnFromChat(params: {
  isChatPage: boolean
  session: ManualRunSession | null
}): boolean {
  if (!params.isChatPage) return false
  const session = params.session
  if (!session || !session.sourceUrl) return false
  return !isChatUrl(session.sourceUrl)
}

/** 列表页 init 时是否应自动续跑 */
export function shouldResumeOnListPage(params: {
  isListPage: boolean
  session: ManualRunSession | null
}): boolean {
  if (!params.isListPage) return false
  const session = params.session
  if (!session || !session.sourceUrl) return false
  return !isChatUrl(session.sourceUrl)
}

export function isChatUrl(url: string): boolean {
  if (!url) return false
  return /\/(?:chat|im|message|messages|conversation)(?:\/|\?|#|$)/i.test(url)
}
