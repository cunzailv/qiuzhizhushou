// Boss 直聘 · 沟通/投递按钮的识别与点击（从 action-simulator 拆出）
//
// 职责：在页面上找到「立即沟通/打招呼」这类正向按钮，排除「不合适/取消」等负向按钮，
// 并用「技能记忆 → 标准启发式 → 语义启发式 → LLM 感知 → 本地兜底」多级降级把它点下去。
// 与卡片收集、文本匹配、聊天页操作互不耦合。
// 拆分原因：这套逻辑同时包含选择器表、正负向文案判定、AI 调用与自愈埋点，
// 混在 2500 行主文件里时，任何一级降级策略的调整都要跨越大量无关代码。

import { randomDelay } from '../../antiBot'
import {
  findBestSkill,
  upsertSkill,
  recordSkillFail,
  buildSelectorFingerprint,
} from '../../agent/skill-memory'
import type { AgentSkill } from '../../agent/types'
import { chatCompletion, checkAIConfigured } from '../../ai/api-client'
import { reportError } from '../../db/error-report'
// M4 诊断埋点：与本地同名的审计日志函数区分开，写入 auditLogs(source='self_healing')
import { recordSelfHealingEvent as recordDiagnosticEvent } from '../../db/diagnostics-store'
import { dismissUnexpectedModals } from './modal-deblock'

export interface ResilientClickContext {
  platform: string
  jobTitle: string
  company: string
  allowLlm?: boolean
  llmTimeoutMs?: number
}

export interface ResilientClickResult {
  success: boolean
  path: 'skill_memory' | 'standard_heuristic' | 'semantic_heuristic' | 'llm_perception' | 'local_heuristic_revert' | 'failed'
  usedSkill?: AgentSkill
}

export interface CandidateButtonInfo {
  index: number
  tag: string
  text: string
  className: string
  role?: string
  ariaLabel?: string
  ka?: string
  element: HTMLElement
}

export const BOSS_APPLY_SELECTORS = [
  '.btn-startchat',
  '[class*="btn-startchat"]',
  '[class*="startchat"]',
  '[class*="start-chat"]',
  '[class*="btn-chat"]',
  '[class*="chat-btn"]',
  '[ka*="startchat"]',
  '[ka*="start_chat"]',
  '[ka="job_detail_start_chat"]',
  '[ka="job_card_start_chat"]',
  'a.btn-startchat',
  'button.btn-startchat',
]

export const APPLY_SELECTOR = BOSS_APPLY_SELECTORS.join(', ')

/**
 * 负向黑名单判断：是否属于“不合适/不感兴趣/屏蔽/举报/收藏/关闭”等负向或非投递操作按钮
 */
export function isNegativeButton(el: Element): boolean {
  const text = (el.textContent || '').trim().replace(/\s+/g, '')
  const title = (el.getAttribute('title') || '').trim()
  const ariaLabel = (el.getAttribute('aria-label') || '').trim()
  const ka = (el.getAttribute('ka') || '').toLowerCase()
  const className = (typeof el.className === 'string' ? el.className : '').toLowerCase()

  const negativeKeywords = [
    '不合适',
    '不感兴趣',
    '不喜欢',
    '屏蔽',
    '举报',
    '投诉',
    '收藏',
    '已收藏',
    '关注',
    '已关注',
    '分享',
    '点赞',
    '关闭',
    '取消',
    '暂不',
    '放弃',
    '停止招聘',
    '已停止招聘',
    '职位已关闭',
    '职位已下线',
    '已下架',
    '已暂停招聘',
    '该职位已暂停沟通',
    '停止接受新沟通',
    '减少此类推荐',
    '不想看',
  ]

  for (const kw of negativeKeywords) {
    if (text.includes(kw) || title.includes(kw) || ariaLabel.includes(kw)) {
      return true
    }
  }

  // 属性维度的负向过滤（如 dislike, shield, collect, share, follow 等）
  if (
    ka.includes('dislike') ||
    ka.includes('shield') ||
    ka.includes('report') ||
    ka.includes('collect') ||
    ka.includes('share') ||
    ka.includes('follow') ||
    className.includes('dislike') ||
    className.includes('op-btn-dislike') ||
    className.includes('btn-cancel') ||
    className.includes('follow')
  ) {
    return true
  }

  return false
}

