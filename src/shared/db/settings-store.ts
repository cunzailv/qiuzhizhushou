import { db } from './index'
import { reportErrorAsync } from './error-report'
import type { CandidateProfilePreferences } from '../types/candidate-profile'
import { DEFAULT_CANDIDATE_PREFERENCES } from '../types/candidate-profile'
import { DEFAULT_SAFETY_PROFILE, type SafetyProfileId } from '../types/safety-preset'

// 重要：content script 里的 IndexedDB 属于「网页域」（如 zhipin.com），
// 与 popup/options（扩展域）不是同一个数据库，直接用 Dexie 读设置会读不到。
// 因此设置采用双写：Dexie（扩展页面内的历史兼容）+ chrome.storage.local（全上下文共享）。
// 读取时优先 chrome.storage.local，保证 content script 拿到的是用户真实配置。

const STORAGE_PREFIX = 'setting_'

function storageKey(key: string): string {
  return `${STORAGE_PREFIX}${key}`
}

function hasChromeStorage(): boolean {
  try {
    return typeof chrome !== 'undefined' && !!chrome.storage?.local
  } catch {
    return false
  }
}

// ── 设置读写的异常留痕 ───────────────────────────────────────────────
// 过去这些 catch 全是空的，导致「改了设置没生效」这类问题完全无从排查：
// chrome.storage.local 是权威源，它一旦读写失败，扩展会静默地拿默认值继续跑，
// 用户看到的就是「配置丢了 / 改了没用」，而诊断中心里一条记录都没有。
// 这里统一留痕；去重窗口取 5 分钟，因为 getSetting 在主链路上调用极频繁，
// 不去重会把真正的异常淹没在同一条噪音里。
const SETTINGS_ERROR_DEDUPE_MS = 5 * 60_000

/** 记录一次设置存储异常（永不影响主链路，绝不抛错） */
function noteSettingsError(op: 'read' | 'write' | 'migrate', key: string, err: unknown): void {
  reportErrorAsync({
    source: 'settings-store',
    message: `设置${op === 'read' ? '读取' : op === 'write' ? '写入' : '迁移'}失败：${key}`,
    stack: err instanceof Error ? err.stack : undefined,
    context: JSON.stringify({ op, key, reason: err instanceof Error ? err.message : String(err) }),
    dedupeWindowMs: SETTINGS_ERROR_DEDUPE_MS,
  })
}

export async function getSetting<T>(key: string, defaultValue: T): Promise<T> {
  // 1) 优先读 chrome.storage.local（popup / options / content / background 一致）
  if (hasChromeStorage()) {
    try {
      const res = await chrome.storage.local.get(storageKey(key))
      const value = res[storageKey(key)]
      if (value !== undefined) return value as T
    } catch (err) {
      // 权威源读取失败：会退化成下面的 Dexie（content script 里是空库）→ 最终拿到默认值。
      // 表现为「我的设置突然全变默认了」，必须留痕。
      noteSettingsError('read', key, err)
    }
  }

  // 2) 回退 Dexie（兼容旧数据；content script 中此处为页面域 DB，通常为空）
  try {
    const result = await db.settings.get(key)
    if (result) {
      // 迁移：把旧值镜像到 chrome.storage.local，之后 content script 也能读到
      if (hasChromeStorage()) {
        chrome.storage.local.set({ [storageKey(key)]: result.value })
          .catch((err) => noteSettingsError('write', key, err))
      }
      return result.value as T
    }
  } catch (err) {
    noteSettingsError('read', `dexie:${key}`, err)
  }
  return defaultValue
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  // 双写：Dexie + chrome.storage.local
  try {
    await db.settings.put({ key, value })
  } catch (err) {
    // content script 中写入页面域 DB 失败属预期行为（网页域库与扩展域不互通），
    // 但在扩展页面里失败就不正常了 —— 统一留痕，交给诊断中心判断上下文。
    noteSettingsError('write', `dexie:${key}`, err)
  }
  if (hasChromeStorage()) {
    try {
      await chrome.storage.local.set({ [storageKey(key)]: value })
    } catch (err) {
      // 最危险的一种：权威源写入失败 → 用户刚改的配置永久丢失且无人知晓
      noteSettingsError('write', key, err)
    }
  }
}

export async function getAllSettings(): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {}

  // 先取 Dexie 旧数据
  try {
    const all = await db.settings.toArray()
    for (const item of all) {
      result[item.key] = item.value
    }
  } catch (err) {
    noteSettingsError('read', 'dexie:*', err)
  }

  // 再用 chrome.storage.local 覆盖（更权威）
  if (hasChromeStorage()) {
    try {
      const stored = await chrome.storage.local.get(null)
      for (const [k, v] of Object.entries(stored)) {
        if (k.startsWith(STORAGE_PREFIX)) {
          result[k.slice(STORAGE_PREFIX.length)] = v
        }
      }
    } catch (err) {
      noteSettingsError('read', '*', err)
    }
  }
  return result
}

