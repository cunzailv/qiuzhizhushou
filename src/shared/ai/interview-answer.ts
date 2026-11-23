/**
 * 面试答题助手 · AI 生成/润色回答。
 *
 * 复用底层 chatCompletion（自动读设置里的模型/API Key + 每日预算护栏），
 * 并把用户本地简历的真实经历注入 system prompt，让回答「有据可依、不编造」。
 * 未配置 AI 或调用失败时返回空串，由调用方回退到预置参考答案。
 * 这是无副作用的纯文本生成，不接入 Butler 的 47 工具循环与审批机制。
 */

import { chatCompletion } from './api-client'
import { getSharedFullResume } from '../db/shared-state'

export type AnswerMode = 'generate' | 'polish'

export interface GenerateAnswerOptions {
  /** 题目原文 */
  question: string
  /** 公司 / 岗位背景（可选） */
  company?: string
  jobTitle?: string
  /** 题目录入时附带的补充说明（如第7题的子问题） */
  hints?: string
  /** generate=从零生成回答；polish=润色用户已有草稿 */
  mode?: AnswerMode
  /** 用户已有草稿（polish 模式必填） */
  draft?: string
  /** 是否附带本地简历事实（默认 true） */
  useResume?: boolean
}

const SYSTEM_BASE = `你是一位资深的面试辅导教练，擅长帮候选人在技术面/HR 面中给出真实、具体、有说服力的回答。

铁律：
1. 绝不编造候选人没有的经历、数字、项目或技术细节。只使用下方「候选人真实背景」中提供的事实，以及题目本身的信息。
2. 用第一人称作答，口吻自然、真诚，像面试现场口头表达，不要写成论文或营销文案。
3. 结构化但克制：能用简短分段/要点说清就别堆砌；技术题要有具体做法和结果，行为题要有具体情境-动作-结果。
4. 涉及「是否做过/是否主导」这类二选一题，先明确给出肯定或否定的立场，再用真实经历支撑，绝不模棱两可。
5. 回答中文为主，专有技术名词（PHP、Redis、Lua、MySQL、JWT、RBAC 等）保留英文。
6. 不要输出「作为AI」「根据以上信息」这类元话语，直接给候选人可以照着说的答案。`

/** 从本地简历抽取可用于答题的硬事实（纯函数，便于单测） */
export function buildResumeFacts(resume: Awaited<ReturnType<typeof getSharedFullResume>>): string {
  if (!resume) return '（未读取到本地简历，请只依据题目通用常识作答，涉及个人经历处用「【请补充你的真实经历】」占位，不要编造。）'
  const lines: string[] = []
  const sd = resume.structuredData
  if (sd?.name || resume.name) lines.push(`姓名：${sd?.name || resume.name}`)
  if (sd?.yearsOfExperience) lines.push(`工作年限：约 ${sd.yearsOfExperience} 年`)
  if (sd?.skills?.length) lines.push(`技能：${sd.skills.slice(0, 20).join('、')}`)
  if (resume.profile?.profile) lines.push(`一句话画像：${resume.profile.profile}`)
  if (resume.profile?.achievementHighlights?.length) {
    lines.push(`成果亮点：${resume.profile.achievementHighlights.join('；')}`)
  }
  if (sd?.summary) lines.push(`自我评价：${sd.summary}`)
  if (sd?.workExperience?.length) {
    for (const w of sd.workExperience.slice(0, 4)) {
      const desc = (w.description || '').replace(/\s+/g, ' ').slice(0, 400)
      lines.push(`工作经历：${w.company} · ${w.position}（${w.startDate}~${w.endDate}）${desc ? `：${desc}` : ''}`)
    }
  }
  if (sd?.projects?.length) {
    for (const p of sd.projects.slice(0, 5)) {
      const desc = (p.description || '').replace(/\s+/g, ' ').slice(0, 400)
      lines.push(`项目：${p.name}（${p.role || '参与者'}，${(p.technologies || []).join('/')}）${desc ? `：${desc}` : ''}`)
    }
  }
  if (resume.rawText) lines.push(`简历原文摘录：${resume.rawText.replace(/\s+/g, ' ').slice(0, 1200)}`)
  return lines.length ? lines.join('\n') : '（简历内容为空，涉及个人经历处用「【请补充你的真实经历】」占位，不要编造。）'
}

/** 组装发给模型的 user message（纯函数，便于单测） */
export function buildAnswerUserMessage(options: GenerateAnswerOptions, resumeFacts: string): string {
  const { question, company, jobTitle, hints, mode = 'generate', draft } = options
  const parts: string[] = []
  parts.push('==== 候选人真实背景 ====')
  parts.push(resumeFacts)
  parts.push('')
  if (company || jobTitle) {
    parts.push('==== 面试场景 ====')
    parts.push([company && `公司：${company}`, jobTitle && `岗位：${jobTitle}`].filter(Boolean).join('  '))
    parts.push('')
  }
  parts.push('==== 题目 ====')
  parts.push(question)
  if (hints) {
    parts.push('')
    parts.push('题目补充说明/子问题：')
    parts.push(hints)
  }
  parts.push('')
  if (mode === 'polish' && draft?.trim()) {
    parts.push('==== 候选人已写的草稿（请在此基础上润色，保留真实信息与原意）====')
    parts.push(draft)
    parts.push('')
    parts.push('请输出润色后的完整回答。')
  } else {
    parts.push('请给出这道题的面试回答。')
  }
  return parts.join('\n')
}

export interface InterviewAnswerResult {
  /** 生成的回答；AI 未配置或失败时为空串 */
  answer: string
  /** 是否由 AI 生成 */
  fromAI: boolean
  /** 失败原因（用于 UI 提示回退到预置答案） */
  error?: string
}

export async function generateInterviewAnswer(options: GenerateAnswerOptions): Promise<InterviewAnswerResult> {
  const resume = options.useResume === false ? null : await getSharedFullResume().catch(() => null)
  const facts = buildResumeFacts(resume)
  const systemPrompt = `${SYSTEM_BASE}\n\n==== 候选人真实背景（唯一可信事实来源）====\n${facts}`
  const userMessage = buildAnswerUserMessage(options, facts)

  try {
    const answer = await chatCompletion(systemPrompt, userMessage, 0.4)
    if (!answer || !answer.trim()) {
      return { answer: '', fromAI: false, error: 'AI 未配置或调用失败' }
    }
    return { answer: answer.trim(), fromAI: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { answer: '', fromAI: false, error: message }
  }
}