/**
 * 正向投递/沟通按钮判定：文案或特征必须为正向立即沟通，且严禁负向属性
 */
export function isPositiveApplyButton(el: Element): boolean {
  if (isNegativeButton(el)) {
    return false
  }

  const text = (el.textContent || '').trim().replace(/\s+/g, '')
  const lowerText = text.toLowerCase()
  const positiveTexts = [
    '立即沟通',
    '继续沟通',
    '立即投递',
    '聊一聊',
    '发消息',
    '与Boss沟通',
    '开聊',
    '去开聊',
    '打招呼',
    'apply',
  ]

  for (const pos of positiveTexts) {
    if (text.includes(pos) || lowerText.includes(pos)) {
      return true
    }
  }

  // 类名与属性正向特征
  const ka = (el.getAttribute('ka') || '').toLowerCase()
  const className = (typeof el.className === 'string' ? el.className : '').toLowerCase()

  if (
    className.includes('btn-startchat') ||
    className.includes('startchat') ||
    className.includes('btn-chat') ||
    className.includes('chat-btn') ||
    ka.includes('startchat') ||
    ka.includes('start_chat')
  ) {
    return true
  }

  return false
}

// ============================================================================
// 意外弹窗与遮罩脱困系统 (Unexpected Modals & Overlay De-blocking Engine)
// ============================================================================

/** 弹窗选择器合集：覆盖主流招聘平台、组件库与自研浮层 */
// 意外弹窗/遮罩脱困已拆分到 ./modal-deblock，此处 import + re-export 保持对外 API 不变

/**
 * 健壮查找所有可见的沟通/投递按钮（选择器 + 文案启发式双重探测，且严格排除任何负向/不合适按钮）
 */
export function findApplyButtons(root: Document | Element = document): HTMLElement[] {
  const scope = root || (typeof document !== 'undefined' ? document : null)
  if (!scope) return []
  const elements = Array.from(scope.querySelectorAll<HTMLElement>(APPLY_SELECTOR))
  const set = new Set<HTMLElement>()

  for (const el of elements) {
    if (isPositiveApplyButton(el)) {
      set.add(el)
    }
  }

  // 兜底：通过常见沟通文案（立即沟通、继续沟通、聊一聊、立即投递等）查找交互按钮
  const clickableCandidates = Array.from(
    scope.querySelectorAll<HTMLElement>('a, button, [role="button"], span.btn, div.btn, [class*="btn"]')
  )
  for (const el of clickableCandidates) {
    if (isPositiveApplyButton(el)) {
      set.add(el)
    }
  }

  const validButtons = Array.from(set).filter((el) => {
    // 严禁负向按钮
    if (isNegativeButton(el)) return false
    // 必须符合正向沟通按钮标准
    if (!isPositiveApplyButton(el)) return false
    // 过滤掉不可见或未渲染元素
    return el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0
  })

  // 排序：含有“立即沟通”或具有明确 .btn-startchat 主类名的按钮排在最前
  validButtons.sort((a, b) => {
    const textA = (a.textContent || '').trim()
    const textB = (b.textContent || '').trim()
    const isPrimaryA = textA.includes('立即沟通') || a.classList.contains('btn-startchat')
    const isPrimaryB = textB.includes('立即沟通') || b.classList.contains('btn-startchat')
    if (isPrimaryA && !isPrimaryB) return -1
    if (!isPrimaryA && isPrimaryB) return 1
    return 0
  })

  return validButtons
}

/**
 * 严格基于预设选择器配置查找沟通/投递按钮 (Tier 1 专用，排除无预设类名的普通元素)
 */
