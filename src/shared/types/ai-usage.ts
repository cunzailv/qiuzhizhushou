/** AI 调用的真实 token 用量与成本归属记录 */

export interface TokenUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  /** 接口未返回 usage 时按字符估算，UI 会标注为估算 */
  estimated: boolean
}

export interface AiUsageRecord {
  id?: number
  at: number
  date: string
  traceId: string
  model: string
  presetId: string
  feature: string
  promptTokens: number
  completionTokens: number
  totalTokens: number
  estimatedTokens: boolean
  costUsd: number
  costCny: number
  costKnown: boolean
  cached: boolean
  fallback: boolean
}

export interface AiUsageSummary {
  calls: number
  cachedCalls: number
  fallbackCalls: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  costUsd: number
  costCny: number
  byFeature: Array<{ feature: string; calls: number; totalTokens: number; costCny: number }>
}
