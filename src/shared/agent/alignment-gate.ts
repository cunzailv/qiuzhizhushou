/**
 * 「三个对齐」不可绕过的硬闸门：公司 JD × 简历画像 × 沟通条件。
 *
 * 设计原则：
 *  1. 这是用户真实意愿（岗位名称 / 底线 / 期望薪资），不是系统可调参数。
 *     精投 / 海投 / 必达 / 产能优先 / 放宽模式一律不得绕过。
 *  2. 匹配分是「排序分」，必达模式可以降到 0；但本闸门与匹配分解耦，
 *     分数再低也不能把命中底线的岗位投出去。
 *  3. 纵深防御：采集入队、后台认领、页面执行、详情页 JD 提取后各查一次。
 *     列表页只能看到标题 + 标签，「外包 / 单休 / 996」这类词常常只写在
 *     详情页真实 JD 里，所以最后一处复核必须在真实 JD 拿到之后再跑。
 */
import type { JobCard } from '../types/job'
import { getJobScoringText } from '../types/job'
import type { CandidateProfilePreferences } from '../types/candidate-profile'
import { PRESET_BOTTOM_LINES } from '../types/candidate-profile'
import { parseSalaryRange } from '../types/filters'
import { isCareerGateActive, isJobTitleAllowed } from './career-gate'

/** 命中本闸门的任务永久剔除，不参与 skipped 回收（与 CAREER_GATE_BLOCK_MARK 同级） */
export const ALIGNMENT_GATE_BLOCK_MARK = '沟通条件硬闸门'

export type AlignmentBlockCategory = 'career' | 'bottomline' | 'salary'

export interface AlignmentGateInput {
  /** 只需要可判定字段，允许调用方传任务快照或完整 JobCard */
  job: Pick<JobCard, 'title' | 'companyName' | 'salary' | 'jobDescription' | 'matchingText' | 'tags'>
  prefs: CandidateProfilePreferences
  /** 从简历 + 筛选配置解析出的目标岗位方向；非空时必须通过岗位名称硬闸门 */
  targetCareers?: string[]
}

export interface AlignmentGateResult {
  passed: boolean
  reasons: string[]
  category?: AlignmentBlockCategory
}

function collectBottomLineKeywords(prefs: CandidateProfilePreferences): string[] {
  const enabled = new Set(prefs.bottomLines || [])
  const keywords: string[] = []
  for (const line of PRESET_BOTTOM_LINES) {
    if (enabled.has(line.id)) keywords.push(...line.keywords)
  }
  if (prefs.customBottomLines && prefs.customBottomLines.trim()) {
    keywords.push(...prefs.customBottomLines.split(/[,;，；|、\s]+/).filter(Boolean))
  }
  return Array.from(new Set(keywords.map((k) => k.trim().toLowerCase()).filter(Boolean)))
}

/**
 * 否定语境兜底：JD 里写「非外包」「不接受单休」「无需出差」时，
 * 关键词虽然出现但表达的是反面承诺，不应误杀。
 * 只做局部窗口的轻量判断，避免复杂 NLP 引入不确定性。
 */
function isNegated(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 8), index)
  return /(?:非|不|无|没|拒绝|无需|不是|杜绝)$/.test(before.trim())
}

/**
 * 期望薪资符合性：岗位薪资上限 < 用户期望下限 → 不投。
 * 薪资解析失败（面议 / 空白）时不擅自否决，交给后续人工沟通。
 * 只校验下限：岗位薪资高于期望上限属于「低估」，反而更可能成，
 * 与 job-selector 的 salaryFit 口径保持一致。
 */
export function checkSalaryAlignment(
  salary: string | undefined,
  expectedSalaryMin: number | null | undefined,
): { passed: boolean; reason?: string } {
  if (!expectedSalaryMin || expectedSalaryMin <= 0) return { passed: true }
  const range = parseSalaryRange(salary || '')
  if (!range) return { passed: true }
  const [, jobMax] = range
  if (jobMax > 0 && jobMax < expectedSalaryMin) {
    return {
      passed: false,
      reason: `岗位薪资上限 ${jobMax}K 低于期望下限 ${expectedSalaryMin}K`,
    }
  }
  return { passed: true }
}

/** 执行统一硬闸门。任何调用方都不得按运行模式跳过。 */
export function evaluateAlignmentGate(input: AlignmentGateInput): AlignmentGateResult {
  const { job, prefs, targetCareers = [] } = input
  const reasons: string[] = []
  let category: AlignmentBlockCategory | undefined

  // 对齐①：公司 JD 的岗位名称 × 用户目标岗位方向。
  // 只有读到方向时才校验（没填方向视为全量模式，由其它闸门兜底非开发岗）。
  if (isCareerGateActive(targetCareers)) {
    const verdict = isJobTitleAllowed(job.title || '', targetCareers)
    if (!verdict.allowed) {
      reasons.push(`岗位名称不符：${verdict.reason}`)
      category = 'career'
    }
  }

  // 对齐③：沟通条件 × 公司 JD 文本。
  // 用评分文本（真实 JD 优先）+ 标题 + 公司名 + 标签，覆盖列表页与详情页两种场景。
  const text = [
    getJobScoringText(job),
    job.title,
    job.companyName,
    ...(job.tags || []),
  ].filter(Boolean).join(' ').toLowerCase()

  for (const keyword of collectBottomLineKeywords(prefs)) {
    const idx = text.indexOf(keyword)
    if (idx >= 0 && !isNegated(text, idx)) {
      reasons.push(`命中沟通底线「${keyword}」`)
      if (!category) category = 'bottomline'
    }
  }

  const salaryCheck = checkSalaryAlignment(job.salary, prefs.expectedSalaryMin)
  if (!salaryCheck.passed && salaryCheck.reason) {
    reasons.push(salaryCheck.reason)
    if (!category) category = 'salary'
  }

  return { passed: reasons.length === 0, reasons, category }
}

/** 生成永久剔除用的 failReason，保证后台不会回收重投 */
export function alignmentBlockReason(result: AlignmentGateResult): string {
  return `${ALIGNMENT_GATE_BLOCK_MARK}（${result.category || 'alignment'}）：${result.reasons.join('；')}`
}
