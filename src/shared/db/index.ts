import Dexie, { type Table } from 'dexie'
import type { Resume } from '../types/resume'
import type { Application } from '../types/application'
import type { AgentSkill } from '../agent/types'
import type { CompanyMemory, DecisionLog, FollowUpSuggestion } from '../types/butler'
import type { AuditRecord } from './audit-store'
import type { CareerProfile } from './career-store'
import type { Experience } from '../types/experience'
import type { AiUsageRecord } from '../types/ai-usage'

export interface InterviewEvent {
  id: string
  applicationId: string
  companyName: string
  jobTitle: string
  interviewDate: string
  location: string
  notes: string
  notified: boolean
  createdAt: string
}

export interface BlacklistItem {
  id: string
  companyName: string
  reason: string
  addedAt: string
}

/** 岗位匹配分析记录 */
export interface MatchAnalysisRecord {
  id: string
  resumeId: string
  resumeName: string
  jobDescription: string
  jobTitle?: string
  result: {
    overallScore: number
    skillMatch: string[]
    skillGap: string[]
    strengths: string[]
    weaknesses: string[]
    improvementSuggestions: string[]
    recommendation: string
  }
  createdAt: string
}

/** H3 · 投递流程运行记录（状态机持久化） */
export interface ApplyRunRecord {
  jobId: string
  state: string
  /** 运行上下文快照（平台/岗位/简历等，恢复用） */
  context?: Record<string, unknown>
  updatedAt: string
}

/** H5 · 错误日志记录 */
export interface ErrorRecord {
  id: string
  createdAt: string
  source: string
  message: string
  stack?: string
  context?: string
}

/** M3 · 自定义智能体（用户通过对话创建的角色/专家） */
export interface CustomAgent {
  id: string
  name: string
  description: string
  /** 系统提示词：定义该智能体的角色、专长与行为边界 */
  systemPrompt: string
  /** 允许调用的工具名白名单；空数组 = 仅只读工具 */
  allowedTools: string[]
  enabled: boolean
  createdAt: string
  updatedAt: string
}

/** M3 · 工作流步骤：一次工具调用 */
export interface WorkflowStep {
  /** 工具名，须存在于能力总线 */
  tool: string
  /** 该工具的入参 */
  args: Record<string, unknown>
  /** 人类可读的步骤说明 */
  label: string
}

/** M3 · 工作流（多步任务编排，串行执行） */
export interface Workflow {
  id: string
  name: string
  description: string
  steps: WorkflowStep[]
  enabled: boolean
  createdAt: string
  updatedAt: string
  /** 最近一次运行结果摘要 */
  lastRun?: { at: string; ok: boolean; summary: string }
}

export class BossZhipinDB extends Dexie {
  resumes!: Table<Resume, string>
  applications!: Table<Application, string>
  blacklist!: Table<BlacklistItem, string>
  interviewEvents!: Table<InterviewEvent, string>
  settings!: Table<{ key: string; value: unknown }, string>
  matchAnalyses!: Table<MatchAnalysisRecord, string>
  agentSkills!: Table<AgentSkill, string>
  companyMemories!: Table<CompanyMemory, string>
  decisionLogs!: Table<DecisionLog, string>
  followUps!: Table<FollowUpSuggestion, string>
  auditLogs!: Table<AuditRecord, string>
  careerProfiles!: Table<CareerProfile, string>
  applyRuns!: Table<ApplyRunRecord, string>
  errors!: Table<ErrorRecord, string>
  experiences!: Table<Experience, string>
  aiUsage!: Table<AiUsageRecord, number>
  customAgents!: Table<CustomAgent, string>
  workflows!: Table<Workflow, string>

  constructor() {
    super('BossZhipinAssistant')

    this.version(1).stores({
      resumes: 'id, name, isDefault, createdAt',
      applications: 'id, jobId, companyName, status, appliedAt, matchScore',
      blacklist: 'id, companyName',
      interviewEvents: 'id, applicationId, interviewDate',
      settings: 'key',
    })

    this.version(2).stores({
      matchAnalyses: 'id, resumeId, createdAt',
    })

    this.version(3).stores({
      agentSkills: 'id, platform, pageType, goal, [platform+pageType+goal], lastUsedAt, expiresAt',
    })

    this.version(4).stores({
      companyMemories: 'id, companyName, jobTitle, updatedAt',
      decisionLogs: 'id, source, subject, createdAt',
      followUps: 'id, applicationId, companyName, createdAt, dismissed',
    })

    this.version(5).stores({
      auditLogs: 'id, createdAt, source, platform, result',
      careerProfiles: 'id',
    })

    this.version(6).stores({
      agentSkills: 'id, platform, pageType, goal, [platform+pageType+goal], lastUsedAt, expiresAt',
    }).upgrade(async (tx) => {
      // F3：为存量技能补齐 enabled 标记（旧记录默认启用）
      await tx
        .table<AgentSkill, string>('agentSkills')
        .toCollection()
        .modify((skill: AgentSkill) => {
          if (skill.enabled === undefined) skill.enabled = true
        })
    })

    this.version(7).stores({
      applyRuns: 'jobId, state, updatedAt',
      errors: 'id, createdAt, source, message',
    })

    this.version(8).stores({
      agentSkills: 'id, platform, pageType, goal, [platform+pageType+goal], [platform+goal], lastUsedAt, expiresAt',
    }).upgrade(async (tx) => {
      // M1：为存量技能补齐 patchSource（历史存量记录默认标记为 heuristic 启发式）
      await tx
        .table<AgentSkill, string>('agentSkills')
        .toCollection()
        .modify((skill: AgentSkill) => {
          if (skill.patchSource === undefined) {
            skill.patchSource = 'heuristic'
          }
        })
    })

    // L3 经验记忆：从真实投递结果归纳的可检索判断，带证据、可过期、可驳回
    this.version(9).stores({
      experiences: 'id, pattern, verdict, sampleSize, expiresAt, createdAt, enabled',
    })

    // 成本治理：真实 token usage + traceId，支持按功能/模型归集
    this.version(10).stores({
      aiUsage: '++id, at, date, traceId, model, presetId, feature, cached',
    })

    // M3：管家全能中枢 —— 自定义智能体 + 工作流
    this.version(11).stores({
      customAgents: 'id, name, enabled, createdAt',
      workflows: 'id, name, enabled, createdAt',
    })
  }
}

export const db = new BossZhipinDB()
