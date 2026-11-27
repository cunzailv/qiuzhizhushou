import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { db } from '../src/shared/db/index'
import { chatCompletion } from '../src/shared/ai/api-client'
import { clearAiResponseCache } from '../src/shared/ai/model-gateway'

vi.mock('../src/shared/db/settings-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/db/settings-store')>()
  const map: Record<string, unknown> = {
    apiKey: 'test-key',
    modelPreset: 'custom',
    apiBaseUrl: 'https://api.test/v1',
    modelName: 'model-a',
    aiFallbackModels: 'model-b',
    aiCacheEnabled: true,
    aiCacheTtlSeconds: 600,
  }
  return {
    ...actual,
    getSetting: vi.fn(async (key: string, defaultValue?: unknown) => (
      map[key] !== undefined ? map[key] : defaultValue
    )),
  }
})

vi.mock('../src/shared/ai/ai-budget', () => ({
  consumeAiCall: vi.fn(async () => 10),
  getAiBudgetLimit: vi.fn(async () => 100),
  getAiUsageToday: vi.fn(async () => 0),
}))

function jsonResponse(content: string): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

beforeAll(async () => {
  await db.open()
})

beforeEach(() => {
  clearAiResponseCache()
})

describe('模型网关集成', () => {
  it('429 时切换到备用模型', async () => {
    const models: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      models.push(body.model)
      if (models.length === 1) return new Response('rate limit', { status: 429 })
      return jsonResponse('fallback-ok')
    }))

    const result = await chatCompletion('sys', 'user', 0.3, { feature: 'match' })
    expect(result).toBe('fallback-ok')
    expect(models).toEqual(['model-a', 'model-b'])
    vi.unstubAllGlobals()
  })

  it('相同请求命中缓存，不再发第二次请求', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++
      return jsonResponse('cached-ok')
    }))

    const first = await chatCompletion('sys', 'same-user', 0.3, { feature: 'match' })
    const second = await chatCompletion('sys', 'same-user', 0.3, { feature: 'match' })

    expect(first).toBe('cached-ok')
    expect(second).toBe('cached-ok')
    expect(calls).toBe(1)
    vi.unstubAllGlobals()
  })

  it('401 不切备用模型，直接失败', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++
      return new Response('invalid key', { status: 401 })
    }))

    const result = await chatCompletion('sys', 'auth-user', 0.3, { feature: 'match' })
    expect(result).toBe('')
    expect(calls).toBe(1)
    vi.unstubAllGlobals()
  })
})
