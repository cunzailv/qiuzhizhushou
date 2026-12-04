// Boss 直聘专属的页面操作逻辑（已从 content/action-simulator 下沉至此）。
// 该模块只服务于 Boss 平台，不依赖任何 content 层代码。
import { randomDelay } from '../../antiBot'
import type { JobCard, MatchResult } from '../../types/job'
import type { CollectOptions } from '../types'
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
// 意外弹窗/遮罩脱困已拆分到 ./modal-deblock；本文件内部仍要调用，故 import 后再 re-export。
import { dismissUnexpectedModals } from './modal-deblock'
export { dismissUnexpectedModals } from './modal-deblock'

// CommunicationUiSnapshot 的定义已随聊天操作一起移到 ./chat-actions，这里只做类型转出。

// 文本匹配纯函数已拆分到 ./text-match。
// 注意：这里必须「先 import 再 re-export」——只写 export { x } from './text-match'
// 只是把名字转出去，本文件内部用不到它们，而下面大量 DOM 逻辑仍要直接调用。
import type { FuzzyMatchResult } from './text-match'
import {
  cleanTitle,
  cleanFullText,
  cleanCompanyName,
  isCompanyMatch,
  isTitleMatch,
  cleanCompanyNameEnhanced,
  extractTitleTokens,
  fuzzyMultiWordMatch,
} from './text-match'
// 对外 API 保持不变：历史上从本模块导入这些符号的调用方无需改一行代码。
export type { FuzzyMatchResult } from './text-match'
export {
  cleanTitle,
  cleanFullText,
  cleanCompanyName,
  isCompanyMatch,
  isTitleMatch,
  cleanCompanyNameEnhanced,
  extractTitleTokens,
  fuzzyMultiWordMatch,
} from './text-match'

export interface ActivateCardFallbackOptions {
  allowDirectUrl?: boolean
  fuzzyThreshold?: number
  maxDetailWaitMs?: number
}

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

// 按钮识别/点击已拆分到 ./apply-button，此处 import + re-export 保持对外 API 不变
import {
  isNegativeButton,
  isPositiveApplyButton,
  findApplyButtons,
  findConfiguredApplyButtons,
  clickElement,
  extractCandidateButtons,
  findWhitelistCandidate,
  selectButtonViaLlm,
  rankCandidatesLocally,
  clickApplyButtonWithResilience,
  clickApplyButton,
  recordSelfHealingEvent,
  BOSS_APPLY_SELECTORS,
  APPLY_SELECTOR,
  WHITELIST_PRIMARY,
  WHITELIST_SYNONYMS,
  COMMUNICATIVE_KEYWORDS,
  GREETING_INPUT_SELECTOR,
  COMMUNICATION_DIALOG_SELECTOR,
} from './apply-button'
export {
  isNegativeButton,
  isPositiveApplyButton,
  findApplyButtons,
  findConfiguredApplyButtons,
  clickElement,
  extractCandidateButtons,
  findWhitelistCandidate,
  selectButtonViaLlm,
  rankCandidatesLocally,
  clickApplyButtonWithResilience,
  clickApplyButton,
  recordSelfHealingEvent,
  BOSS_APPLY_SELECTORS,
  APPLY_SELECTOR,
  WHITELIST_PRIMARY,
  WHITELIST_SYNONYMS,
  COMMUNICATIVE_KEYWORDS,
} from './apply-button'

function getActionRoot(action: Element): HTMLElement {
  return (
    action.closest(
      '.job-detail-box, .job-detail-container, .job-detail-content, .job-detail-wrapper, [class*="job-detail"], .job-detail-section, .job-box',
    )
    || action.parentElement?.closest('[class*="detail"]')
    || action.parentElement
    || document.body
  ) as HTMLElement
}

// 文本匹配纯函数已拆分到 ./text-match，此处 re-export 保持对外 API 不变

function getDetailContainers(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(
    '.job-detail-box, .job-detail-container, .job-detail-content, .job-detail-wrapper, [class*="job-detail"], [class*="detail-box"], #main, .main-container'
  )).filter((c) => c.offsetWidth > 0 || c.offsetHeight > 0 || c.getClientRects().length > 0)
}