export function findConfiguredApplyButtons(root: Document | Element = document): HTMLElement[] {
  const scope = root || (typeof document !== 'undefined' ? document : null)
  if (!scope) return []
  const elements = Array.from(scope.querySelectorAll<HTMLElement>(APPLY_SELECTOR))
  const validButtons = elements.filter((el) => {
    if (el.hasAttribute('disabled') || el.classList.contains('disabled') || el.getAttribute('aria-disabled') === 'true') {
      return false
    }
    if (isNegativeButton(el)) {
      // M4 埋点：isNegativeButton 的实际拦截分支（纯函数本身保持无副作用）
      // 记录预设选择器命中却因负面语义被拦下的节点，避免误点"不合适"复发。
      void recordDiagnosticEvent({
        platform: 'boss',
        category: 'negative_button_blocked',
        triggerDescription: '预设选择器命中候选节点，但被负面按钮黑名单拦截，已中止点击',
        bypassPath: 'negative_blacklist_block',
        failedSelector: APPLY_SELECTOR,
        buttonText: (el.textContent || '').trim().slice(0, 40),
        success: true,
      }).catch(() => {})
      return false
    }
    if (!isPositiveApplyButton(el)) return false
    return el.offsetWidth > 0 || el.offsetHeight > 0 || (el.getClientRects && el.getClientRects().length > 0)
  })
  validButtons.sort((a, b) => {
    const textA = (a.textContent || '').trim()
    const textB = (b.textContent || '').trim()
    const isPrimaryA = textA.includes('立即沟通') || a.classList.contains('btn-startchat')
    const isPrimaryB = textB.includes('立即沟通') || b.classList.contains('btn-startchat')
    if (isPrimaryA && !isPrimaryB) return -1
    if (!isPrimaryA && isPrimaryB) return 1
    return 0
  })
  return validButtons
}

export const GREETING_INPUT_SELECTOR = [
  '[class*="greet-message"]',
  '[class*="chat-input"]',
  'textarea',
  '[class*="message-area"]',
].join(', ')

export const COMMUNICATION_DIALOG_SELECTOR = [
  '[role="dialog"]',
  '.dialog-wrap',
  '[class*="boss-dialog"]',
  '[class*="dialog-container"]',
  '[class*="dialog-wrapper"]',
  '[class*="modal"]',
  '[class*="popup"]',
  '.chat-dialog',
].join(', ')

export async function clickElement(
  selector: string,
  options?: { all?: boolean; index?: number }
): Promise<{ success: boolean; count: number }> {
  await randomDelay()

  if (options?.all) {
    const elements = document.querySelectorAll(selector)
    let count = 0
    for (const el of elements) {
      ;(el as HTMLElement).click()
      count++
      await randomDelay(500, 1500)
    }
    return { success: count > 0, count }
  }

  if (options?.index !== undefined) {
    const elements = document.querySelectorAll(selector)
    if (elements.length > options.index) {
      ;(elements[options.index] as HTMLElement).click()
      return { success: true, count: 1 }
    }
    return { success: false, count: 0 }
  }

  const element = document.querySelector(selector) as HTMLElement | null
  if (element) {
    element.click()
    return { success: true, count: 1 }
  }
  return { success: false, count: 0 }
}

// ============================================================================
// 按钮点击多阶弹性降级与技能热修复 (Button Resilience & Multi-Tier Fallback Engine)
// ============================================================================

export const WHITELIST_PRIMARY = ['立即沟通', '打招呼', '聊一聊', '投递简历', '继续沟通']
export const WHITELIST_SYNONYMS = ['立即投递', '发消息', '与Boss沟通', '开聊', '去开聊', 'apply', 'chat', '发起对话', '发送意向', '发起交谈']
export const COMMUNICATIVE_KEYWORDS = ['沟通', '投递', '聊', '对话', '交谈', '意向', '申请', '开聊', '联系', '打招呼', '发信', 'apply', 'chat']

/** 记录自愈审计日志（统一走跨上下文留痕入口，避免页面域 DB 里「留了但看不见」） */
export async function recordSelfHealingEvent(payload: {
  source: string
  message: string
  context?: string
}): Promise<void> {
  await reportError(payload)
}

