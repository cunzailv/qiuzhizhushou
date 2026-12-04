// 关键路径异常可观测化 · 回归测试
//
// 背景：settings-store / queue-store / planner / api-client 里的 catch 过去全是空的，
// 导致「改了设置没生效」「AI 一直降级但没人知道」这类问题完全无从排查。
// 改造原则：保留原有降级行为（绝不改成抛错中断主链路），只补一条留痕。
//
// 这里用「让 storage 主动抛错」的方式验证：
//   1. 留痕确实落进了诊断中心（listErrors 读得到）
//   2. 主链路的降级行为完全没变（不抛错、返回值与旧版一致）
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { db } from '../src/shared/db/index'
import { listErrors, clearErrors, resetErrorDedupeState, recordError } from '../src/shared/db/error-store'
import type { PlanningContext } from '../src/shared/agent/planner'
import type { Campaign } from '../src/shared/agent/queue-store'

let store: Record<string, any>
/** 置为 true 时，chrome.storage.local 的 get/set 一律抛错 */
let failStorage: boolean

beforeEach(async () => {
  store = {}
  failStorage = false
  resetErrorDedupeState()
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (keys: string | string[] | null) => {
          if (failStorage) throw new Error('storage 配额已满（模拟）')
          if (keys === null) return { ...store }
          if (typeof keys === 'string') return { [keys]: store[keys] }
          const res: Record<string, any> = {}
          for (const k of keys) res[k] = store[k]
          return res
        }),
        set: vi.fn(async (obj: Record<string, any>) => {
          if (failStorage) throw new Error('storage 配额已满（模拟）')
          Object.assign(store, obj)
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          if (failStorage) throw new Error('storage 配额已满（模拟）')
          for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k]
        }),
      },
    },
    // 模拟真实 background：收到 RECORD_ERROR 转发后落进扩展域 Dexie。
    // 两个要点：
    // 1) 不能只返回 { success: true } —— 那样留痕「送达」了却没落库，listErrors 读不到
    // 2) 必须先 resetErrorDedupeState()：background 是独立的模块实例，拥有自己的去重表。
    //    若复用调用方的去重状态，reportError 已判过一次、这里再判一次会命中同一签名，
    //    把整条错误吞掉 —— 那是 mock 造成的假失败，不是真实行为。
    runtime: {
      sendMessage: vi.fn(async (msg: any) => {
        if (msg?.type !== 'RECORD_ERROR') return { success: false }
        resetErrorDedupeState()
        await recordError(msg.payload)
        return { success: true }
      }),
    },
  })
  await db.open()
  await clearErrors()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** 留痕是 fire-and-forget，需要让出微任务队列 */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve()
  await new Promise((r) => setTimeout(r, 10))
}

/** 构造最小可用的规划上下文（与 tests/planner.test.ts 保持一致） */
function makePlanningContext(): PlanningContext {
  return {
    sampleSize: 20,
    replyRate: 5,
    review: {
      period: '近 1 周',
      total: 20,
      funnel: { total: 20, read: 1, communicating: 0, interview: 0, hired: 0, rejected: 0, pending: 19 },
      replyRate: 5,
      byTitle: [{ title: 'PHP后端', count: 8, replyRate: 0 }],
      suggestions: ['整体回复率偏低：优先优化打招呼语与目标岗位筛选'],
      calibration: { suggested: false, message: '样本不足' },
    },
    experiences: [],
    policy: null,
    campaign: {} as unknown as Campaign,
  }
}

describe('设置存储：权威源故障必须留痕，且降级行为不变', () => {
  it('setSetting 写 chrome.storage 失败 → 留痕，且不向调用方抛错', async () => {
    const { setSetting } = await import('../src/shared/db/settings-store')
    failStorage = true

    // 主链路行为不变：写入失败不抛错
    await expect(setSetting('dailyLimit', 30)).resolves.toBeUndefined()

    await flush()
    const errors = await listErrors(20)
    const hit = errors.find((e) => e.source === 'settings-store' && e.message.includes('写入失败'))
    expect(hit, '权威源写入失败必须有留痕').toBeTruthy()
    expect(hit!.context).toContain('dailyLimit')
  })

  it('getSetting 读 chrome.storage 失败 → 留痕，且仍返回默认值', async () => {
    const { getSetting } = await import('../src/shared/db/settings-store')
    failStorage = true

    // 用一个从未写过的 key：若用前一个用例写过的 key，Dexie 兜底会正确返回旧值，
    // 那是降级链路在正常工作，不是缺陷。
    // 主链路行为不变：读失败退化为默认值，绝不抛错
    await expect(getSetting('neverWrittenKey', 42)).resolves.toBe(42)

    await flush()
    const errors = await listErrors(20)
    expect(errors.some((e) => e.source === 'settings-store')).toBe(true)
  })

  it('存储正常时不得产生任何噪音留痕', async () => {
    const { getSetting, setSetting } = await import('../src/shared/db/settings-store')

    await setSetting('dailyLimit', 30)
    expect(await getSetting('dailyLimit', 0)).toBe(30)

    await flush()
    const errors = await listErrors(20)
    expect(errors.filter((e) => e.source === 'settings-store')).toHaveLength(0)
  })

  it('高频失败被去重，不会刷爆诊断中心', async () => {
    const { setSetting } = await import('../src/shared/db/settings-store')
    failStorage = true

    for (let i = 0; i < 30; i++) await setSetting('dailyLimit', i)
    await flush()

    const errors = await listErrors(50)
    const count = errors.filter((e) => e.source === 'settings-store').length
    expect(count, '同一次故障重复 30 次应被去重窗口收敛').toBeLessThanOrEqual(2)
  })
})

describe('AI 失败标记：写不进去必须留痕', () => {
  it('markAiFailure 存储失败 → 留痕，且不抛错', async () => {
    const { markAiFailure } = await import('../src/shared/ai/api-client')
    failStorage = true

    await expect(markAiFailure('network', 'Failed to fetch', 'deepseek-flash')).resolves.toBeUndefined()

    await flush()
    const errors = await listErrors(20)
    const hit = errors.find((e) => e.source === 'ai.failure-mark')
    expect(hit, 'AI 降级提示的唯一来源写失败，必须留痕').toBeTruthy()
    expect(hit!.message).toContain('设置页将无法提示 AI 降级')
  })
})

describe('规划器：LLM 失败降级必须留痕', () => {
  it('叙事生成抛错 → 降级为本地结论并留痕', async () => {
    vi.doMock('../src/shared/ai/api-client', () => ({
      chatCompletion: vi.fn(async () => { throw new Error('未配置 API Key') }),
    }))
    const { planNextCycle } = await import('../src/shared/agent/planner')

    const result = await planNextCycle(makePlanningContext())

    // 主链路行为不变：仍能产出结论，且来源标记为本地规则
    expect(result).toBeTruthy()
    expect(result.source).toBe('local_rules')
    expect(result.summary).toBeTruthy()

    await flush()
    const errors = await listErrors(20)
    const hit = errors.find((e) => e.source === 'planner')
    expect(hit, 'LLM 降级必须留痕，否则用户不知道 AI 没通').toBeTruthy()
    expect(hit!.message).toContain('降级为本地结论')

    vi.doUnmock('../src/shared/ai/api-client')
  })
})