export function checkDetailPanelOffline(root: HTMLElement): boolean {
  const text = root.innerText || root.textContent || ''
  return (
    text.includes('该职位已关闭') ||
    text.includes('职位已关闭') ||
    text.includes('该职位已停止招聘') ||
    text.includes('停止招聘') ||
    text.includes('已停止招聘') ||
    text.includes('该职位已下线') ||
    text.includes('职位已下线') ||
    text.includes('职位已下架') ||
    text.includes('已下架') ||
    text.includes('已暂停招聘') ||
    text.includes('该职位已暂停沟通') ||
    text.includes('停止接受新沟通') ||
    !!root.querySelector('.job-status-closed, [class*="closed"], [class*="offline"], .btn-disabled, [class*="disabled"]')
  )
}

function findMatchingDetailPanel(
  normTitle: string,
  coreTitle: string,
  normCompany: string,
  expectedTitle = '',
  expectedCompany = '',
): HTMLElement | null {
  const containers = getDetailContainers()

  // 1. 优先从详情外层容器中校验
  for (const c of containers) {
    const text = c.innerText || c.textContent || ''
    const titleHit = isTitleMatch(text, expectedTitle)
    const companyHit = !expectedCompany || isCompanyMatch(text, expectedCompany)

    const hasApply =
      findApplyButtons(c).length > 0 ||
      !!c.querySelector(APPLY_SELECTOR) ||
      !!c.querySelector('.btn-startchat, [class*="startchat"], [class*="btn-chat"]') ||
      text.includes('立即沟通') ||
      text.includes('继续沟通')

    if (titleHit) {
      if (checkDetailPanelOffline(c)) {
        c.setAttribute('data-job-offline', 'true')
        return c
      }
      if (companyHit && hasApply) {
        return c
      }
    }
  }

  // 2. 遍历所有沟通按钮所在容器
  const actions = findApplyButtons(document)
  for (const action of actions) {
    const root = getActionRoot(action)
    const text = root.innerText || root.textContent || ''
    const titleHit = isTitleMatch(text, expectedTitle)
    const companyHit = !expectedCompany || isCompanyMatch(text, expectedCompany)
    if (titleHit && (companyHit || !expectedCompany)) {
      return root
    }
  }

  // 3. 兜底：若标题强匹配，只要包含沟通按钮或职位描述特征即可认定为对应详情
  for (const c of containers) {
    const text = c.innerText || c.textContent || ''
    const hasApply =
      findApplyButtons(c).length > 0 ||
      !!c.querySelector(APPLY_SELECTOR) ||
      !!c.querySelector('.btn-startchat, [class*="startchat"]') ||
      text.includes('立即沟通') ||
      text.includes('继续沟通')
    if (isTitleMatch(text, expectedTitle)) {
      if (checkDetailPanelOffline(c)) {
        c.setAttribute('data-job-offline', 'true')
        return c
      }
      if (hasApply || text.includes('职位描述') || text.includes('岗位职责')) {
        return c
      }
    }
  }

  return null
}

function findAnyActiveDetail(): HTMLElement | null {
  const containers = getDetailContainers()
  for (const c of containers) {
    if (checkDetailPanelOffline(c)) {
      c.setAttribute('data-job-offline', 'true')
      return c
    }
    const text = c.innerText || c.textContent || ''
    if (
      (text.includes('职位描述') || text.includes('岗位职责') || text.includes('任职要求')) &&
      (findApplyButtons(c).length > 0 || text.includes('立即沟通') || text.includes('继续沟通'))
    ) {
      return c
    }
  }

  const actions = findApplyButtons(document)
  for (const action of actions) {
    const root = getActionRoot(action)
    const text = root.innerText || root.textContent || ''
    if (
      text.includes('职位描述') ||
      text.includes('岗位职责') ||
      text.includes('任职要求') ||
      text.includes('立即沟通') ||
      text.includes('继续沟通')
    ) {
      return root
    }
  }
  return null
}