/** 提取可见、未禁用、非黑名单的交互候选按钮 */
export function extractCandidateButtons(root: ParentNode): CandidateButtonInfo[] {
  if (!root) return []
  const elements = Array.from(
    root.querySelectorAll<HTMLElement>(
      'button, a, [role="button"], span.btn, div.btn, [class*="btn"], input[type="button"], input[type="submit"]'
    )
  )
  const candidates: CandidateButtonInfo[] = []
  const seen = new Set<HTMLElement>()

  for (const el of elements) {
    if (seen.has(el)) continue
    seen.add(el)

    if (
      el.offsetWidth === 0 &&
      el.offsetHeight === 0 &&
      (!el.getClientRects || el.getClientRects().length === 0)
    ) {
      continue
    }
    if (el.hasAttribute('disabled') || el.classList.contains('disabled') || el.getAttribute('aria-disabled') === 'true') {
      continue
    }
    if (isNegativeButton(el)) {
      continue
    }

    const text = (el.textContent || '').trim().replace(/\s+/g, ' ')
    const className = typeof el.className === 'string' ? el.className.trim() : ''
    const role = el.getAttribute('role') || undefined
    const ariaLabel = el.getAttribute('aria-label') || el.getAttribute('title') || undefined
    const ka = el.getAttribute('ka') || undefined

    candidates.push({
      index: candidates.length,
      tag: el.tagName.toLowerCase(),
      text: text.slice(0, 40),
      className: className.slice(0, 100),
      role,
      ariaLabel,
      ka,
      element: el,
    })

    if (candidates.length >= 15) break
  }

  return candidates
}

/** 语义文案黑白名单启发式探测 (Tier 2) */
export function findWhitelistCandidate(candidates: CandidateButtonInfo[]): CandidateButtonInfo | null {
  let best: CandidateButtonInfo | null = null
  let maxScore = 0

  for (const c of candidates) {
    const text = c.text.replace(/\s+/g, '')
    const lower = text.toLowerCase()
    let score = 0

    for (const w of WHITELIST_PRIMARY) {
      if (text === w) score = Math.max(score, 100)
      else if (text.includes(w) || lower.includes(w.toLowerCase())) score = Math.max(score, 80)
    }

    if (score === 0) {
      for (const s of WHITELIST_SYNONYMS) {
        if (text === s) score = Math.max(score, 75)
        else if (text.includes(s) || lower.includes(s.toLowerCase())) score = Math.max(score, 60)
      }
    }

    if (score > 0) {
      if (c.tag === 'button') score += 10
      if (/startchat|chat|apply/i.test(c.className) || (c.ka && /chat|apply/i.test(c.ka))) score += 10
      if (score > maxScore) {
        maxScore = score
        best = c
      }
    }
  }

  return best
}

/** LLM 感知决策降级 (Tier 3) */
export async function selectButtonViaLlm(
  candidates: CandidateButtonInfo[],
  context: { platform: string; jobTitle: string; company: string },
  timeoutMs = 8000
): Promise<{ candidate: CandidateButtonInfo; reason: string } | null> {
  if (candidates.length === 0) return null

  const serialized = candidates.map((c) => ({
    index: c.index,
    tag: c.tag,
    text: c.text,
    className: c.className,
    role: c.role,
    ariaLabel: c.ariaLabel,
    ka: c.ka,
  }))

  const systemPrompt = [
    'You are an intelligent web UI perception agent.',
    'Identify which candidate button is the genuine button to initiate communication or apply for the job position.',
    'Strictly avoid negative action buttons (e.g. close, cancel, dislike, report, favorite, follow).',
    'Respond ONLY with a JSON object in this format: {"selectedIndex": <number or null>, "confidence": <number between 0 and 1>, "reason": "<brief explanation>"}',
    'If none of the candidates is a valid communicate/apply button, return {"selectedIndex": null, "confidence": 0, "reason": "No valid button found"}.',
  ].join(' ')

  const userMessage = [
    `Target Job Title: "${context.jobTitle}"`,
    `Target Company: "${context.company}"`,
    'Candidate Interactive Elements:',
    JSON.stringify(serialized, null, 2),
  ].join('\n')

  let raw = ''
  try {
    const callPromise = chatCompletion(systemPrompt, userMessage, 0.1)
    const timeoutPromise = new Promise<string>((_, reject) =>
      setTimeout(() => reject(new Error('LLM timeout')), timeoutMs)
    )
    raw = await Promise.race([callPromise, timeoutPromise])
  } catch {
    return null
  }

  if (!raw || typeof raw !== 'string') return null

  try {
    const match = raw.match(/\{[\s\S]*?\}/)
    if (!match) return null
    const parsed = JSON.parse(match[0])
    if (
      typeof parsed.selectedIndex === 'number' &&
      parsed.selectedIndex >= 0 &&
      parsed.selectedIndex < candidates.length
    ) {
      const chosen = candidates[parsed.selectedIndex]
      if (isNegativeButton(chosen.element)) return null
      return { candidate: chosen, reason: parsed.reason || 'LLM perception decision' }
    }
  } catch {
    return null
  }

  return null
}

