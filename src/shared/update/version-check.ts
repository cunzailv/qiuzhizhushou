/**
 * 版本检查：多源拉取 GitHub 上的 version.json，对比本地 manifest 版本。
 *
 * 设计要点：
 * - 国内访问 GitHub 不稳定，故按「jsDelivr CDN → raw.githubusercontent → GitHub API」顺序降级；
 * - 全部失败时静默返回 null，不阻断扩展任何功能（更新检查永远是旁路能力）；
 * - 结果缓存到 chrome.storage.local，避免每次开设置页都打网络；
 * - 纯函数 compareVersions / parseVersion 可单测，不依赖浏览器环境。
 */

export interface VersionManifest {
  version: string
  releasedAt?: string
  title?: string
  changelog?: Array<{ type: string; text: string }>
  updateCommand?: string
  repository?: string
}

export interface UpdateCheckResult {
  current: string
  latest: string | null
  hasUpdate: boolean
  manifest: VersionManifest | null
  checkedAt: number
  source?: string
  error?: string
}

const CACHE_KEY = 'update_check_cache'
const CACHE_TTL_MS = 6 * 60 * 60 * 1000 // 6 小时

const SOURCES: Array<{ name: string; url: string }> = [
  { name: 'jsdelivr', url: 'https://cdn.jsdelivr.net/gh/cunzailv/qiuzhizhushou@main/public/version.json' },
  { name: 'raw', url: 'https://raw.githubusercontent.com/cunzailv/qiuzhizhushou/main/public/version.json' },
  { name: 'github-api', url: 'https://api.github.com/repos/cunzailv/qiuzhizhushou/contents/public/version.json' },
]

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)/

/** 解析版本号为 [major, minor, patch]；无法解析返回 null */
export function parseVersion(input: string | null | undefined): [number, number, number] | null {
  if (typeof input !== 'string') return null
  const match = VERSION_RE.exec(input.trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/**
 * 语义化版本比较：a > b 返回 1，a < b 返回 -1，相等返回 0。
 * 非法版本视为「更旧」，避免脏数据误报新版本。
 */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): number {
  const va = parseVersion(a)
  const vb = parseVersion(b)
  if (!va && !vb) return 0
  if (!va) return -1
  if (!vb) return 1
  for (let i = 0; i < 3; i++) {
    if (va[i] > vb[i]) return 1
    if (va[i] < vb[i]) return -1
  }
  return 0
}

/** 读取本地扩展版本（manifest.json 的 version），非扩展环境回退 unknown */
export function getLocalVersion(): string {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.getManifest) {
      return chrome.runtime.getManifest().version || 'unknown'
    }
  } catch { /* ignore */ }
  return 'unknown'
}

function normalizeManifest(raw: unknown, source: string): VersionManifest | null {
  if (!raw || typeof raw !== 'object') return null
  let data = raw as Record<string, unknown>
  // GitHub Contents API 返回 base64 编码的 content
  if (source === 'github-api' && typeof data.content === 'string') {
    try {
      const decoded = atob(data.content.replace(/\s/g, ''))
      data = JSON.parse(decoded) as Record<string, unknown>
    } catch { return null }
  }
  if (typeof data.version !== 'string' || !parseVersion(data.version)) return null
  return {
    version: data.version,
    releasedAt: typeof data.releasedAt === 'string' ? data.releasedAt : undefined,
    title: typeof data.title === 'string' ? data.title : undefined,
    changelog: Array.isArray(data.changelog)
      ? data.changelog.filter((x): x is { type: string; text: string } =>
          !!x && typeof x === 'object' && typeof (x as { text?: unknown }).text === 'string')
      : undefined,
    updateCommand: typeof data.updateCommand === 'string' ? data.updateCommand : undefined,
    repository: typeof data.repository === 'string' ? data.repository : undefined,
  }
}

async function fetchJson(url: string, timeoutMs = 8000): Promise<unknown> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return await res.json()
}

/** 真正走网络依次尝试各数据源；全部失败返回 null */
export async function fetchLatestManifest(): Promise<{ manifest: VersionManifest; source: string } | null> {
  for (const src of SOURCES) {
    try {
      const raw = await fetchJson(src.url)
      const manifest = normalizeManifest(raw, src.name)
      if (manifest) return { manifest, source: src.name }
    } catch { /* 换下一个源 */ }
  }
  return null
}

function storage(): chrome.storage.LocalStorageArea | null {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) return chrome.storage.local
  } catch { /* ignore */ }
  return null
}

export async function readCachedCheck(): Promise<UpdateCheckResult | null> {
  const area = storage()
  if (!area) return null
  try {
    const res = await area.get(CACHE_KEY)
    const cached = res[CACHE_KEY] as UpdateCheckResult | undefined
    if (!cached || typeof cached.checkedAt !== 'number') return null
    return cached
  } catch { return null }
}

export async function writeCachedCheck(result: UpdateCheckResult): Promise<void> {
  const area = storage()
  if (!area) return
  try { await area.set({ [CACHE_KEY]: result }) } catch { /* ignore */ }
}

/**
 * 检查更新。force=true 跳过缓存直接打网络。
 * 网络失败时：有缓存返回缓存（标注 error），无缓存返回「当前版本 + hasUpdate=false」。
 */
export async function checkForUpdate(force = false): Promise<UpdateCheckResult> {
  const current = getLocalVersion()
  const fallback: UpdateCheckResult = { current, latest: null, hasUpdate: false, manifest: null, checkedAt: Date.now() }

  if (!force) {
    const cached = await readCachedCheck()
    if (cached && Date.now() - cached.checkedAt < CACHE_TTL_MS) return cached
  }

  const found = await fetchLatestManifest()
  if (!found) {
    const cached = await readCachedCheck()
    return { ...(cached || fallback), current, checkedAt: Date.now(), error: '暂时无法连接更新源（网络受限），已跳过检查' }
  }

  const result: UpdateCheckResult = {
    current,
    latest: found.manifest.version,
    hasUpdate: compareVersions(found.manifest.version, current) > 0,
    manifest: found.manifest,
    checkedAt: Date.now(),
    source: found.source,
  }
  await writeCachedCheck(result)
  return result
}

/** 记录/读取「已通知过的新版本」，避免同版本反复弹通知 */
const NOTIFIED_KEY = 'update_notified_version'
export async function getNotifiedVersion(): Promise<string | null> {
  const area = storage()
  if (!area) return null
  try {
    const res = await area.get(NOTIFIED_KEY)
    return (res[NOTIFIED_KEY] as string) || null
  } catch { return null }
}
export async function setNotifiedVersion(version: string): Promise<void> {
  const area = storage()
  if (!area) return
  try { await area.set({ [NOTIFIED_KEY]: version }) } catch { /* ignore */ }
}