export async function activateJobCard(
  jobUrl: string,
  jobId: string,
  expectedTitle = '',
  expectedCompany = '',
): Promise<HTMLElement | null> {
  const normTitle = cleanFullText(expectedTitle)
  const coreTitle = cleanTitle(expectedTitle)
  const normCompany = cleanFullText(expectedCompany)

  // 0. 特殊情况：若当前页面本身就是独立详情页（/job_detail/xxx.html）
  if (
    typeof window !== 'undefined' &&
    (window.location.href.includes('/job_detail/') || window.location.href.includes('job-detail'))
  ) {
    const pageText = document.body.innerText || document.body.textContent || ''
    const tHit = !expectedTitle || isTitleMatch(pageText, expectedTitle)
    const cHit = !expectedCompany || isCompanyMatch(pageText, expectedCompany)
    if (tHit || cHit) {
      const detailContainer = document.querySelector<HTMLElement>(
        '.job-detail-box, .job-detail-container, .job-detail-content, .job-detail-wrapper, [class*="job-detail"], #main, .main-container',
      ) || document.body
      if (checkDetailPanelOffline(detailContainer)) {
        detailContainer.setAttribute('data-job-offline', 'true')
      }
      return detailContainer
    }
  }

  // 1. 如果当前右侧详情面板已展示此岗位且有立即沟通按钮或已下线，直接复用
  const existingDetail = findMatchingDetailPanel(normTitle, coreTitle, normCompany, expectedTitle, expectedCompany)
  if (existingDetail) {
    return existingDetail
  }

  // 2. 在左侧列表中定位目标卡片（支持双向微滚、自适应顶底复位，解决虚拟列表下卡片被回收问题）
  let cardEl: HTMLElement | null = null
  let titleLink: HTMLAnchorElement | null = null

  const getScrollContainer = (): HTMLElement | null => {
    return document.querySelector<HTMLElement>(
      '.job-list-box, .recommend-list, [class*="job-list"], [class*="result-list"], [class*="geek-list"], ul.job-list-box, .rec-job-list'
    )
  }

  const findCardInDom = (): { card: HTMLElement | null; link: HTMLAnchorElement | null } => {
    try {
      // 策略 A: URL / JobId 查找 (含 data- 属性)
      const candidateLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>(
        'a[href*="job_detail"], a[ka*="job"], [class*="job-card"] a, a[class*="job-name"], .job-card-box a'
      ))
      for (const link of candidateLinks) {
        try {
          const href = link.getAttribute('href') || (link as unknown as { href?: string }).href || ''
          if (jobId && href && href.includes(jobId)) {
            const foundCard = (link.closest('li.job-card-box, .job-card-wrapper, .recommend-job-card, li, [class*="job-card"]') || link) as HTMLElement
            return { card: foundCard, link }
          }
          if (jobUrl && href) {
            const baseOrigin = typeof window !== 'undefined' && window.location.origin ? window.location.origin : 'https://www.zhipin.com'
            const linkPath = new URL(href, baseOrigin).pathname
            const targetPath = new URL(jobUrl, baseOrigin).pathname
            if (linkPath === targetPath) {
              const foundCard = (link.closest('li.job-card-box, .job-card-wrapper, .recommend-job-card, li, [class*="job-card"]') || link) as HTMLElement
              return { card: foundCard, link }
            }
          }
        } catch {
          // ignore parsing error
        }
      }

      // 尝试 data-jobid / data-jid 属性定位
      if (jobId) {
        const dataCard = document.querySelector<HTMLElement>(`[data-jobid*="${jobId}"], [data-jid*="${jobId}"], [data-itemid*="${jobId}"]`)
        if (dataCard) {
          const link = dataCard.querySelector<HTMLAnchorElement>('a[href*="job_detail"], a[class*="job-name"], a[class*="title"]')
          return { card: dataCard, link }
        }
      }

      // 策略 B: 标题 + 公司分级模糊匹配
      const allCards = Array.from(document.querySelectorAll<HTMLElement>(
        'li.job-card-box, .job-card-wrapper, .recommend-job-card, .job-list-box > li, [class*="job-card"], [class*="jobCard"]'
      ))

      let fallbackCard: HTMLElement | null = null
      let fallbackLink: HTMLAnchorElement | null = null

      for (const el of allCards) {
        const elText = el.innerText || el.textContent || ''
        const titleHit = isTitleMatch(elText, expectedTitle)
        const companyHit = expectedCompany ? isCompanyMatch(elText, expectedCompany) : true

        if (titleHit && companyHit) {
          const link = el.querySelector<HTMLAnchorElement>('a[href*="job_detail"], a[class*="job-name"], a[class*="title"]')
          return { card: el, link }
        }

        // 如果标题强匹配，仅在未指定 expectedCompany 或公司名匹配时才作为保底候选
        // 严禁在预期公司不匹配时返回 fallbackCard，防止跨公司误点击误投递
        if (titleHit && (!expectedCompany || companyHit) && !fallbackCard) {
          fallbackCard = el
          fallbackLink = el.querySelector<HTMLAnchorElement>('a[href*="job_detail"], a[class*="job-name"], a[class*="title"]')
        }
      }

      if (fallbackCard && (!expectedCompany || isCompanyMatch(fallbackCard.innerText || fallbackCard.textContent || '', expectedCompany))) {
        return { card: fallbackCard, link: fallbackLink }
      }

      return { card: null, link: null }
    } catch {
      return { card: null, link: null }
    }
  }

  // 首次快速探测当前视口 DOM
  const initial = findCardInDom()
  if (initial.card) {
    cardEl = initial.card
    titleLink = initial.link
  } else {
    // 关键优化：若当前视口未命中，极可能是之前采集滚动到底部导致首屏顶部卡片被虚拟列表回收！
    // 立即复位回顶部重新扫描
    const scrollContainer = getScrollContainer()
    if (scrollContainer && scrollContainer.scrollTop > 50) {
      scrollContainer.scrollTop = 0
      scrollContainer.dispatchEvent(new Event('scroll', { bubbles: true }))
    }
    if (window.scrollY > 50) {
      window.scrollTo(0, 0)
      window.dispatchEvent(new Event('scroll'))
    }
    await new Promise((r) => setTimeout(r, 250))

    // 顶部复位后重新寻找
    const topScan = findCardInDom()
    if (topScan.card) {
      cardEl = topScan.card
      titleLink = topScan.link
    } else {
      // 循序向下滚动扫描（从顶部向底部逐步步进，兼顾虚拟列表按需挂载）
      for (let attempt = 0; attempt < 8; attempt++) {
        if (scrollContainer && scrollContainer.scrollHeight > scrollContainer.clientHeight) {
          scrollContainer.scrollTop += 450
          scrollContainer.dispatchEvent(new Event('scroll', { bubbles: true }))
        }
        window.scrollBy(0, 400)
        await new Promise((r) => setTimeout(r, 200))

        const stepScan = findCardInDom()
        if (stepScan.card) {
          cardEl = stepScan.card
          titleLink = stepScan.link
          break
        }
      }
    }
  }

  if (!cardEl && !titleLink) {
    return null
  }

  const target = cardEl || titleLink!

  // 3. 滚动卡片居中可视
  target.scrollIntoView({ behavior: 'smooth', block: 'center' })
  await new Promise((r) => setTimeout(r, 200))

  // 4. 清理 target="_blank"，优先点击卡片内部的交互区域（如 .job-card-left / .job-card-body）
  if (titleLink && titleLink.getAttribute('target') === '_blank') {
    titleLink.removeAttribute('target')
  }

  const clickTarget =
    cardEl?.querySelector<HTMLElement>(
      '.job-card-left, .job-card-body, .job-title, [class*="job-name"], [class*="job-info"]'
    ) || target

  const evtOpts = { bubbles: true, cancelable: true, view: window }
  try {
    clickTarget.dispatchEvent(new PointerEvent('pointerdown', evtOpts))
    clickTarget.dispatchEvent(new MouseEvent('mousedown', evtOpts))
    clickTarget.dispatchEvent(new PointerEvent('pointerup', evtOpts))
    clickTarget.dispatchEvent(new MouseEvent('mouseup', evtOpts))
  } catch { /* 预期内异常，安全忽略 */ }
  clickTarget.click()

  // 5. 循环等待详情面板展开与更新（增加下线状态识别）
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const detail = findMatchingDetailPanel(normTitle, coreTitle, normCompany, expectedTitle, expectedCompany)
    if (detail) return detail
    await new Promise((resolve) => setTimeout(resolve, 150))
  }

  // 兜底：如果右侧有任意详情面板或下线提示，直接返回
  const anyDetail = findAnyActiveDetail()
  if (anyDetail) return anyDetail

  return cardEl || titleLink || null
}

