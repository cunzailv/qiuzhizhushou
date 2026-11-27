/** 轻量模型网关：别名解析、同供应商 fallback、L1 响应缓存、traceId */

export interface GatewaySettings {
  baseUrl: string
  apiKey: string
  modelName: string
  presetId: string
  fallbackModels: string[]
  cacheEnabled: boolean
  cacheTtlSeconds: number
}

export interface GatewayCandidate {
  baseUrl: string
  apiKey: string
  modelName: string
  presetId: string
  fallback: boolean
}

export function parseFallbackModels(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v).trim()).filter(Boolean)
  }
  return String(raw || '')
    .split(/[,，\n;；|]+/)
    .map((v) => v.trim())
    .filter(Boolean)
}

/** 候选链：主模型 + 同 baseUrl / 同 key 的备用模型，绝不跨供应商乱用密钥 */
export function resolveCandidates(settings: GatewaySettings): GatewayCandidate[] {
  const models = [settings.modelName, ...settings.fallbackModels]
  const unique = [...new Set(models.filter(Boolean))]
  return unique.map((modelName, index) => ({
    baseUrl: settings.baseUrl,
    apiKey: settings.apiKey,
    modelName,
    presetId: settings.presetId,
    fallback: index > 0,
  }))
}

/** 仅对可恢复错误做 fallback；401/403/402 不换模型，避免掩盖配置问题 */
export function shouldFallback(status: number, errorText: string): boolean {
  if (status === 429 || status >= 500) return true
  const looksLikeModelError =
    (status === 400 || status === 404) &&
    /(model|模型|not.?exist|invalid|does not exist)/i.test(errorText)
  return looksLikeModelError
}

/** FNV-1a：稳定、无依赖、适合本地缓存键 */
function hash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

export function buildCacheKey(params: {
  baseUrl: string
  modelName: string
  systemPrompt: string
  userMessage: string
  temperature: number
  maxTokens: number
}): string {
  const raw = JSON.stringify([
    params.baseUrl.replace(/\/$/, ''),
    params.modelName,
    params.systemPrompt,
    params.userMessage,
    params.temperature,
    params.maxTokens,
  ])
  return `ai:v1:${hash(raw)}`
}

const cache = new Map<string, { expiresAt: number; value: string }>()

export function getCachedResponse(key: string): string | undefined {
  const hit = cache.get(key)
  if (!hit) return undefined
  if (hit.expiresAt <= Date.now()) {
    cache.delete(key)
    return undefined
  }
  return hit.value
}

export function setCachedResponse(key: string, value: string, ttlSeconds: number): void {
  const ttl = Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : 600
  cache.set(key, { expiresAt: Date.now() + ttl * 1000, value })
}

export function clearAiResponseCache(): void {
  cache.clear()
}

export function createTraceId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    // ignore
  }
  return `trace-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
