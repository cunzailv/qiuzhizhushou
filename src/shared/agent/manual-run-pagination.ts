/**
 * 半自动「自动翻页持续投」的翻页游标与关键词轮转（纯函数）。
 *
 * 现场问题（2026-11-20）：用户反馈「半自动投递几个就停」。取证发现半自动只扫当前页
 * （10 个岗位）跑完就 `status=done`，不会像全自动那样翻页/换词继续。且已投递历史
 * 818 个，当前页老岗位大多被去重 + 60 分门槛筛掉，真正沟通的没几个。
 *
 * 本模块负责决定「这一页投完后，下一站去哪个关键词 + 第几页」，口径与全自动
 * campaign-service 的关键词轮转 / 页码游标隔离保持一致（按 平台:关键词:城市）。
 * 纯函数便于测试，chrome 存储 / 导航由调用方（content）负责。
 */
import { shouldKeepCollectingOnNoSource } from './must-achieve'

export const MANUAL_PAGINATION_KEY = 'aibot_manual_pagination'
export const MAX_MANUAL_PAGE = 10
/** 连续 N 页投不出任何新沟通就停，避免空转刷屏（3 太激进：页面慢/临时风控就误停，调到 6） */
export const MAX_EMPTY_ROUNDS = 6
/** 单次半自动连投的总页次上限，防止无限跑（用户仍可随时手动停止） */
export const MAX_TOTAL_ROUNDS = 30

/** 一次翻页决策的输出 */
export interface ManualPageTarget {
  keyword: string
  page: number
  /** 新的轮次号 */
  round: number
}

/** 翻页游标（存入 chrome.storage.local） */
export interface ManualRunPagination {
  /** 关键词轮转列表（来自用户填的岗位名，已切词） */
  keywords: string[]
  /** 当前关键词下标 */
  keywordIndex: number
  /** 当前页码（1 起） */
  page: number
  /** 当前是第几轮（1 起），用于总轮次上限 */
  round: number
  /** 已连续多少页 0 新增沟通（防死循环，达到阈值即停） */
  emptyRounds: number
  /** 本轮累计沟通成功数 */
  totalApplied: number
  /** 开始时间戳 */
  startedAt: number
}

/** 把用户填的岗位名切成轮转关键词列表（去空、去重） */
export function parseKeywords(raw?: string | null): string[] {
  if (!raw) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of String(raw).split(/[,，、;；\s|]+/)) {
    const k = part.trim()
    if (k && !seen.has(k)) {
      seen.add(k)
      out.push(k)
    }
  }
  return out
}

export async function saveManualPagination(p: ManualRunPagination): Promise<void> {
  try {
    await chrome.storage.local.set({ [MANUAL_PAGINATION_KEY]: p })
  } catch { /* 存储失败最多退化为不翻页，不影响本页投递 */ }
}

export async function readManualPagination(): Promise<ManualRunPagination | null> {
  try {
    const res = await chrome.storage.local.get(MANUAL_PAGINATION_KEY)
    const raw = res?.[MANUAL_PAGINATION_KEY]
    return isValidManualPagination(raw) ? raw : null
  } catch {
    return null
  }
}

export async function clearManualPagination(): Promise<void> {
  try {
    await chrome.storage.local.remove(MANUAL_PAGINATION_KEY)
  } catch { /* 忽略 */ }
}

export function isValidManualPagination(value: unknown): value is ManualRunPagination {
  if (!value || typeof value !== 'object') return false
  const p = value as Partial<ManualRunPagination>
  return (
    Array.isArray(p.keywords) &&
    p.keywords.length > 0 &&
    p.keywords.every((k) => typeof k === 'string') &&
    Number.isInteger(p.keywordIndex) &&
    Number.isInteger(p.page) &&
    Number.isInteger(p.round) &&
    Number.isInteger(p.emptyRounds) &&
    Number.isInteger(p.totalApplied)
  )
}

export function createPagination(keywords: string[]): ManualRunPagination {
  return {
    keywords: keywords.length ? keywords : ['推荐'],
    keywordIndex: 0,
    page: 1,
    round: 1,
    emptyRounds: 0,
    totalApplied: 0,
    startedAt: Date.now(),
  }
}

/**
 * 连续空页停止阈值：至少要让用户填的每个关键词都轮到一次首屏，否则
 * 「php 开发 后端 AI全栈 AI全栈」里排在后面的 AI 词永远没机会被搜。
 */
