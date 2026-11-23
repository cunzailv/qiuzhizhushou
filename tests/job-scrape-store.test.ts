/**
 * 岗位采集库（只采集不投递）纯函数回归测试。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import {
  JOB_SCRAPE_KEY,
  jobIdentity,
  aggregateSkillFrequencies,
  type ScrapedJob,
} from '../src/shared/db/job-scrape-store'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf-8')

function makeJob(overrides: Partial<ScrapedJob> = {}): ScrapedJob {
  return {
    id: 'j1', title: 'PHP 后端', companyName: 'A 公司', companyLogo: '',
    salary: '20-30K', location: '杭州', experience: '3-5年', education: '本科',
    tags: [], jobDescription: '', bossName: '', bossTitle: '', bossOnline: false,
    publishedAt: '', url: '', scrapedAt: '2026-11-20T00:00:00.000Z',
    ...overrides,
  }
}

function withSkills(skills: Array<{ skill: string; required: boolean }>, nice: string[] = []): ScrapedJob {
  const j = makeJob()
  j.requirements = {
    responsibilities: [], hardRequirements: [], niceToHave: nice,
    education: '本科', experienceYears: 3, salaryMin: null, salaryMax: null,
    skills, source: 'local', parsedAt: '2026-11-20T00:00:00.000Z',
  }
  return j
}

describe('采集库存储契约', () => {
  it('存储键固定', () => {
    expect(JOB_SCRAPE_KEY).toBe('job_scrape_library')
  })

  it('去重身份优先平台+id', () => {
    expect(jobIdentity(makeJob({ id: 'x', platform: 'boss' }))).toBe('boss:x')
    expect(jobIdentity(makeJob({ id: 'x', platform: 'liepin' }))).toBe('liepin:x')
  })

  it('无 id 时用公司+标题', () => {
    expect(jobIdentity(makeJob({ id: '', companyName: '腾讯', title: 'PHP', platform: 'boss' }))).toBe('boss:腾讯:PHP')
  })
})

describe('技能频次统计', () => {
  it('跨岗位累计，按出现次数降序', () => {
    const jobs = [
      withSkills([{ skill: 'PHP', required: true }, { skill: 'MySQL', required: true }]),
      withSkills([{ skill: 'PHP', required: true }, { skill: 'Redis', required: false }]),
      withSkills([{ skill: 'PHP', required: false }]),
    ]
    const freq = aggregateSkillFrequencies(jobs)
    expect(freq[0]).toMatchObject({ skill: 'PHP', count: 3, requiredCount: 2 })
    expect(freq.find((f) => f.skill === 'MySQL')).toMatchObject({ count: 1, requiredCount: 1 })
    expect(freq.find((f) => f.skill === 'Redis')).toMatchObject({ count: 1, requiredCount: 0 })
  })

  it('同岗位同名技能只计一次，required 取「出现过必须」', () => {
    const jobs = [withSkills([
      { skill: 'PHP', required: false },
      { skill: 'PHP', required: true },
      { skill: ' php ', required: false },  // trim 后同名
    ])]
    expect(aggregateSkillFrequencies(jobs)).toEqual([{ skill: 'PHP', count: 1, requiredCount: 1 }])
  })

  it('无技能数据返回空', () => {
    expect(aggregateSkillFrequencies([makeJob()])).toEqual([])
    expect(aggregateSkillFrequencies([])).toEqual([])
  })
})

describe('全链路静态契约', () => {
  const content = read('src/content/index.ts')
  const dashboard = read('src/popup/pages/Dashboard.tsx')
  const exp = read('src/options/pages/Export.tsx')
  const bg = read('src/background/index.ts')

  it('content 侧 SCRAPE_JOBS 只采集不投递', () => {
    expect(content).toContain("message.type === 'SCRAPE_JOBS'")
    expect(content).toContain('addScrapedJobs(scraped)')
    expect(content).toContain('analyzeJd(enriched)')
    expect(content).toContain('let isScraping = false')
    // 采集链路里不调用投递动作
    const scrapeBlock = content.slice(content.indexOf("message.type === 'SCRAPE_JOBS'"), content.indexOf("message.type === 'COLLECT_PLATFORM_JOBS'"))
    expect(scrapeBlock).not.toContain('applyToJob(')
    expect(scrapeBlock).not.toContain('clickApplyButton(')
  })

  it('popup 有采集入口且直达导出中心', () => {
    expect(dashboard).toContain('onScrapeJobs')
    expect(dashboard).toContain('只采集岗位（不投递）')
    expect(dashboard).toContain("payload: { tab: 'export' }")
  })

  it('导出页有技能统计与 CSV 导出', () => {
    expect(exp).toContain('aggregateSkillFrequencies(scrapedJobs)')
    expect(exp).toContain('handleExportScraped')
    expect(exp).toContain('handleExportSkills')
    expect(exp).toContain('技能需求 Top')
  })

  it('background 的 OPEN_OPTIONS 支持直达 tab', () => {
    expect(bg).toContain("message.payload?.tab")
  })

  it('采集数量跟随「单次扫描数量」设置，不再写死 20', () => {
    // popup：从共享设置读取 + 卡片内下拉可改 + 把值传进采集链路
    expect(dashboard).toContain("getSetting<number>('maxScanCount'")
    expect(dashboard).toContain("setSetting('maxScanCount', v)")
    expect(dashboard).toContain('onScrapeJobs(scrapeLimit, true)')
    expect(dashboard).not.toContain('onScrapeJobs(20, true)')
    expect(dashboard).toContain('id="scrape-limit"')
    expect(dashboard).toContain('每次采集数量')

    // content：SCRAPE_JOBS 块内读设置兜底，且 0=不限制，绝不再 `|| 20`
    const scrapeBlock = content.slice(content.indexOf("message.type === 'SCRAPE_JOBS'"), content.indexOf("message.type === 'COLLECT_PLATFORM_JOBS'"))
    expect(scrapeBlock).toContain("getSetting<number>('maxScanCount', CONSERVATIVE_VALUES.maxScanCount)")
    expect(scrapeBlock).toContain('const collectLimit = maxJobs > 0 ? maxJobs : 200')
    expect(scrapeBlock).not.toContain('|| 20')

    // 设置页下拉必须包含 30（用户明确要 30）
    const settings = read('src/popup/pages/Settings.tsx')
    expect(settings).toMatch(/\[10, 20, 30, 50, 80, 100, 150, 200\]/)
  })
})
