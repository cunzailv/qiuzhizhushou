import { describe, it, expect } from 'vitest'
import {
  estimateTextTokens,
  estimateUsageCost,
  extractTokenUsage,
  summarizeUsage,
} from '../src/shared/ai/usage'
import type { AiUsageRecord } from '../src/shared/types/ai-usage'

function record(over: Partial<AiUsageRecord> = {}): AiUsageRecord {
  return {
    at: Date.now(),
    date: new Date().toISOString().slice(0, 10),
    traceId: 'trace-1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
    presetId: 'siliconflow',
    feature: 'match',
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150,
    estimatedTokens: false,
    costUsd: 0,
    costCny: 0,
    costKnown: true,
    cached: false,
    fallback: false,
    ...over,
  }
}

describe('AI usage 纯函数', () => {
  it('读取 OpenAI 风格 usage', () => {
    const usage = extractTokenUsage({
      usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
    })
    expect(usage).toEqual({ promptTokens: 12, completionTokens: 8, totalTokens: 20, estimated: false })
  })

  it('读取 Anthropic 风格 usage', () => {
    const usage = extractTokenUsage({ usage: { input_tokens: 30, output_tokens: 7 } })
    expect(usage?.promptTokens).toBe(30)
    expect(usage?.completionTokens).toBe(7)
    expect(usage?.totalTokens).toBe(37)
  })

  it('无 usage 时字符估算并有下限', () => {
    expect(estimateTextTokens('abc')).toBe(2)
    expect(estimateTextTokens('')).toBe(1)
  })

  it('免费模型成本为 0 且已知', () => {
    const usage = extractTokenUsage({ usage: { prompt_tokens: 1000, completion_tokens: 1000 } })!
    const cost = estimateUsageCost('Qwen/Qwen2.5-7B-Instruct', usage, true)
    expect(cost).toEqual({ costUsd: 0, costCny: 0, known: true })
  })

  it('内置计价模型返回非零美元与人民币估算', () => {
    const usage = extractTokenUsage({ usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 } })!
    const cost = estimateUsageCost('deepseek-flash', usage)
    expect(cost.known).toBe(true)
    expect(cost.costUsd).toBeGreaterThan(0)
    expect(cost.costCny).toBeGreaterThan(cost.costUsd)
  })

  it('未知模型不臆造价格', () => {
    const usage = extractTokenUsage({ usage: { prompt_tokens: 100, completion_tokens: 100 } })!
    expect(estimateUsageCost('some-unknown-model', usage)).toEqual({ costUsd: 0, costCny: 0, known: false })
  })

  it('汇总按时间窗口过滤并按功能归集', () => {
    const now = Date.now()
    const summary = summarizeUsage([
      record({ at: now - 1000, feature: 'match', cached: true, costCny: 0.1 }),
      record({ at: now - 2000, feature: 'match', fallback: true, totalTokens: 300, costCny: 0.2 }),
      record({ at: now - 9 * 24 * 3600 * 1000, feature: 'old', totalTokens: 9999 }),
    ], 7)

    expect(summary.calls).toBe(2)
    expect(summary.cachedCalls).toBe(1)
    expect(summary.fallbackCalls).toBe(1)
    expect(summary.totalTokens).toBe(450)
    expect(summary.costCny).toBeCloseTo(0.3)
    expect(summary.byFeature.map((f) => f.feature)).toEqual(['match'])
    expect(summary.byFeature[0].calls).toBe(2)
  })
})