/** 本地启发式规则安全兜底与任务连续性保障 (Tier 4) */
export function rankCandidatesLocally(candidates: CandidateButtonInfo[]): CandidateButtonInfo | null {
  let best: CandidateButtonInfo | null = null
  let bestScore = 0

  for (const c of candidates) {
    if (isNegativeButton(c.element)) continue
    let score = 0
    const text = c.text.replace(/\s+/g, '')
    const lower = text.toLowerCase()

    for (const kw of COMMUNICATIVE_KEYWORDS) {
      if (text.includes(kw) || lower.includes(kw.toLowerCase())) {
        score += 40
        break
      }
    }

    if (/chat|apply|startchat|contact/i.test(c.className)) score += 25
    if (c.ka && /chat|apply/i.test(c.ka)) score += 25
    if (c.tag === 'button') score += 15
    if (c.role === 'button') score += 10
    if (text.length >= 2 && text.length <= 10) score += 10

    if (score > bestScore) {
      bestScore = score
      best = c
    }
  }

  return bestScore > 0 ? best : null
}

/**
 * 按钮点击多阶弹性降级体系：
 * Tier 0: Skill Memory 技能记忆优先复用 (0ms 瞬时热修复)
 * Tier 1: 预设类名常规选择器点击 (.btn-startchat)
 * Tier 2: 语义文本黑白名单启发式探测 + 动态技能沉淀
 * Tier 3: LLM 候选感知与决策降级 + 动态技能沉淀
 * Tier 4: 本地规则安全兜底回退 + 任务连续性保障
 */