/**
 * 多阶弹性卡片激活兜底机制：
 * Tier 0: 独立 URL 详情页直接识别
 * Tier 1: 常规视口定位（ID/URL/属性/滚动扫描）
 * Tier 2: 去行政后缀模糊多词匹配 (Fuzzy Multi-Word)
 * Tier 3: 独立 URL 详情页静默直达投递
 */
export async function activateJobCardWithFallback(
  jobUrl: string,
  jobId: string,
  expectedTitle = '',
  expectedCompany = '',
  options: ActivateCardFallbackOptions = {}
): Promise<HTMLElement | null> {
  const threshold = options.fuzzyThreshold ?? 0.55
  const maxWait = options.maxDetailWaitMs ?? 4000

  // ─── Tier 0: 检查当前页面是否已是独立详情页 ───
  if (
    typeof window !== 'undefined' &&
    (window.location.href.includes('/job_detail/') || window.location.href.includes('job-detail'))
  ) {
    const pageText = document.body.innerText || document.body.textContent || ''
    const match = fuzzyMultiWordMatch(pageText, expectedTitle, expectedCompany, 0.4)
    if (match.matched || !expectedTitle) {
      const container = document.querySelector<HTMLElement>(
        '.job-detail-box, .job-detail-container, .job-detail-content, .job-detail-wrapper, [class*="job-detail"], #main, .main-container'
      ) || document.body
      if (checkDetailPanelOffline(container)) {
        container.setAttribute('data-job-offline', 'true')
      }
      return container
    }
  }

  // ─── Tier 1: 常规定位器探测 ───
  try {
    const conventionalResult = await activateJobCard(jobUrl, jobId, expectedTitle, expectedCompany)
    if (conventionalResult) {
      return conventionalResult
    }
  } catch {
    // Tier 1 抛出任何 DOM 或匹配异常时，优雅降级至 Tier 2 与 Tier 3
  }

  // ─── Tier 2: 去行政后缀模糊多词匹配 (Fuzzy Multi-Word) ───
  const allCards = Array.from(
    document.querySelectorAll<HTMLElement>(
      'li.job-card-box, .job-card-wrapper, .recommend-job-card, .job-list-box > li, [class*="job-card"], [class*="jobCard"]'
    )
  )

  let bestCard: HTMLElement | null = null
  let bestScore = 0
  let bestResult: FuzzyMatchResult | null = null

  for (const card of allCards) {
    const text = card.innerText || card.textContent || ''
    const fMatch = fuzzyMultiWordMatch(text, expectedTitle, expectedCompany, threshold)
    if (fMatch.matched && fMatch.score > bestScore) {
      bestScore = fMatch.score
      bestCard = card
      bestResult = fMatch
    }
  }

  if (bestCard && bestResult) {
    // 滚动居中并点击激活
    bestCard.scrollIntoView({ behavior: 'smooth', block: 'center' })
    await new Promise((r) => setTimeout(r, 100))

    const link = bestCard.querySelector<HTMLAnchorElement>('a[href*="job_detail"], a[class*="job-name"], a[class*="title"]')
    if (link && link.getAttribute('target') === '_blank') {
      link.removeAttribute('target')
    }

    const clickTarget =
      bestCard.querySelector<HTMLElement>(
        '.job-card-left, .job-card-body, .job-title, [class*="job-name"], [class*="job-info"]'
      ) || bestCard

    const evtOpts = { bubbles: true, cancelable: true, view: window }
    try {
      clickTarget.dispatchEvent(new PointerEvent('pointerdown', evtOpts))
      clickTarget.dispatchEvent(new MouseEvent('mousedown', evtOpts))
      clickTarget.dispatchEvent(new PointerEvent('pointerup', evtOpts))
      clickTarget.dispatchEvent(new MouseEvent('mouseup', evtOpts))
    } catch { /* 预期内异常，安全忽略 */ }
    clickTarget.click()

    // 记录自愈审计事件
    await recordSelfHealingEvent({
      source: 'self-healing.card_fallback.boss',
      message: `[Self-Healing] activate_job_card: Conventional locator failed -> Activated via fuzzyMultiWordMatch (score: ${bestScore})`,
      context: JSON.stringify({
        category: 'card_fallback',
        action: 'activate_job_card',
        mitigation: `Fuzzy multi-word match (score: ${bestScore})`,
        jobId,
        expectedTitle,
        expectedCompany,
        score: bestScore,
      }),
    })

    // M4 埋点 · Tier 2：常规定位失败，去行政后缀模糊多词命中
    void recordDiagnosticEvent({
      platform: 'boss',
      category: 'card_not_found',
      triggerDescription: `常规卡片定位器未命中岗位 ${expectedTitle} @ ${expectedCompany}`,
      bypassPath: 'fuzzy_multi_word_match',
      failedSelector: 'li.job-card-box, .job-card-wrapper, [class*="job-card"]',
      jobTitle: expectedTitle,
      success: true,
    }).catch(() => {})

    // 等待详情面板渲染
    const deadline = Date.now() + maxWait
    while (Date.now() < deadline) {
      const detail = findMatchingDetailPanel(
        cleanFullText(expectedTitle),
        cleanTitle(expectedTitle),
        cleanCompanyNameEnhanced(expectedCompany),
        expectedTitle,
        expectedCompany
      )
      if (detail) return detail
      await new Promise((r) => setTimeout(r, 100))
    }

    const anyDetail = findAnyActiveDetail()
    if (anyDetail) return anyDetail

    return bestCard
  }

  // ─── Tier 3: 独立 URL 详情页后台静默跳转直达投递 ───
  if (options.allowDirectUrl !== false && jobUrl) {
    try {
      // 校验 URL 有效性：基于 window.location.origin 解析，防止相对路径继承当前页面 /job_detail/ 导致污染
      const baseOrigin = typeof window !== 'undefined' && window.location.origin ? window.location.origin : 'https://www.zhipin.com'
      const parsedUrl = new URL(jobUrl, baseOrigin)
      const isDetailPath = (parsedUrl.pathname.includes('job_detail') || parsedUrl.pathname.startsWith('/job/')) && !parsedUrl.pathname.includes('/geek/job')
      if (isDetailPath) {
        // 记录 Tier 3 自愈事件
        await recordSelfHealingEvent({
          source: 'self-healing.card_fallback.boss',
          message: `[Self-Healing] activate_job_card: Viewport list locator and fuzzy match failed -> Silent direct URL fallback: ${parsedUrl.pathname}`,
          context: JSON.stringify({
            category: 'card_fallback',
            action: 'activate_job_card',
            mitigation: `Direct URL fallback: ${parsedUrl.href}`,
            jobUrl,
            jobId,
            expectedTitle,
            expectedCompany,
          }),
        })

        // M4 埋点 · Tier 3：模糊分词也失败，独立 URL 详情页静默直达
        void recordDiagnosticEvent({
          platform: 'boss',
          category: 'card_not_found',
          triggerDescription: `视口列表定位与模糊分词均未命中 ${expectedTitle} @ ${expectedCompany}`,
          bypassPath: 'direct_url_silent_navigation',
          jobTitle: expectedTitle,
          success: true,
        }).catch(() => {})

        // 模拟/执行 URL 静默导航至详情页
        if (typeof window !== 'undefined') {
          if (window.history?.pushState) {
            window.history.pushState({}, '', parsedUrl.pathname)
          }
          const detailContainer = document.querySelector<HTMLElement>(
            '.job-detail-box, .job-detail-container, .job-detail-content, .job-detail-wrapper, [class*="job-detail"], #main, .main-container'
          ) || document.body
          if (checkDetailPanelOffline(detailContainer)) {
            detailContainer.setAttribute('data-job-offline', 'true')
          }
          return detailContainer
        }
      }
    } catch {
      // 忽略畸形 URL
    }
  }

  return null
}

