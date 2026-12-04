// M3 · 内置智能体目录
// 把扩展里既有的「分析型能力」抽象成可被管家对话调用的智能体。
// invokeBuiltinAgent 是统一入口：按 agentId 分发到对应纯函数，返回结构化结果，
// 不新增第二套业务逻辑，全部复用既有 Agent 实现。

import { getAllApplications } from '../../db/application-store'
import { getInterviewEvents, getUpcomingInterviews } from '../../db/interview-store'
import { getDefaultResume } from '../../db/resume-store'
import { buildReview, type ReviewResult } from './review-planner'
import { scanFollowUps, generateFollowUpMessage } from './followup-planner'
import { generateDailyButlerReport } from './daily-report-generator'

export interface BuiltinAgentMeta {
  id: string
  name: string
  description: string
  /** 一句话告诉用户它擅长什么 */
  capability: string
}

/** 内置智能体目录（稳定 id，管家与能力清单共用） */
export const BUILTIN_AGENTS: BuiltinAgentMeta[] = [
  {
    id: 'review',
    name: '复盘智能体',
    description: '复盘投递→沟通→面试→Offer 漏斗，按岗位/平台统计命中率，给出策略与权重校准建议。',
    capability: '分析近期投递漏斗、回复率、岗位命中率，输出复盘与校准建议',
  },
  {
    id: 'followup',
    name: '跟进智能体',
    description: '扫描超时未回复的投递，生成跟进话术草稿（不自动发送）。',
    capability: '找出该跟进的投递并生成跟进话术草稿',
  },
  {
    id: 'resume_audit',
    name: '简历诊断智能体',
    description: '对默认简历做结构/内容诊断，指出问题与可改进点。',
    capability: '诊断简历结构与内容问题，给出改进方向',
  },
  {
    id: 'daily_report',
    name: '日报智能体',
    description: '生成今日求职战报（投递、回复、面试、下一步建议）。',
    capability: '生成今日求职战报与下一步建议',
  },
  {
    id: 'interview_analysis',
    name: '面试分析智能体',
    description: '分析面试日历（待面试/历史面试）、面试转化率与备考建议。',
    capability: '分析面试安排与转化率，给出备考建议',
  },
]

export function findBuiltinAgent(id: string): BuiltinAgentMeta | undefined {
  return BUILTIN_AGENTS.find((a) => a.id === id)
}

export interface BuiltinAgentResult {
  ok: boolean
  agent: string
  /** 给用户看的自然语言结果 */
  text: string
  /** 结构化结果，供进一步加工或落盘 */
  data?: unknown
  error?: string
}

/**
 * 统一分发入口：按 agentId 调用内置智能体，返回自然语言结果。
 * 全部为只读分析，不产生真实投递/修改。
 */
