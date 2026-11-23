/**
 * 采集（只采集不投递）的人工节奏决策 —— 纯函数，无 DOM / 无副作用，便于单测。
 *
 * 背景：旧采集链路每个岗位固定 sleep 250ms，节奏过于规整，容易被平台判定为机器
 * 而弹验证码 / 操作频繁。这里把「真人翻岗位」的节奏拆成三个可测决策：
 *   1. 随机间隔取代固定间隔（pickScrapeDelay）
 *   2. 每隔几个岗位长休息一次（shouldLongRest，模拟人停下来看手机）
 *   3. 每隔几个岗位滚动浏览一次（shouldScroll，模拟人往下翻列表）
 * 真正的 DOM 动作（滚动 / 鼠标移动）由 content 侧执行，本模块只决定「何时做」。
 */

/** 常规岗位间隔随机区间（ms）。比原 250ms 慢 5~14 倍，仍不至于让 30 个岗位跑太久 */
export const SCRAPE_PACE_MIN_MS = 1200
export const SCRAPE_PACE_MAX_MS = 3500

/** 每采集 N 个岗位长休息一次 */
export const SCRAPE_LONG_REST_EVERY = 5
export const SCRAPE_LONG_REST_MIN_MS = 3000
export const SCRAPE_LONG_REST_MAX_MS = 6000

/** 每采集 N 个岗位模拟一次滚动浏览 */
export const SCRAPE_SCROLL_EVERY = 3

/** 采集完第 index0（0-based）个岗位后是否长休息 */
export function shouldLongRest(index0: number): boolean {
  return index0 >= 0 && (index0 + 1) % SCRAPE_LONG_REST_EVERY === 0
}

/** 采集完第 index0（0-based）个岗位后是否模拟滚动 */
export function shouldScroll(index0: number): boolean {
  return index0 >= 0 && (index0 + 1) % SCRAPE_SCROLL_EVERY === 0
}

/** 在 [min, max] 内取随机整数；注入 rand 便于测试。参数顺序错位也能兜住 */
export function pickScrapeDelay(
  min = SCRAPE_PACE_MIN_MS,
  max = SCRAPE_PACE_MAX_MS,
  rand: () => number = Math.random,
): number {
  const lo = Math.max(0, Math.min(min, max))
  const hi = Math.max(min, max)
  const r = Math.min(0.999999999, Math.max(0, rand()))
  return Math.floor(r * (hi - lo + 1)) + lo
}

/**
 * 采集去重：从已采岗位构造排除 id 集合，覆盖 collectJobCards 内部检查的全部 key 口径。
 *
 * adapter 的 collectJobCards 用 jobKey = id || url || "公司:标题"，并依次检查
 * 裸 id / 平台:id / 裸"公司:标题" / 平台:"公司:标题" 四种形式。这里全部纳入，
 * 让下滑阶段就跳过旧岗位，不浪费时间重复展开详情（也降低触发风控的概率）。
 */
export interface ExcludeIdSource {
  id?: string
  url?: string
  companyName?: string
  title?: string
  platform?: string
}

export function buildExcludeIdSet(existing: ExcludeIdSource[]): Set<string> {
  const set = new Set<string>()
  for (const job of existing) {
    const platform = (job.platform || '').trim()
    if (job.id) {
      set.add(job.id)
      if (platform) set.add(`${platform}:${job.id}`)
    }
    if (job.url) set.add(job.url)
    if (job.companyName && job.title) {
      const ct = `${job.companyName}:${job.title}`
      set.add(ct)
      if (platform) set.add(`${platform}:${ct}`)
    }
  }
  return set
}