export async function navigateToNextPage(): Promise<boolean> {
  const nextButton = document.querySelector(
    '[class*="next"], [class*="page-next"], .next-page, button:last-child[class*="page"]'
  ) as HTMLElement | null

  if (nextButton && !nextButton.classList.contains('disabled') && !nextButton.hasAttribute('disabled')) {
    await randomDelay(1000, 3000)
    nextButton.click()
    return true
  }

  // Alternative: click page numbers
  const currentActive = document.querySelector('[class*="active"][class*="page"]')
  if (currentActive) {
    const nextSibling = currentActive.nextElementSibling as HTMLElement | null
    if (nextSibling && nextSibling.textContent?.match(/^\d+$/)) {
      await randomDelay(1000, 3000)
      nextSibling.click()
      return true
    }
  }

  return false
}

function jobKey(job: JobCard): string {
  return job.id || job.url || `${job.companyName}:${job.title}`
}

export async function collectJobCards(
  readCurrentCards: () => JobCard[],
  options?: CollectOptions & {
    stableRounds?: number
  },
): Promise<JobCard[]> {
  const maxJobs = options?.maxJobs ?? Infinity
  const requiredStableRounds = options?.stableRounds ?? 5
  const shouldCancel = options?.shouldCancel
  const jobs = new Map<string, JobCard>()
  let unchangedRounds = 0

  const collectCurrent = () => {
    const before = jobs.size
    for (const job of readCurrentCards()) {
      const key = jobKey(job)
      // 若已被排除（已在任务队列中），跳过以便继续向下滚动采集全新岗位
      if (
        options?.excludeJobIds?.has(key) ||
        options?.excludeJobIds?.has(job.id) ||
        options?.excludeJobIds?.has(`boss:${job.id}`) ||
        options?.excludeJobIds?.has(`${job.companyName}:${job.title}`) ||
        options?.excludeJobIds?.has(`boss:${job.companyName}:${job.title}`)
      ) {
        continue
      }
      jobs.set(key, job)
      if (jobs.size >= maxJobs) break
    }
    if (jobs.size !== before) options?.onCountChange?.(jobs.size)
    return jobs.size !== before
  }

  // Scroll every candidate scroll container AND the window to the very bottom,
  // then dispatch scroll events. This reliably triggers the page's
  // infinite-scroll / lazy-loading so more job cards get rendered.
  const scrollToBottom = () => {
    const containers = Array.from(document.querySelectorAll<HTMLElement>(
      '.job-list-box, [class*="job-list"], [class*="result-list"], .recommend-list, [class*="job-board"], [class*="rec-job"], [class*="geek-list"]',
    )).filter((c) => c.scrollHeight > c.clientHeight + 8)

    for (const c of containers) {
      c.scrollTop = c.scrollHeight
      c.dispatchEvent(new Event('scroll', { bubbles: true }))
    }
    // Fallback: many feeds listen on the document/window scroll.
    window.scrollTo(0, document.documentElement.scrollHeight)
    window.dispatchEvent(new Event('scroll', { bubbles: true }))
  }

  collectCurrent()
  while (jobs.size < maxJobs && unchangedRounds < requiredStableRounds) {
    if (shouldCancel?.()) break
    scrollToBottom()
    // Give the feed enough time to fetch & render the next batch of cards.
    await randomDelay(1200, 2000)
    if (shouldCancel?.()) break
    unchangedRounds = collectCurrent() ? 0 : unchangedRounds + 1
  }

  return Array.from(jobs.values())
}

// 聊天/沟通弹窗操作已拆分到 ./chat-actions，此处 import + re-export 保持对外 API 不变
export type { CommunicationUiSnapshot } from "./chat-actions"
import {
  snapshotCommunicationUi,
  fillGreetingMessage,
  getJobSpecificGreeting,
  getChatContacts,
  clickContact,
  hasResumeSentInChat,
  clickSendResume,
  selectAndSendResume,
  closeDetailPanel,
  getLastHrMessageFromChat,
  fillChatInputAndSend,
  closeChatDialog,
} from './chat-actions'
export {
  snapshotCommunicationUi,
  fillGreetingMessage,
  getJobSpecificGreeting,
  getChatContacts,
  clickContact,
  hasResumeSentInChat,
  clickSendResume,
  selectAndSendResume,
  closeDetailPanel,
  getLastHrMessageFromChat,
  fillChatInputAndSend,
  closeChatDialog,
} from './chat-actions'
export type { ChatContact } from './chat-actions'