export async function invokeBuiltinAgent(agentId: string): Promise<BuiltinAgentResult> {
  switch (agentId) {
    case 'review': {
      const apps = await getAllApplications()
      if (apps.length === 0) {
        return { ok: true, agent: agentId, text: '当前还没有投递记录，先投递产生数据后再复盘。' }
      }
      const review: ReviewResult = buildReview(apps, { days: 14 })
      const byTitle = review.byTitle.slice(0, 5)
        .map((t) => `  - ${t.title}：投递 ${t.count}，回复率 ${t.replyRate}%`)
        .join('\n')
      const text = `📊 **近 ${review.period} 复盘**：\n- 累计投递 ${review.total} 家，回复率 ${review.replyRate}%\n- 漏斗：已读 ${review.funnel.read} · 沟通 ${review.funnel.communicating} · 面试 ${review.funnel.interview} · 录用 ${review.funnel.hired} · 不合适 ${review.funnel.rejected}\n\n**岗位命中率**：\n${byTitle || '  - 暂无'}\n\n**建议**：\n${review.suggestions.slice(0, 4).map((s, i) => `  ${i + 1}. ${s}`).join('\n')}\n${review.calibration.suggested ? `\n⚠️ ${review.calibration.message}` : ''}`
      return { ok: true, agent: agentId, text, data: review }
    }

    case 'followup': {
      const apps = await getAllApplications()
      const candidates = scanFollowUps(apps, { days: 2 })
      if (candidates.length === 0) {
        return { ok: true, agent: agentId, text: '当前没有超时未回复、需要跟进的投递。保持关注即可。' }
      }
      const top = candidates.slice(0, 5).map((c) => {
        return `  - 【${c.app.companyName}】${c.app.jobTitle}（${c.daysSince} 天未回复）\n    话术：${generateFollowUpMessage(c.app)}`
      }).join('\n')
      const text = `🔔 **跟进建议**（共 ${candidates.length} 条需跟进）：\n${top}\n\n以上话术为草稿，需你确认后手动发送，不会自动发出。`
      return { ok: true, agent: agentId, text, data: { count: candidates.length } }
    }

    case 'resume_audit': {
      const resume = await getDefaultResume()
      if (!resume) {
        return { ok: true, agent: agentId, text: '尚未找到默认简历，请先在「简历」页上传并设为默认。' }
      }
      const sd = resume.structuredData
      const skills = sd?.skills ?? []
      const work = sd?.workExperience ?? []
      const summary = sd?.summary ?? ''
      const issues: string[] = []
      if (skills.length < 5) issues.push('技能标签偏少（建议 ≥8 个，覆盖目标岗位关键词）')
      if (work.length === 0) issues.push('缺少工作经历条目')
      if (summary.trim().length < 20) issues.push('个人总结/亮点过短或缺失')
      const highlights: string[] = []
      if (skills.length >= 8) highlights.push(`技能标签充足（${skills.length} 个）`)
      if (work.length >= 2) highlights.push(`有 ${work.length} 段工作经历`)
      const text = `🧐 **简历诊断**（《${resume.name}》）：\n\n**亮点**：\n${highlights.length ? highlights.map((h) => `  - ${h}`).join('\n') : '  - 暂未识别出突出亮点'}\n\n**待改进**：\n${issues.length ? issues.map((i) => `  - ${i}`).join('\n') : '  - 结构完整，无明显短板'}\n\n💡 可对我说「简历加上技能 Docker、K8s」快速补技能，或在简历页深度编辑。`
      return {
        ok: true,
        agent: agentId,
        text,
        data: { resumeName: resume.name, skillCount: skills.length, workCount: work.length, issues, highlights },
      }
    }

    case 'daily_report': {
      const report = await generateDailyButlerReport('manual')
      const lines = [
        `📋 **今日战报**：${report.summary}`,
        '',
        `**漏斗**：扫描 ${report.funnel.scanned} · 投递 ${report.funnel.applied} · 已读 ${report.funnel.read} · 沟通 ${report.funnel.communicating} · 面试 ${report.funnel.interview} · 回复率 ${report.funnel.replyRate}%`,
        `**安全护栏**：健康度 ${report.guardrailStatus.safetyScore} 分`,
        '',
        '**明日建议**：',
        ...report.nextDayActionPlan.keyTips.map((t) => `  - ${t}`),
      ]
      return { ok: true, agent: agentId, text: lines.join('\n'), data: report }
    }

    case 'interview_analysis': {
      const [events, upcoming, apps] = await Promise.all([
        getInterviewEvents(),
        getUpcomingInterviews(),
        getAllApplications(),
      ])
      const now = new Date()
      const past = events.filter((e) => new Date(e.interviewDate) < now)
      const interviewCount = apps.filter((a) => a.status === 'interview' || a.status === 'hired').length
      const rate = apps.length > 0 ? Math.round((interviewCount / apps.length) * 100) : 0
      const upcomingLines = upcoming.slice(0, 5).map((e) => {
        const d = new Date(e.interviewDate)
        return `  - 🗓️ ${d.toLocaleString('zh-CN')} ｜【${e.companyName}】${e.jobTitle}`
      }).join('\n')
      const text = `📅 **面试分析**：\n- 待面试 ${upcoming.length} 场，历史已面 ${past.length} 场\n- 投递→面试转化率 ${rate}%\n\n**待面试安排**：\n${upcoming.length ? upcomingLines : '  - 暂无待面试'}\n\n💡 面试前建议：提前研究 JD，准备「项目经历 + 量化成果」话术，自我介绍控制在 90 秒内。`
      return { ok: true, agent: agentId, text, data: { upcoming: upcoming.length, past: past.length, rate } }
    }

    default:
      return { ok: false, agent: agentId, text: '', error: `未知内置智能体：${agentId}` }
  }
}
