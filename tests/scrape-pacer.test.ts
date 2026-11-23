/**
 * 采集人工节奏决策 + 采集链路风控/人工模拟接线 回归测试。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import {
  SCRAPE_PACE_MIN_MS,
  SCRAPE_PACE_MAX_MS,
  SCRAPE_LONG_REST_EVERY,
  SCRAPE_SCROLL_EVERY,
  shouldLongRest,
  shouldScroll,
  pickScrapeDelay,
  buildExcludeIdSet,
} from '../src/shared/antiBot/scrape-pacer'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf-8')

describe('采集人工节奏决策', () => {
  it('节奏区间明显慢于旧的 250ms 固定间隔', () => {
    expect(SCRAPE_PACE_MIN_MS).toBeGreaterThan(1000)
    expect(SCRAPE_PACE_MAX_MS).toBeGreaterThan(SCRAPE_PACE_MIN_MS)
    expect(SCRAPE_PACE_MAX_MS).toBeLessThanOrEqual(5000)
  })

  it('长休息 / 滚动按周期触发，首岗位不触发', () => {
    expect(shouldLongRest(0)).toBe(false)
    expect(shouldLongRest(SCRAPE_LONG_REST_EVERY - 1)).toBe(true)
    expect(shouldScroll(0)).toBe(false)
    expect(shouldScroll(SCRAPE_SCROLL_EVERY - 1)).toBe(true)
  })

  it('随机延迟落在 [min,max] 闭区间，注入 rand 可复现', () => {
    expect(pickScrapeDelay(1000, 2000, () => 0)).toBe(1000)
    expect(pickScrapeDelay(1000, 2000, () => 0.999999)).toBe(2000)
    expect(pickScrapeDelay(1000, 2000, () => 0.5)).toBe(1500)
  })

  it('参数顺序错位也能兜住，不产生负延迟', () => {
    expect(pickScrapeDelay(2000, 1000, () => 0)).toBe(1000)
    expect(pickScrapeDelay(2000, 1000, () => 1)).toBe(2000)
  })
})

describe('采集去重排除集合', () => {
  it('覆盖 adapter 检查的多种 key 口径（裸 id / 平台:id / 公司:标题 / 平台:公司:标题）', () => {
    const set = buildExcludeIdSet([
      { id: 'job-1', companyName: '腾讯', title: 'PHP', platform: 'boss', url: 'https://x/job/1' },
    ])
    expect(set.has('job-1')).toBe(true)
    expect(set.has('boss:job-1')).toBe(true)
    expect(set.has('腾讯:PHP')).toBe(true)
    expect(set.has('boss:腾讯:PHP')).toBe(true)
    expect(set.has('https://x/job/1')).toBe(true)
  })

  it('缺字段不产生垃圾 key，平台缺省也能构造裸 key', () => {
    const set = buildExcludeIdSet([{ companyName: '阿里', title: 'Java' }])
    expect(set.has('阿里:Java')).toBe(true)
    expect(set.has(':阿里:Java')).toBe(false)
    expect(buildExcludeIdSet([{}]).size).toBe(0)
  })
})

describe('采集链路风控 + 人工模拟静态契约', () => {
  const content = read('src/content/index.ts')

  it('采集链路接了风控检测，命中即停并落盘已采数据', () => {
    const block = content.slice(
      content.indexOf("message.type === 'SCRAPE_JOBS'"),
      content.indexOf("message.type === 'COLLECT_PLATFORM_JOBS'"),
    )
    expect(block).toContain('scanRisk(adapter.getRiskConfig?.())')
    expect(block).toContain('riskStop = true')
    expect(block).toContain('riskStopped: true')
    // 风控中断时已采到的照常落盘，不丢数据
    expect(block).toContain('addScrapedJobs(scraped)')
  })

  it('采集数据逐条自动落盘，中途退出（关页/重载）不丢', () => {
    const block = content.slice(
      content.indexOf("message.type === 'SCRAPE_JOBS'"),
      content.indexOf("message.type === 'COLLECT_PLATFORM_JOBS'"),
    )
    // 每采到一条就立即存，而不是只在循环结束后一次性落盘
    expect(block).toContain('const justAdded = await addScrapedJobs([enriched])')
    expect(block).toContain('savedAdded += justAdded')
    // 浮窗明确提示「已自动保存 N」
    expect(block).toContain('已自动保存 ${savedAdded}')
    // 保留循环后的兜底幂等落盘 + 真实去重计数
    expect(block).toContain('const added = savedAdded + (await addScrapedJobs(scraped))')
  })

  it('采集链路接了人工模拟：随机间隔 + 滚动 + 鼠标移动，不再固定 250ms', () => {
    const block = content.slice(
      content.indexOf("message.type === 'SCRAPE_JOBS'"),
      content.indexOf("message.type === 'COLLECT_PLATFORM_JOBS'"),
    )
    expect(block).toContain('randomDelay(scrapePace.min, scrapePace.max)')
    expect(block).toContain('shouldScroll(index)')
    expect(block).toContain('shouldLongRest(index)')
    expect(block).toContain('simulateScroll()')
    expect(block).toContain('randomMouseMove(cardEl)')
    expect(block).not.toContain('setTimeout(r, 250)')
  })

  it('采集链路接了多页翻页：用适配器的 collectJobCards 下滑加载，不再只取当前屏', () => {
    const block = content.slice(
      content.indexOf("message.type === 'SCRAPE_JOBS'"),
      content.indexOf("message.type === 'COLLECT_PLATFORM_JOBS'"),
    )
    expect(block).toContain('adapter.collectJobCards(adapter.parseJobCardsFromSearchPage')
    expect(block).toContain('maxJobs: collectLimit')
    expect(block).toContain('shouldCancel: () => !isScraping')
    // 不再用「当前屏 slice」的旧写法限制采集页数
    expect(block).not.toContain('allCards.slice(0, maxJobs)')
    // 不限制模式给安全上限，避免无限滚动
    expect(block).toContain('maxJobs > 0 ? maxJobs : 200')
  })

  it('采集前去重构排除集 + 批内二次去重，不重复采已采岗位', () => {
    const block = content.slice(
      content.indexOf("message.type === 'SCRAPE_JOBS'"),
      content.indexOf("message.type === 'COLLECT_PLATFORM_JOBS'"),
    )
    // 去重①：读已采库 → 构造排除集 → 传给翻页采集
    expect(block).toContain('const existingJobs = await getScrapedJobs()')
    expect(block).toContain('buildExcludeIdSet(existingJobs)')
    expect(block).toContain('excludeJobIds,')
    // 去重②：拿回结果后按 jobIdentity 批内去重
    expect(block).toContain('const dedupedCards')
    expect(block).toContain('jobIdentity({ ...card, platform: adapter.id })')
    expect(block).toContain('for (let index = 0; index < dedupedCards.length; index++)')
  })

  it('展开详情前显式下滑定位卡片到视口中央（真人式下滑）', () => {
    const block = content.slice(
      content.indexOf("message.type === 'SCRAPE_JOBS'"),
      content.indexOf("message.type === 'COLLECT_PLATFORM_JOBS'"),
    )
    expect(block).toContain("scrollIntoView({ behavior: 'smooth', block: 'center' })")
    // 下滑后等待滚动完成，而不是 fire-and-forget
    expect(block).toMatch(/scrollIntoView[\s\S]{0,120}setTimeout/)
    // 找不到卡片时退化为等待 simulateScroll() 完成
    expect(block).toContain('await simulateScroll()')
  })
})