/**
 * 迁移工具：把 Dexie 中的历史设置全量镜像到 chrome.storage.local。
 * 在扩展页面（popup / options）启动时调用一次，确保 content script 能读到旧设置。
 */
export async function syncSettingsToSharedStorage(): Promise<void> {
  if (!hasChromeStorage()) return
  try {
    const all = await db.settings.toArray()
    if (all.length === 0) return
    const existing = await chrome.storage.local.get(all.map((i) => storageKey(i.key)))
    const patch: Record<string, unknown> = {}
    for (const item of all) {
      if (existing[storageKey(item.key)] === undefined) {
        patch[storageKey(item.key)] = item.value
      }
    }
    if (Object.keys(patch).length > 0) {
      await chrome.storage.local.set(patch)
    }
  } catch (err) {
    // 迁移失败意味着老用户的配置在 content script 里永远读不到
    noteSettingsError('migrate', '*', err)
  }
}

const CANDIDATE_PREFS_KEY = 'candidate_profile_preferences'

/** 获取求职者画像与底线配置 */
export async function getCandidatePreferences(): Promise<CandidateProfilePreferences> {
  const saved = await getSetting<Partial<CandidateProfilePreferences> | null>(
    CANDIDATE_PREFS_KEY,
    null,
  )
  if (!saved) return { ...DEFAULT_CANDIDATE_PREFERENCES }
  return {
    ...DEFAULT_CANDIDATE_PREFERENCES,
    ...saved,
  }
}

/** 保存求职者画像与底线配置 */
export async function saveCandidatePreferences(
  prefs: Partial<CandidateProfilePreferences>,
): Promise<CandidateProfilePreferences> {
  const current = await getCandidatePreferences()
  const updated: CandidateProfilePreferences = {
    ...current,
    ...prefs,
  }
  await setSetting(CANDIDATE_PREFS_KEY, updated)
  return updated
}

// ─────────────── 默认模型迁移（DeepSeek 旧模型名 → V4.1 Flash）───────────────
// 官方 API 现状（2026-09 起）：
//   deepseek-flash   → DeepSeek-V4.1-Flash（当前默认，支持图片）
//   deepseek-v4-pro  → DeepSeek-V4-Pro（推理旗舰）
//   deepseek-chat / deepseek-reasoner 已于 2026-07-24 停用，调用必然失败
// 这里做一次性对齐：仅当「预设仍是内置 DeepSeek」且「模型名是已停用/旧默认值」时才升级。

const MODEL_PRESET_KEY = 'modelPreset'
const MODEL_NAME_KEY = 'modelName'
const LEGACY_DEFAULT_MODEL_NAMES = [
  'deepseek-chat',
  'deepseek-reasoner',
  'deepseek-v4-flash',
  'deepseek-v4.1-flash',
  'deepseek-v4-flash-vision-exp',
  'deepseek-v4.1',
]
const CURRENT_DEFAULT_MODEL_NAME = 'deepseek-flash'

/** 把已停用/旧的默认模型名对齐到当前默认（幂等，可多次调用） */
export async function migrateDefaultModelName(): Promise<string | null> {
  const presetId = await getSetting<string>(MODEL_PRESET_KEY, 'deepseek')
  if (presetId !== 'deepseek') return null

  const currentName = await getSetting<string>(MODEL_NAME_KEY, '')
  if (!currentName) return null
  if (!LEGACY_DEFAULT_MODEL_NAMES.includes(currentName)) return null

  await setSetting(MODEL_NAME_KEY, CURRENT_DEFAULT_MODEL_NAME)
  return CURRENT_DEFAULT_MODEL_NAME
}

// ─────────────── 安全阀档位（Safety Profile）───────────────
// 只在「首次启动且本地没有任何节奏参数」时写入默认保守档；
// 老用户若已经调过 dailyLimit / minDelay 等任意一项，标记为 custom，绝不覆盖其数值。

const SAFETY_PROFILE_KEY = 'safetyProfile'
const SAFETY_PARAM_KEYS = [
  'dailyLimit',
  'minDelay',
  'maxDelay',
  'scrollDelay',
  'maxScanCount',
  'aiDailyBudget',
  'applyMode',
] as const

/**
 * 确定当前安全档位（幂等，可多次调用）。
 * - 已有 safetyProfile → 原样返回
 * - 无 safetyProfile 但存在节奏参数 → 标记 custom（老用户，保留其配置）
 * - 全空 → 写入默认（保守档）
 */
export async function resolveSafetyProfile(): Promise<SafetyProfileId> {
  const saved = await getSetting<SafetyProfileId | null>(SAFETY_PROFILE_KEY, null)
  if (saved) return saved

  const existing = await Promise.all(
    SAFETY_PARAM_KEYS.map((k) => getSetting<unknown>(k, null)),
  )
  if (existing.some((v) => v !== null && v !== undefined)) {
    await setSetting(SAFETY_PROFILE_KEY, 'custom')
    return 'custom'
  }

  await setSetting(SAFETY_PROFILE_KEY, DEFAULT_SAFETY_PROFILE)
  return DEFAULT_SAFETY_PROFILE
}
