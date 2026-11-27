/**
 * 简历智能体 · 结构化数据体检与纠错
 *
 * 背景：用户反馈「编辑简历发现很多错位数据」。
 * 上传时本地正则一次性解析 → 写死进 structuredData，
 * 错位（职责句当职位、Django 被抽成 Go、硕士被写成本科…）会一直留在编辑页里，
 * 用户只能手动一个个改，而评分 / 搜索词 / 画像全在用这些错数据。
 *
 * 本模块提供一层**独立于解析器的校验 + 纠错**：
 *  - auditResume()：扫描错位，给出可解释的问题清单（哪里错 / 为什么 / 建议改成什么）
 *  - fixResume()：一键修正能确定性修复的项，返回改动清单
 *  - 纯函数、零成本、可单测；不依赖 AI，AI 只作为上层可选增强
 *
 * 设计原则：宁可漏报，不可错改。只处理规则明确、证据充分的错位。
 */
import type { Resume } from '../types/resume'

type Structured = Resume['structuredData']

export type IssueSeverity = 'error' | 'warning' | 'info'

export interface ResumeIssue {
  id: string
  field: string
  severity: IssueSeverity
  /** 问题描述（给用户看） */
  message: string
  /** 当前错误值 */
  current: string
  /** 建议值（可一键修复时有值） */
  suggested?: string
  /** 能否自动修复 */
  fixable: boolean
}

export interface AuditReport {
  score: number
  issues: ResumeIssue[]
  checkedAt: string
}

export interface FixResult {
  data: Structured
  /** 已自动修复的问题 id */
  fixed: string[]
}

// ── 纠错规则 ──

const DUTY_LEAD_RE = /^(负责|参与|主导|承担|协助|完成|推动|优化|熟悉|精通)/

/** 职责句被当成职位名：「负责核心模块开发，参与了订单系统的设计与开发」 */
function checkPosition(data: Structured): ResumeIssue[] {
  const issues: ResumeIssue[] = []
  data.workExperience.forEach((w, i) => {
    const pos = (w.position || '').trim()
    if (!pos) {
      issues.push({
        id: `position-empty-${i}`, field: `工作经历[${i}].职位`, severity: 'warning',
        message: '职位名为空：这段经历只有职责描述，职位名没解析出来。请用真实职位名补齐（如「PHP后端开发工程师」），否则会影响搜索词和匹配评分。',
        current: '', fixable: false,
      })
      return
    }
    if (DUTY_LEAD_RE.test(pos) || /[，,。；;]/.test(pos) || pos.length > 20) {
      issues.push({
        id: `position-duty-${i}`, field: `工作经历[${i}].职位`, severity: 'error',
        message: '职位名看起来是职责描述被误切了。职位名应是一个短职位（如「后端工程师」），不含「负责/参与」等动词。',
        current: pos, fixable: false,
      })
    }
  })
  return issues
}

/** 技能子串错位：Django→Go、Nginx→Gin、JavaScript→Java */
const SKILL_SUBSTRING_PAIRS: Array<[string, string]> = [
  ['Go', 'Django'], ['Gin', 'Nginx'], ['Java', 'JavaScript'],
  ['SQL', 'PostgreSQL'], ['R', 'Rust'], ['Vue', 'Nuxt'],
]
function checkSkills(data: Structured): ResumeIssue[] {
  const issues: ResumeIssue[] = []
  const text = [data.summary, ...data.workExperience.map((w) => `${w.position} ${w.description}`), ...data.projects.map((p) => `${p.name} ${p.description}`)].join(' ')
  for (const [short, long] of SKILL_SUBSTRING_PAIRS) {
    if (!data.skills.includes(short)) continue
    // 技能清单里已经有长词时，无法证明短词是误抽；宁可漏报，不可错改
    if (data.skills.includes(long)) continue
    // 只有当长词出现、且短词没有独立出现时，才判定为子串误抽
    const longRe = new RegExp(long.replace('.', '\\.'), 'i')
    const shortStandalone = new RegExp(`(?<![a-z0-9#+])${short}(?![a-z0-9#+])`, 'i')
    if (longRe.test(text) && !shortStandalone.test(text)) {
      issues.push({
        id: `skill-substring-${short}`, field: '技能清单', severity: 'error',
        message: `「${short}」很可能是从「${long}」里误抽出来的子串（包含关系），并非真实技能。`,
        current: short, suggested: long, fixable: true,
      })
    }
  }
  return issues
}

