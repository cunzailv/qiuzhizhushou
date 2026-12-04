/**
 * 半自动「自动翻页持续投」翻页游标回归测试（2026-11-20）。
 *
 * 现场：用户反馈「投几个就停」，取证发现半自动只扫当前页跑完就 done，
 * 不像全自动那样翻页/换词继续。这些用例锁定关键词轮转 / 页码 / 防死循环 / URL 构造。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import {
  MANUAL_PAGINATION_KEY,
  MAX_EMPTY_ROUNDS,
  MAX_TOTAL_ROUNDS,
  parseKeywords,
  isValidManualPagination,
  createPagination,
  planNextPage,
  effectiveEmptyLimit,
  buildManualPageUrl,
  paginationPageKey,
} from '../src/shared/agent/manual-run-pagination'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf-8')

describe('关键词切词', () => {
  it('按空格/逗号/分号/竖线切词并去重', () => {
    expect(parseKeywords('php开发 后端开发 AI全栈开发 AI全栈')).toEqual([
      'php开发', '后端开发', 'AI全栈开发', 'AI全栈',
    ])
    expect(parseKeywords('PHP,后端;全栈、AI|全栈')).toEqual([
      'PHP', '后端', '全栈', 'AI',
    ])
  })

  it('空值返回空数组', () => {
    expect(parseKeywords('')).toEqual([])
    expect(parseKeywords(null)).toEqual([])
    expect(parseKeywords(undefined)).toEqual([])
  })
})

describe('游标校验与初始化', () => {
  it('存储键固定', () => {
    expect(MANUAL_PAGINATION_KEY).toBe('aibot_manual_pagination')
  })

  it('createPagination 从第 1 轮第 1 页开始', () => {
    const p = createPagination(['php', '后端'])
    expect(p.keywordIndex).toBe(0)
    expect(p.page).toBe(1)
    expect(p.round).toBe(1)
    expect(p.emptyRounds).toBe(0)
    expect(isValidManualPagination(p)).toBe(true)
  })

  it('空关键词给兜底词，避免无法翻页', () => {
    expect(createPagination([]).keywords).toEqual(['推荐'])
  })

  it('脏数据 / 缺字段不通过校验', () => {
    expect(isValidManualPagination(null)).toBe(false)
    expect(isValidManualPagination({})).toBe(false)
    expect(isValidManualPagination({ keywords: [], keywordIndex: 0, page: 1, round: 1, emptyRounds: 0, totalApplied: 0 })).toBe(false)
    expect(isValidManualPagination({ ...createPagination(['x']), page: '1' })).toBe(false)
  })
})

describe('翻页决策（关键词优先轮转）', () => {
  it('用户填 4 个词时，前 4 次换词依次轮到每个词的首屏——AI 词用得上', () => {
    let p = createPagination(['php开发', '后端开发', 'AI全栈开发', 'AI全栈'])
    const seen: string[] = []
    // 即便每页都空，也要让 4 个词各搜一次首屏（换词 4 次回到 php 第 2 页）
    for (let i = 0; i < 4; i++) {
      const next = planNextPage(p, 0)!
      seen.push(next.keyword)
      p = { ...p, keywordIndex: p.keywords.indexOf(next.keyword), page: next.page, round: next.round, emptyRounds: p.emptyRounds + 1 }
    }
    expect(seen).toEqual(['后端开发', 'AI全栈开发', 'AI全栈', 'php开发'])
    // 关键：AI 两个词都被搜到了（旧版在 php 上翻满 10 页才换词，根本轮不到）
    expect(seen).toContain('AI全栈开发')
    expect(seen).toContain('AI全栈')
  })

  it('本页有沟通 → 先切下一个词（不是翻页），空页计数清零', () => {
    const p = createPagination(['php', '后端'])
    const next = planNextPage(p, 3)!
    expect(next.keyword).toBe('后端')
    expect(next.page).toBe(1)
    expect(next.round).toBe(2)
  })

  it('关键词绕完一圈后才翻到第 2 页', () => {
    const p = { ...createPagination(['php', '后端']), keywordIndex: 1 }
    const next = planNextPage(p, 1)!
    expect(next.keyword).toBe('php')
    expect(next.page).toBe(2)
  })

  it('空页停止阈值按关键词数放宽，保证每个词至少搜一轮', () => {
    expect(effectiveEmptyLimit(1)).toBe(MAX_EMPTY_ROUNDS) // max(6, 1+3)=6
    expect(effectiveEmptyLimit(4)).toBe(7)                 // max(6, 4+3)=7
    // 内部会 +1：p.emptyRounds=5 → 计成第 6 空页 < 7 → 继续，让最后 1 个词 AI 轮到
    const p = { ...createPagination(['php', '后端', 'AI全栈', 'AI']), emptyRounds: 5 }
    expect(planNextPage(p, 0)).not.toBeNull()
    // p.emptyRounds=6 → 计成第 7 空页 >= 7 → 停止（每个词都试过一轮）
    expect(planNextPage({ ...p, emptyRounds: 6 }, 0)).toBeNull()
    // 8 个词时阈值放宽到 11，不能因 3 页空就停
    expect(effectiveEmptyLimit(8)).toBe(11)
  })

  it('本页有沟通则空页计数清零，不停止', () => {
    const p = { ...createPagination(['php']), emptyRounds: MAX_EMPTY_ROUNDS - 1 }
    expect(planNextPage(p, 1)).not.toBeNull()
  })

  it('达到总轮次上限即停止', () => {
    const p = { ...createPagination(['php']), round: MAX_TOTAL_ROUNDS }
    expect(planNextPage(p, 5)).toBeNull()
  })

  it('必达模式：空页超过阈值仍继续换词，不让后面的关键词永远搜不到', () => {
    const p = { ...createPagination(['php', 'AI']), emptyRounds: effectiveEmptyLimit(2) }
    expect(planNextPage(p, 0)).toBeNull() // 常规模式照常收敛
    const next = planNextPage(p, 0, { mustAchieve: true })!
    expect(next).not.toBeNull()
    expect(next.keyword).toBe('AI')
  })

  it('必达模式：总轮次上限不叫停，轮次号回卷避免无限增长', () => {
    const p = { ...createPagination(['php']), emptyRounds: 999, round: MAX_TOTAL_ROUNDS }
    expect(planNextPage(p, 0)).toBeNull() // 常规模式仍受硬上限保护
    const next = planNextPage(p, 0, { mustAchieve: true })!
    expect(next).not.toBeNull()
    expect(next.round).toBe(1)
    expect(next.page).toBe(2)
  })
})

describe('翻页 URL 构造（与后台口径一致）', () => {
  it('Boss 带城市码与页码', () => {
    const url = buildManualPageUrl('boss', '后端开发', 2, '101210100')
    expect(url).toContain('city=101210100')
    expect(url).toContain('page=2')
    expect(url).toContain('query=')
  })

  it('第 1 页不带 page 参数', () => {
    expect(buildManualPageUrl('boss', 'php', 1)).not.toContain('page=')
  })

  it('各平台页码参数形态', () => {
    expect(buildManualPageUrl('liepin', 'php', 2)).toContain('currentPage=2')
    expect(buildManualPageUrl('zhaopin', 'php', 2)).toContain('p=2')
    expect(buildManualPageUrl('51job', 'php', 2)).toContain('pageNum=2')
  })

  it('页码键按城市隔离', () => {
    expect(paginationPageKey('boss', 'php', '101210100')).not.toBe(
      paginationPageKey('boss', 'php', '101280600'),
    )
  })
})

describe('content 侧接线静态契约', () => {
  const content = read('src/content/index.ts')

  it('启动时建立/沿用游标，收尾时规划下一页并导航', () => {
    expect(content).toContain('createPagination(parseKeywords(filters.jobTitles))')
    expect(content).toContain('const next = planNextPage(pagination, appliedThisPage, { mustAchieve })')
    expect(content).toContain('buildManualPageUrl(adapter.id, next.keyword, next.page, cityCode)')
    expect(content).toContain('window.location.href = nextUrl')
  })

  it('本页 0 岗位 / 全被筛掉也翻页（现场「没自动翻页」的直接修复）', () => {
    // 两个早退分支都必须先调用 tryAutoPaginate，否则一直在第一个词第 1 页空转
    expect(content).toContain("log(MOD, 'startApply', 'No job cards found on page')")
    expect(content).toContain('const paged = await tryAutoPaginate(pagination, 0, mode, filters,')
    expect(content).toContain('本页 20 个全被筛掉也是空页')
    // 翻页 helper 本身用 reportBatchProgress 上报 message（此前误用局部 report）
    expect(content).toContain('void reportBatchProgress({')
  })

  it('翻页续跑传 resumePagination=true，避免轮次被重置', () => {
    expect(content).toContain('void startApply(session!.mode, session!.filters ?? undefined, true)')
    expect(content).toContain('resumePagination = false')
  })

  it('停止时清翻页游标，避免重载后误续跑', () => {
    expect(content).toContain('void clearManualPagination()')
  })

  it('必达接管仍保留用户手动停止的硬边界', () => {
    expect(content).toContain('shouldKeepCollectingOnNoSource(mustAchieve)')
    expect(content).toContain('const takeoverNote = keepCollecting &&')
    expect(content).toContain('if (!pagination || runStopped) return false')
  })

  it('设置开关在两处设置页可见', () => {
    expect(read('src/popup/pages/Settings.tsx')).toContain('manualAutoPagination')
    expect(read('src/options/pages/Settings.tsx')).toContain('manualAutoPagination')
  })
})
