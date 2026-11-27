/**
 * 三个对齐（公司 JD × 简历画像 × 沟通条件）不可绕过的硬闸门。
 *
 * 回归用户反馈：
 *  - 「自动投递需要沟通字段符合，但底线 / 期望薪资只用在 HR 话术，没进投递决策」
 *  - 「必达模式连招聘名字都不看就投递了，一些限制没有效果」
 *
 * 本文件锁死：用户真实意愿一级的约束（岗位名称 / 底线 / 期望薪资）在
 * 精投 / 海投 / 必达 / 产能优先 / 历史回收下全部不可绕过；
 * 匹配分在必达模式保底 40 分（用户拍板），但不与闸门耦合：
 * 闸门本身不接收运行模式参数，任何模式都无法绕过。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  evaluateAlignmentGate,
  checkSalaryAlignment,
  alignmentBlockReason,
  ALIGNMENT_GATE_BLOCK_MARK,
} from '../src/shared/agent/alignment-gate'
import { DEFAULT_CANDIDATE_PREFERENCES } from '../src/shared/types/candidate-profile'
import { isRecyclableTask } from '../src/shared/agent/queue-store'
import { hasUnresolvedCareerConfig } from '../src/shared/agent/job-filter'

const ROOT = process.cwd()
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf-8')

const job = (over: Partial<Parameters<typeof evaluateAlignmentGate>[0]['job']> = {}) => ({
  title: 'PHP 后端开发工程师',
  companyName: '某某科技',
  salary: '15K-25K',
  jobDescription: '负责订单系统开发，Laravel 框架，双休，甲方自研团队',
  matchingText: '',
  tags: ['PHP', 'Laravel'],
  ...over,
})

const prefs = (over: Partial<typeof DEFAULT_CANDIDATE_PREFERENCES> = {}) => ({
  ...DEFAULT_CANDIDATE_PREFERENCES,
  expectedSalaryMin: null,
  ...over,
})

describe('沟通条件硬闸门 · 底线', () => {
  it('JD 里写「外包 / 驻场」时命中默认底线，直接不通过', () => {
    const result = evaluateAlignmentGate({
      job: job({ jobDescription: '驻场外包岗位，长期在甲方办公' }),
      prefs: prefs(),
    })
    expect(result.passed).toBe(false)
    expect(result.category).toBe('bottomline')
    expect(result.reasons.join('')).toContain('外包')
  })

  it('JD 里写「大小周 / 996」时命中单休底线', () => {
    const result = evaluateAlignmentGate({
      job: job({ jobDescription: '创业团队，大小周，接受 996' }),
      prefs: prefs(),
    })
    expect(result.passed).toBe(false)
    expect(result.reasons.join('')).toContain('大小周')
    expect(result.reasons.join('')).toContain('996')
  })

  it('否定语境「非外包 / 无需出差」不误杀', () => {
    expect(evaluateAlignmentGate({
      job: job({ jobDescription: '甲方自研团队，非外包，无需出差' }),
      prefs: prefs({ bottomLines: ['no_outsourcing', 'no_long_business_trip'] }),
    }).passed).toBe(true)
  })

  it('自定义底线词同样生效', () => {
    const result = evaluateAlignmentGate({
      job: job({ jobDescription: '需要接受轮班制夜班' }),
      prefs: prefs({ bottomLines: [], customBottomLines: '夜班, 轮班' }),
    })
    expect(result.passed).toBe(false)
    expect(result.category).toBe('bottomline')
  })

  it('未勾选的底线不拦截', () => {
    expect(evaluateAlignmentGate({
      job: job({ jobDescription: '外包岗位，单休' }),
      prefs: prefs({ bottomLines: [] }),
    }).passed).toBe(true)
  })
})

describe('沟通条件硬闸门 · 期望薪资', () => {
  it('岗位薪资上限低于期望下限时拦截', () => {
    expect(checkSalaryAlignment('8K-12K', 15).passed).toBe(false)
    expect(checkSalaryAlignment('8K-12K', 15).reason).toContain('12K')
  })

  it('薪资面议 / 未标注时不擅自否决', () => {
    expect(checkSalaryAlignment('面议', 20).passed).toBe(true)
    expect(checkSalaryAlignment('', 20).passed).toBe(true)
  })

  it('期望薪资未设置时不拦截', () => {
    expect(checkSalaryAlignment('5K-8K', null).passed).toBe(true)
  })

  it('薪资命中时闸门返回 salary 类别', () => {
    const result = evaluateAlignmentGate({
      job: job({ salary: '6K-9K' }),
      prefs: prefs({ expectedSalaryMin: 15 }),
    })
    expect(result.passed).toBe(false)
    expect(result.category).toBe('salary')
  })
})

describe('沟通条件硬闸门 · 岗位名称', () => {
  it('目标方向非空时，标题不符直接拦截（必达同样适用）', () => {
    const result = evaluateAlignmentGate({
      job: job({ title: '产品经理' }),
      prefs: prefs(),
      targetCareers: ['PHP', '后端'],
    })
    expect(result.passed).toBe(false)
    expect(result.category).toBe('career')
  })

  it('没填方向时不因岗位名称误杀', () => {
    expect(evaluateAlignmentGate({
      job: job({ title: '全栈开发工程师' }),
      prefs: prefs(),
      targetCareers: [],
    }).passed).toBe(true)
  })
})

describe('岗位名称配置异常 · fail-closed', () => {
  it('填了岗位名称却解析为空 → 判为异常，不许当成「不限方向」放行', () => {
    expect(hasUnresolvedCareerConfig('php开发, 后端开发', [])).toBe(true)
    expect(hasUnresolvedCareerConfig('某某科技有限公司', [])).toBe(true)
  })

  it('用户没填岗位名称 → 不是异常，走全量模式', () => {
    expect(hasUnresolvedCareerConfig('', [])).toBe(false)
    expect(hasUnresolvedCareerConfig(null, [])).toBe(false)
  })

  it('填了且解析正常 → 不是异常', () => {
    expect(hasUnresolvedCareerConfig('php开发', ['php开发'])).toBe(false)
  })

  it('认领层确实调用 fail-closed 判定', () => {
    const service = read('src/background/campaign-service.ts')
    expect(service).toContain('hasUnresolvedCareerConfig(claimFilters?.jobTitles, gateCareers)')
  })
})

describe('永久剔除语义', () => {
  it('拦截原因带统一标记，且被回收机制永久剔除', () => {
    const result = evaluateAlignmentGate({
      job: job({ jobDescription: '外包岗位' }),
      prefs: prefs(),
    })
    const reason = alignmentBlockReason(result)
    expect(reason).toContain(ALIGNMENT_GATE_BLOCK_MARK)
    expect(isRecyclableTask({
      status: 'skipped',
      createdAt: 0,
      attempts: 0,
      failReason: reason,
    }, Date.now())).toBe(false)
  })

  it('普通跳过仍按冷却期回收，不被误伤', () => {
    expect(isRecyclableTask({
      status: 'skipped',
      createdAt: 0,
      attempts: 0,
      failReason: '匹配分 30 低于门槛 60',
    }, Date.now())).toBe(true)
  })
})

describe('全链路不可绕过 · 源码契约', () => {
  it('必达模式匹配分保底 40 分，且闸门是独立的一道，不与分数耦合', () => {
    const must = read('src/shared/agent/must-achieve.ts')
    expect(must).toContain('MUST_ACHIEVE_MATCH_THRESHOLD = 40')
    const gate = read('src/shared/agent/alignment-gate.ts')
    // 闸门函数不接收运行模式 / 必达参数：调用方无法按模式关掉它
    expect(gate).not.toContain('mustAchieve')
    expect(gate).not.toContain('fastMode')
    expect(gate).not.toContain('capacityUrgent')
  })

  it('采集入队 / 认领 / 执行 / 详情页 JD 四层都接入了闸门', () => {
    expect(read('src/content/index.ts')).toContain('evaluateAlignmentGate({')
    expect(read('src/background/campaign-service.ts')).toContain('evaluateAlignmentGate({')
    expect(read('src/content/task-runner.ts')).toContain('evaluateAlignmentGate({')
    // 详情页 JD 复核必须在提取 jobDescription 之后
    const runner = read('src/content/task-runner.ts')
    const jdPos = runner.indexOf('jobDescription: extractedJd')
    const gatePos = runner.indexOf('3.5 沟通条件硬闸门')
    expect(jdPos).toBeGreaterThan(-1)
    expect(gatePos).toBeGreaterThan(jdPos)
  })

  it('队列回收对沟通闸门标记永久剔除', () => {
    const store = read('src/shared/agent/queue-store.ts')
    expect(store).toContain('failReason.includes(ALIGNMENT_GATE_BLOCK_MARK)')
  })
})