/** 学校名带日期前缀 / 学历串味 / 专业缺失 */
function checkEducation(data: Structured): ResumeIssue[] {
  const issues: ResumeIssue[] = []
  data.education.forEach((edu, i) => {
    const school = (edu.school || '').trim()
    if (/\d{4}[.\-/年]/.test(school)) {
      issues.push({
        id: `edu-school-date-${i}`, field: `教育经历[${i}].学校`, severity: 'error',
        message: '学校名里混进了日期，应只保留学校名称。',
        current: school,
        suggested: school.replace(/^[\d\s.\-/年至—~到]+/, '').trim(),
        fixable: true,
      })
    }
    if (!edu.degree && school) {
      issues.push({
        id: `edu-degree-empty-${i}`, field: `教育经历[${i}].学历`, severity: 'warning',
        message: '学历未识别，请手动补上（本科 / 硕士 / 博士 / 大专）。学历会影响岗位硬门槛判断。',
        current: '', fixable: false,
      })
    }
    if (!edu.major && school) {
      issues.push({
        id: `edu-major-empty-${i}`, field: `教育经历[${i}].专业`, severity: 'info',
        message: '专业未识别，如与求职方向相关建议补齐。',
        current: '', fixable: false,
      })
    }
  })
  return issues
}

/** 公司名里含职位 / 项目名过长 */
function checkCompanyAndProjects(data: Structured): ResumeIssue[] {
  const issues: ResumeIssue[] = []
  data.workExperience.forEach((w, i) => {
    const company = (w.company || '').trim()
    if (/工程师|经理|开发|设计/.test(company)) {
      issues.push({
        id: `company-role-${i}`, field: `工作经历[${i}].公司`, severity: 'warning',
        message: '公司名里含职位词，可能是公司名与职位没拆开。请确认「公司」字段只填公司名称。',
        current: company, fixable: false,
      })
    }
  })
  data.projects.forEach((p, i) => {
    if ((p.name || '').length > 30) {
      issues.push({
        id: `project-name-long-${i}`, field: `项目经历[${i}].项目名`, severity: 'info',
        message: '项目名过长，可能是整段描述被当成项目名。建议改成简短项目名，描述放到「描述」字段。',
        current: p.name.slice(0, 40), fixable: false,
      })
    }
  })
  return issues
}

/** 关键字段缺失 */
function checkMissing(data: Structured): ResumeIssue[] {
  const issues: ResumeIssue[] = []
  const checks: Array<[keyof Structured, string]> = [
    ['name', '姓名'], ['phone', '电话'], ['email', '邮箱'], ['city', '城市'],
  ]
  for (const [key, label] of checks) {
    if (!(data as Record<string, unknown>)[key as string]) {
      issues.push({
        id: `missing-${String(key)}`, field: label, severity: 'info',
        message: `${label}未填写，建议补齐以便 HR 联系。`,
        current: '', fixable: false,
      })
    }
  }
  return issues
}

/** 执行全部体检 */
export function auditResume(data: Structured): AuditReport {
  const issues = [
    ...checkPosition(data),
    ...checkSkills(data),
    ...checkEducation(data),
    ...checkCompanyAndProjects(data),
    ...checkMissing(data),
  ]
  const weight: Record<IssueSeverity, number> = { error: 20, warning: 8, info: 2 }
  const penalty = issues.reduce((sum, i) => sum + weight[i.severity], 0)
  return {
    score: Math.max(0, 100 - penalty),
    issues,
    checkedAt: new Date().toISOString(),
  }
}

/** 一键修复：只修 fixable 的项，返回新数据与改动清单 */
export function fixResume(data: Structured, report?: AuditReport): FixResult {
  const audit = report || auditResume(data)
  const next: Structured = JSON.parse(JSON.stringify(data))
  const fixed: string[] = []

  for (const issue of audit.issues) {
    if (!issue.fixable || !issue.suggested) continue
    if (issue.id.startsWith('skill-substring-')) {
      const short = issue.current
      const long = issue.suggested
      if (next.skills.includes(short) && !next.skills.includes(long)) {
        next.skills = next.skills.map((s) => (s === short ? long : s))
        fixed.push(issue.id)
      }
    } else if (issue.id.startsWith('edu-school-date-')) {
      const idx = Number(issue.id.split('-').pop())
      if (next.education[idx]?.school === issue.current) {
        next.education[idx].school = issue.suggested
        fixed.push(issue.id)
      }
    }
  }
  return { data: next, fixed }
}
