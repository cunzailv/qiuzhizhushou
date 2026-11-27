import { describe, it, expect } from 'vitest'
import {
  buildCacheKey,
  clearAiResponseCache,
  getCachedResponse,
  parseFallbackModels,
  resolveCandidates,
  setCachedResponse,
  shouldFallback,
  type GatewaySettings,
} from '../src/shared/ai/model-gateway'

const settings: GatewaySettings = {
  baseUrl: 'https://api.test/v1',
  apiKey: 'key',
  modelName: 'model-a',
  presetId: 'custom',
  fallbackModels: ['model-b'],
  cacheEnabled: true,
  cacheTtlSeconds: 600,
}

describe('轻量模型网关', () => {
  it('解析多种备用模型配置', () => {
    expect(parseFallbackModels('model-b, model-c\nmodel-d')).toEqual(['model-b', 'model-c', 'model-d'])
    expect(parseFallbackModels(['model-b', ' ', 'model-c'])).toEqual(['model-b', 'model-c'])
  })

  it('候选链保持同供应商并去重', () => {
    const candidates = resolveCandidates({ ...settings, fallbackModels: ['model-a', 'model-b', 'model-b'] })
    expect(candidates.map((c) => c.modelName)).toEqual(['model-a', 'model-b'])
    expect(candidates[0].fallback).toBe(false)
    expect(candidates[1].fallback).toBe(true)
    expect(candidates.every((c) => c.baseUrl === settings.baseUrl && c.apiKey === settings.apiKey)).toBe(true)
  })

  it('只对可恢复错误 fallback', () => {
    expect(shouldFallback(429, 'rate limit')).toBe(true)
    expect(shouldFallback(500, 'boom')).toBe(true)
    expect(shouldFallback(404, 'model not exist')).toBe(true)
    expect(shouldFallback(401, 'invalid api key')).toBe(false)
    expect(shouldFallback(402, 'insufficient balance')).toBe(false)
    expect(shouldFallback(400, 'bad request')).toBe(false)
  })

  it('缓存键稳定且对内容敏感', () => {
    const params = {
      baseUrl: 'https://api.test/v1/',
      modelName: 'model-a',
      systemPrompt: 'sys',
      userMessage: 'user',
      temperature: 0.3,
      maxTokens: 1500,
    }
    const key1 = buildCacheKey(params)
    expect(buildCacheKey(params)).toBe(key1)
    expect(buildCacheKey({ ...params, userMessage: 'other' })).not.toBe(key1)
  })

  it('L1 缓存可读写并可清空', () => {
    clearAiResponseCache()
    setCachedResponse('k1', 'hello', 600)
    expect(getCachedResponse('k1')).toBe('hello')
    clearAiResponseCache()
    expect(getCachedResponse('k1')).toBeUndefined()
  })
})
