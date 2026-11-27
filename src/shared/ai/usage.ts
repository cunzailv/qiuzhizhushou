import type { AiUsageRecord, AiUsageSummary, TokenUsage } from '../types/ai-usage'

/** 仅用于成本展示，汇率可在后续改成设置项 */
const USD_CNY_RATE = 7.2

/** 内置参考单价（USD / 1M tokens）。未命中的模型不臆造价格，只记 token。 */
const MODEL_PRICES: Record<string, { input: number; output: number }> = {
  'Qwen/Qwen2.5-7B-Instruct': { input: 0, output: 0 },
  'deepseek-flash': { input: 0.07, output: 0.27 },
  'deepseek-v4-pro': { input: 0.28, output: 1.12 },
  'qwen-plus': { input: 0.12, output: 0.4 },
  'moonshot-v1-8k': { input: 0.12, output: 0.12 },
  'glm-4-plus': { input: 0.14, output: 0.14 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
}

function nonNegativeInt(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0
}

/** 兼容 OpenAI / Anthropic 风格 usage 字段 */
export function extractTokenUsage(data: unknown): TokenUsage | null {
  if (!data || typeof data !== 'object') return null
  const usage = (data as Record<string, unknown>).usage
  if (!usage || typeof usage !== 'object') return null
  const u = usage as Record<string, unknown>

  const prompt = nonNegativeInt(u.prompt_tokens ?? u.input_tokens)
  const completion = nonNegativeInt(u.completion_tokens ?? u.output_tokens)
  const total = nonNegativeInt(u.total_tokens) || prompt + completion
  if (!prompt && !completion && !total) return null

  return {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: total,
    estimated: false,
  }
}

/** 无 usage 返回时的兜底估算，明确标记为估算 */
export function estimateTextTokens(text: string): number {
  return Math.max(1, Math.ceil((text || '').length / 1.5))
}

export function estimateUsageCost(
  modelName: string,
  usage: TokenUsage,
  free = false,
): { costUsd: number; costCny: number; known: boolean } {
  if (free) return { costUsd: 0, costCny: 0, known: true }

  const key = String(modelName || '').toLowerCase()
  const price = MODEL_PRICES[modelName]
    || Object.entries(MODEL_PRICES).find(([name]) => key.includes(name.toLowerCase()))?.[1]

  if (!price) return { costUsd: 0, costCny: 0, known: false }

  const usd = (usage.promptTokens * price.input + usage.completionTokens * price.output) / 1_000_000
  return { costUsd: usd, costCny: usd * USD_CNY_RATE, known: true }
}

function dayString(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10)
}

export function summarizeUsage(records: AiUsageRecord[], days = 7): AiUsageSummary {
  const cutoff = Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000
  const inWindow = records.filter((r) => r.at >= cutoff)
  const byFeature = new Map<string, { feature: string; calls: number; totalTokens: number; costCny: number }>()

  const summary: AiUsageSummary = {
    calls: inWindow.length,
    cachedCalls: 0,
    fallbackCalls: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    costCny: 0,
    byFeature: [],
  }

  for (const r of inWindow) {
    summary.promptTokens += r.promptTokens || 0
    summary.completionTokens += r.completionTokens || 0
    summary.totalTokens += r.totalTokens || 0
    summary.costUsd += r.costUsd || 0
    summary.costCny += r.costCny || 0
    if (r.cached) summary.cachedCalls++
    if (r.fallback) summary.fallbackCalls++

    const feature = r.feature || 'general'
    const row = byFeature.get(feature) || { feature, calls: 0, totalTokens: 0, costCny: 0 }
    row.calls++
    row.totalTokens += r.totalTokens || 0
    row.costCny += r.costCny || 0
    byFeature.set(feature, row)
  }

  summary.byFeature = [...byFeature.values()].sort((a, b) => b.calls - a.calls)
  return summary
}

export { dayString }
