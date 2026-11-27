/**
 * 简历智能体：结构化数据体检与一键纠错。
 * 回归用户反馈「编辑简历发现很多错位数据」。
 */
import { describe, it, expect } from 'vitest'
import { auditResume, fixResume, type AuditReport } from '../src/shared/agent/resume-agent'
import type { Resume } from '../src/shared/types/resume'

const data = (over: Partial<Resume['structuredData']> = {}): Resume['structuredData'] => ({
  name: '张三',
  phone: '13800138000',
  email: 'zhang@example.com',
  city: '深圳',
  yearsOfExperience: 5,
  education: [{ school: 'XX大学', degree: '本科', major: '计算机', startDate: '2016-09', endDate: '2020-06' }],
  workExperience: [{ company: '某某科技', position: 'PHP后端开发工程师', startDate: '2020-07', endDate: '', description: '负责订单系统开发，使用 Django 和 Python' }],
  projects: [{ name: '订单中台', role: '核心开发', startDate: '', endDate: '', description: '微服务开发', technologies: [] }],
  skills: ['PHP', 'Go', 'Python', 'Django'],
  summary: '五年后端经验，熟悉 Django、Nginx',
  ...over,
})

describe('简历智能体 · 体检', () => {
  it('干净数据不报错误级问题', () => {
    const report = auditResume(data())
    expect(report.issues.filter((i) => i.severity === 'error')).toHaveLength(0)
    expect(report.score).toBeGreaterThanOrEqual(80)
  })

  it('识别职责句被当成职位名', () => {
    const report = auditResume(data({
      workExperience: [{ company: '', position: '负责核心模块开发，参与了订单系统的设计与开发', startDate: '', endDate: '', description: '' }],
    }))
    const issue = report.issues.find((i) => i.id.startsWith('position-duty'))
    expect(issue).toBeDefined()
    expect(issue?.severity).toBe('error')
    expect(issue?.current).toContain('核心模块')
  })

  it('识别技能子串误抽：Django 里的 Go', () => {
    const report = auditResume(data({
      skills: ['Go', 'Python'],
      summary: '熟悉 Django 开发',
    }))
    const issue = report.issues.find((i) => i.id === 'skill-substring-Go')
    expect(issue).toBeDefined()
    expect(issue?.suggested).toBe('Django')
  })

  it('独立出现的 Go 不误报', () => {
    const report = auditResume(data({
      skills: ['Go', 'Django'],
      summary: '熟悉 Go 语言与 Django 框架',
    }))
    expect(report.issues.find((i) => i.id === 'skill-substring-Go')).toBeUndefined()
  })

  it('技能清单里已有 Django 时不把 Go 误判为子串', () => {
    const report = auditResume(data({
      skills: ['Go', 'Django'],
      summary: '熟悉 Django 开发',
    }))
    expect(report.issues.find((i) => i.id === 'skill-substring-Go')).toBeUndefined()
  })

  it('识别学校名里的日期', () => {
    const report = auditResume(data({
      education: [{ school: '2016-2020 XX大学', degree: '本科', major: '计算机', startDate: '', endDate: '' }],
    }))
    const issue = report.issues.find((i) => i.id === 'edu-school-date-0')
    expect(issue?.suggested).toBe('XX大学')
  })

  it('学历 / 专业缺失给出提示', () => {
    const report = auditResume(data({
      education: [{ school: 'XX大学', degree: '', major: '', startDate: '', endDate: '' }],
    }))
    expect(report.issues.some((i) => i.id === 'edu-degree-empty-0')).toBe(true)
    expect(report.issues.some((i) => i.id === 'edu-major-empty-0')).toBe(true)
  })
})

describe('简历智能体 · 一键修复', () => {
  it('只修可确定性修复的项，保留其余问题', () => {
    const original = data({
      skills: ['Go', 'Python'],
      summary: '熟悉 Django 开发',
      education: [{ school: '2016-2020 XX大学', degree: '', major: '', startDate: '', endDate: '' }],
    })
    const report = auditResume(original)
    const result = fixResume(original, report)

    expect(result.data.skills).toEqual(['Django', 'Python'])
    expect(result.data.education[0].school).toBe('XX大学')
    // 学历缺失不可自动修，保持原样
    expect(result.data.education[0].degree).toBe('')
    expect(result.fixed).toContain('skill-substring-Go')
    expect(result.fixed).toContain('edu-school-date-0')
  })

  it('修复不修改原对象', () => {
    const original = data({ skills: ['Go', 'Django'], summary: '熟悉 Django 开发' })
    const snapshot = JSON.stringify(original)
    fixResume(original)
    expect(JSON.stringify(original)).toBe(snapshot)
  })

  it('没有可修项时返回空清单', () => {
    const original = data()
    const result = fixResume(original)
    expect(result.fixed).toEqual([])
  })
})