export function effectiveEmptyLimit(keywordCount: number): number {
  // 第一个词是当前页（已在搜），再换 keywordCount-1 次覆盖全部词首屏。
  // planNextPage 内部会先给空页计数 +1 再比较，所以这里 +1 才保证每个词都轮到；
  // 单关键词时再多给 2 轮容错（页面渲染慢 / 临时风控导致的假空页）。
  return Math.max(MAX_EMPTY_ROUNDS, keywordCount + 3)
}

/**
 * 计算「下一站」——**关键词优先轮转**（用户 2026-11-20 纠正：填了 AI 关键词就得用上）。
 *
 * 旧版先在当前词翻满 MAX_MANUAL_PAGE 页才换词，导致填了 4 个词时 AI 词排在最后、
 * 又因为连续 3 页空提前停止，AI 关键词从头到尾没被搜过一次 —— 这是真 bug。
 *
 * 新规则：
 *  - 每投完一页就切到**下一个关键词的第 1 页**（4 个词的首屏各搜一遍）；
 *  - 关键词绕完一圈后，才回到第 1 个词的第 2 页，依次翻页；
 *  - 本页有沟通成功就清零 emptyRounds，否则 +1；空页数达到「关键词个数」才停，
 *    保证每个词都至少被搜过一轮；总轮次也有硬上限。
 *
 * 必达模式（`opts.mustAchieve`）：空页阈值和总轮次上限都是插件自己设的「可控参数」，
 * 目标未达成前不能拿它们当停机理由——继续换词/翻页，轮次号回卷避免无限增长。
 * 用户手动点停止由调用方的 `runStopped` 判断，必达不越过这个硬边界。
 *
 * 返回 null 表示「应当停止」。
 */
export function planNextPage(
  cur: ManualRunPagination,
  appliedThisPage: number,
  opts: { mustAchieve?: boolean } = {},
): ManualPageTarget | null {
  const emptyRounds = appliedThisPage > 0 ? 0 : cur.emptyRounds + 1
  const keepCollecting = shouldKeepCollectingOnNoSource(opts.mustAchieve === true)
  if (!keepCollecting && emptyRounds >= effectiveEmptyLimit(cur.keywords.length)) return null
  if (!keepCollecting && cur.round >= MAX_TOTAL_ROUNDS) return null

  // 关键词优先：先在本圈内换下一个词（回绕），绕满一圈才翻到第 2 页
  let keywordIndex = cur.keywordIndex + 1
  let page = cur.page
  if (keywordIndex >= cur.keywords.length) {
    keywordIndex = 0
    page = cur.page + 1
    if (page > MAX_MANUAL_PAGE) page = 1  // 全局页码封顶后循环
  }
  let round = cur.round + 1
  // 必达：达成前不因总轮次上限停机，但轮次号回卷，避免 storage 里数字无限增长
  if (keepCollecting && round > MAX_TOTAL_ROUNDS) round = 1
  return {
    keyword: cur.keywords[keywordIndex],
    page,
    round,
  }
}

/** 关键词游标的页码键：按关键词 + 城市隔离，避免换城市继承旧页码 */
export function paginationPageKey(platform: string, keyword: string, cityCode?: string | null): string {
  return `${platform}:${keyword}:${cityCode || 'all'}`
}

/**
 * 构造翻页后的搜索 URL。规则与 background/tab-manager.ts 的 getPlatformSearchUrl 保持一致，
 * 但做成零依赖纯函数，content 侧可直接调用（避免引入后台的 settings / 平台模块副作用）。
 */
export function buildManualPageUrl(
  platform: string,
  keyword: string,
  page: number,
  cityCode?: string | null,
): string {
  const q = encodeURIComponent(keyword.trim())
  const pageParam = page > 1 ? `&page=${page}` : ''
  switch (platform) {
    case 'boss':
      return `https://www.zhipin.com/web/geek/job?query=${q}${cityCode ? `&city=${cityCode}` : ''}${pageParam}`
    case 'liepin':
      return `https://www.liepin.com/zhaopin/?key=${q}${page > 1 ? `&currentPage=${page}` : ''}`
    case 'zhaopin':
      return `https://sou.zhaopin.com/?kw=${q}${page > 1 ? `&p=${page}` : ''}`
    case '51job':
      return `https://we.51job.com/pc/search?keyword=${q}${page > 1 ? `&pageNum=${page}` : ''}`
    case 'maimai':
      return `https://maimai.cn/jobs?query=${q}${pageParam}`
    default:
      return `https://www.zhipin.com/web/geek/job?query=${q}${pageParam}`
  }
}