export async function clickApplyButtonWithResilience(
  jobCard: HTMLElement,
  context: ResilientClickContext
): Promise<ResilientClickResult> {
  dismissUnexpectedModals()

  const platform = context.platform || 'boss'
  const pageType = 'job_detail'
  const goal = 'click_apply'

  // ─── Tier 0: Skill Memory Cache ───
  try {
    const cachedSkill = await findBestSkill(platform, pageType, goal)
    if (cachedSkill && cachedSkill.steps && cachedSkill.steps.length > 0) {
      const targetSelector =
        cachedSkill.steps[0].action?.target?.value ||
        cachedSkill.fingerprint?.cssSelector ||
        cachedSkill.selectorSignature

      if (targetSelector) {
        const targetEl =
          jobCard?.querySelector<HTMLElement>(targetSelector) ||
          document.querySelector<HTMLElement>(targetSelector)

        if (
          targetEl &&
          (targetEl.offsetWidth > 0 || targetEl.offsetHeight > 0 || (targetEl.getClientRects && targetEl.getClientRects().length > 0)) &&
          !targetEl.hasAttribute('disabled') &&
          !targetEl.classList.contains('disabled') &&
          targetEl.getAttribute('aria-disabled') !== 'true' &&
          !isNegativeButton(targetEl)
        ) {
          targetEl.click()
          await recordSelfHealingEvent({
            source: `self-healing.skill_patch.${platform}`,
            message: `[Self-Healing] click_apply: Skill memory hit -> Reused cached selector: ${targetSelector}`,
            context: JSON.stringify({
              category: 'skill_patch',
              action: 'click_apply',
              mitigation: `Reused cached selector: ${targetSelector}`,
              selector: targetSelector,
              skillId: cachedSkill.id,
              ...context,
            }),
          })
          dismissUnexpectedModals()
          return { success: true, path: 'skill_memory', usedSkill: cachedSkill }
        } else {
          await recordSkillFail(cachedSkill)
        }
      }
    }
  } catch {
    // 降级至 Tier 1
  }

  // ─── Tier 1: Configured Default Selector ───
  const standardButtons = jobCard ? findConfiguredApplyButtons(jobCard) : []
  if (standardButtons.length > 0) {
    standardButtons[0].click()
    dismissUnexpectedModals()
    return { success: true, path: 'standard_heuristic' }
  }
  const docStandardButtons = findConfiguredApplyButtons(document)
  if (docStandardButtons.length > 0) {
    docStandardButtons[0].click()
    dismissUnexpectedModals()
    return { success: true, path: 'standard_heuristic' }
  }

  // 提取候选按钮供 Tiers 2, 3, 4 使用
  const cardCandidates = jobCard ? extractCandidateButtons(jobCard) : []
  const candidates = cardCandidates.length > 0 ? cardCandidates : extractCandidateButtons(document)

  // ─── Tier 2: 语义文本白名单启发式探测 ───
  const whitelistCandidate = findWhitelistCandidate(candidates)
  if (whitelistCandidate) {
    whitelistCandidate.element.click()
    const selector = buildSelectorFingerprint(whitelistCandidate.element, jobCard || undefined)
    try {
      await upsertSkill({
        platform,
        pageType,
        goal,
        steps: [
          {
            thinking: `Semantic text heuristic matched: "${whitelistCandidate.text}"`,
            action: { type: 'click', target: { kind: 'css_selector', value: selector } },
          },
        ],
        selectorSignature: selector,
        patchSource: 'heuristic',
        remediationNotes: `Discovered apply button via semantic text heuristic: "${whitelistCandidate.text}"`,
        fingerprint: {
          cssSelector: selector,
          buttonText: whitelistCandidate.text,
          signature: `${platform}:${pageType}:${goal}:${selector}`,
        },
      })
    } catch { /* 预期内异常，安全忽略 */ }

    await recordSelfHealingEvent({
      source: `self-healing.button_fallback.${platform}`,
      message: `[Self-Healing] click_apply: Conventional selector failed -> Selected element ${selector} ("${whitelistCandidate.text}") and hot-patched to agentSkills`,
      context: JSON.stringify({
        category: 'button_fallback',
        action: 'click_apply',
        mitigation: `Selected element ${selector} ("${whitelistCandidate.text}") and hot-patched to agentSkills`,
        selector,
        buttonText: whitelistCandidate.text,
        ...context,
      }),
    })
    // M4 埋点 · Tier 2：预设选择器失效，语义启发式命中
    void recordDiagnosticEvent({
      platform,
      category: 'button_heuristic',
      triggerDescription: '预设沟通按钮选择器未命中，降级为语义文本白名单启发式',
      bypassPath: 'semantic_text_whitelist',
      failedSelector: APPLY_SELECTOR,
      buttonText: whitelistCandidate.text,
      jobTitle: context.jobTitle,
      success: true,
    }).catch(() => {})
    dismissUnexpectedModals()
    return { success: true, path: 'semantic_heuristic' }
  }

  // ─── Tier 3: LLM 感知与决策降级 ───
  if (context.allowLlm !== false) {
    try {
      const { configured } = await checkAIConfigured()
      if (configured) {
        const llmResult = await selectButtonViaLlm(candidates, context, context.llmTimeoutMs)
        if (llmResult) {
          llmResult.candidate.element.click()
          const selector = buildSelectorFingerprint(llmResult.candidate.element, jobCard || undefined)
          try {
            await upsertSkill({
              platform,
              pageType,
              goal,
              steps: [
                {
                  thinking: `LLM perception: ${llmResult.reason}`,
                  action: { type: 'click', target: { kind: 'css_selector', value: selector } },
                },
              ],
              selectorSignature: selector,
              patchSource: 'llm',
              remediationNotes: `Discovered by LLM perception: ${llmResult.reason}`,
              fingerprint: {
                cssSelector: selector,
                buttonText: llmResult.candidate.text,
                signature: `${platform}:${pageType}:${goal}:${selector}`,
              },
            })
          } catch { /* 预期内异常，安全忽略 */ }

          await recordSelfHealingEvent({
            source: `self-healing.button_fallback.${platform}`,
            message: `[Self-Healing] click_apply: Conventional selector failed -> Selected element ${selector} ("${llmResult.candidate.text}") and hot-patched to agentSkills (LLM)`,
            context: JSON.stringify({
              category: 'button_fallback',
              action: 'click_apply',
              mitigation: `Selected element ${selector} ("${llmResult.candidate.text}") and hot-patched to agentSkills (LLM)`,
              selector,
              buttonText: llmResult.candidate.text,
              reason: llmResult.reason,
              ...context,
            }),
          })
          // M4 埋点 · Tier 3：启发式未命中，LLM 感知决策命中
          void recordDiagnosticEvent({
            platform,
            category: 'button_llm',
            triggerDescription: `语义启发式未命中，触发 LLM 感知决策：${llmResult.reason}`,
            bypassPath: 'llm_perception',
            buttonText: llmResult.candidate.text,
            jobTitle: context.jobTitle,
            success: true,
          }).catch(() => {})
          dismissUnexpectedModals()
          return { success: true, path: 'llm_perception' }
        }
      }
    } catch { /* 预期内异常，安全忽略 */ }
  }

  // ─── Tier 4: 本地规则安全兜底 ───
  const localCandidate = rankCandidatesLocally(candidates)
  if (localCandidate) {
    localCandidate.element.click()
    const selector = buildSelectorFingerprint(localCandidate.element, jobCard || undefined)
    try {
      await upsertSkill({
        platform,
        pageType,
        goal,
        steps: [
          {
            thinking: `Local heuristic safety fallback: "${localCandidate.text}"`,
            action: { type: 'click', target: { kind: 'css_selector', value: selector } },
          },
        ],
        selectorSignature: selector,
        patchSource: 'heuristic',
        remediationNotes: `Recovered via Tier 4 local rule-based safety fallback: "${localCandidate.text}"`,
        fingerprint: {
          cssSelector: selector,
          buttonText: localCandidate.text,
          signature: `${platform}:${pageType}:${goal}:${selector}`,
        },
      })
    } catch { /* 预期内异常，安全忽略 */ }

    await recordSelfHealingEvent({
      source: `self-healing.button_fallback.${platform}`,
      message: `[Self-Healing] click_apply: LLM unavailable/failed -> Recovered via local heuristic safety fallback: ${selector} ("${localCandidate.text}")`,
      context: JSON.stringify({
        category: 'button_fallback',
        action: 'click_apply',
        mitigation: `Clicked fallback element ${selector} with text "${localCandidate.text}"`,
        selector,
        buttonText: localCandidate.text,
        ...context,
      }),
    })
    // M4 埋点 · Tier 4：LLM 失败/不可用，本地规则安全回退
    void recordDiagnosticEvent({
      platform,
      category: 'button_local_fallback',
      triggerDescription: 'LLM 感知不可用或调用失败，回落本地规则安全兜底',
      bypassPath: 'local_heuristic_revert',
      buttonText: localCandidate.text,
      jobTitle: context.jobTitle,
      success: true,
    }).catch(() => {})
    dismissUnexpectedModals()
    return { success: true, path: 'local_heuristic_revert' }
  }

  return { success: false, path: 'failed' }
}

export async function clickApplyButton(jobCard: HTMLElement): Promise<boolean> {
  const result = await clickApplyButtonWithResilience(jobCard, {
    platform: 'boss',
    jobTitle: '',
    company: '',
    allowLlm: true,
  })
  return result.success
}
