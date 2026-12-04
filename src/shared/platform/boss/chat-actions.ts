// Boss 直聘 · 聊天/沟通弹窗操作（从 action-simulator 拆出）
//
// 职责：进入沟通弹窗之后的一切动作 —— 快照当前 UI、填打招呼语、点联系人、
// 发简历、读 HR 回复、发送聊天输入、关闭弹窗。与「列表页找卡片/点按钮」是两个阶段。
// 拆分原因：聊天页与列表页的选择器、时序、容错策略完全不同，混在同一个文件里
// 排查「点了发送但消息没出去」这类问题时要在两千行里来回跳。

import { randomDelay } from '../../antiBot'
import type { JobCard, MatchResult } from '../../types/job'
import { GREETING_INPUT_SELECTOR, COMMUNICATION_DIALOG_SELECTOR } from './apply-button'
import { dismissUnexpectedModals } from './modal-deblock'

export interface CommunicationUiSnapshot {
  inputs: Set<Element>
  visibleDialogs: Set<Element>
  // 扩展字段（新平台适配器使用；Boss 保留默认空值）
  hasInput?: boolean
  inputSelector?: string
  sendButton?: string
  applyButtons?: number
}

function isVisible(element: Element): boolean {
  const style = window.getComputedStyle(element)
  return style.display !== 'none'
    && style.visibility !== 'hidden'
    && style.opacity !== '0'
}

export function snapshotCommunicationUi(): CommunicationUiSnapshot {
  return {
    inputs: new Set(document.querySelectorAll(GREETING_INPUT_SELECTOR)),
    visibleDialogs: new Set(
      Array.from(document.querySelectorAll(COMMUNICATION_DIALOG_SELECTOR))
        .filter(isVisible),
    ),
  }
}

async function closeGreetingDialog(dialog: Element): Promise<boolean> {
  if (!dialog.isConnected) return true

  const closeSelector = [
    '[aria-label*="关闭"]',
    '[aria-label="Close"]',
    '[title*="关闭"]',
    '[class*="dialog-close"]',
    '[class*="modal-close"]',
    '[class*="popup-close"]',
    '[class*="icon-close"]',
    'button[class*="close"]',
  ].join(', ')
  const closeButton = (
    dialog.querySelector(closeSelector)
    || Array.from(dialog.querySelectorAll<HTMLElement>('button, [role="button"], i, span'))
      .find((candidate) => ['×', '✕', '✖'].includes(candidate.textContent?.trim() || ''))
  ) as HTMLElement | null

  if (closeButton) {
    await randomDelay(200, 500)
    closeButton.click()
    return true
  }
  return false
}

export async function fillGreetingMessage(
  message: string,
  snapshot: CommunicationUiSnapshot = {
    inputs: new Set(),
    visibleDialogs: new Set(),
  },
): Promise<boolean> {
  // Wait for either a greeting editor or a standalone communication modal.
  const deadline = Date.now() + 5000
  let textarea: HTMLTextAreaElement | null = null
  while (Date.now() < deadline && !textarea) {
    const candidates = Array.from(
      document.querySelectorAll<HTMLTextAreaElement>(GREETING_INPUT_SELECTOR),
    )
    textarea = candidates.reverse().find((candidate) => !snapshot.inputs.has(candidate)) || null
    if (textarea) break

    const newDialogs = Array.from(
      document.querySelectorAll(COMMUNICATION_DIALOG_SELECTOR),
    ).filter((dialog) => isVisible(dialog) && !snapshot.visibleDialogs.has(dialog))
    for (const dialog of newDialogs.reverse()) {
      // Close pre-existing dialogs (stale from previous interactions) so
      // they don't block the greeting flow, but do NOT return true — we
      // haven't sent a greeting yet. Continue waiting for the textarea.
      await closeGreetingDialog(dialog)
      // Don't return — continue the while loop to find the textarea
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  if (textarea) {
    textarea.value = message
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    textarea.dispatchEvent(new Event('change', { bubbles: true }))
    await randomDelay(300, 800)

    // Find and click send button
    const dialog = textarea.closest(
      `${COMMUNICATION_DIALOG_SELECTOR}, [class*="popover"], [class*="greeting"]`,
    ) || textarea.parentElement || document.body
    const sendBtn = dialog.querySelector(
      '[class*="send"], button[type="submit"], [class*="submit"]'
    ) as HTMLElement | null

    if (sendBtn) {
      await randomDelay(500, 1500)
      sendBtn.click()
      if (dialog !== document.body) await closeGreetingDialog(dialog)
      return true
    }
  }

  return false
}

export function getJobSpecificGreeting(
  resumeName: string,
  job: JobCard,
  match: MatchResult,
): string {
  const relevantSkills = match.skillMatch
    .filter(Boolean)
    .slice(0, 3)
    .join('、')
  const experience = relevantSkills
    ? `我有${relevantSkills}相关经验，`
    : '我的经历与该岗位方向较匹配，'
  return `您好，我是${resumeName}，看到${job.companyName}正在招聘“${job.title}”。${experience}希望能进一步沟通。`
}

// ─── 聊天页操作（/web/geek/chat）───

export interface ChatContact {
  id: string
  name: string
  company: string
  element: HTMLElement
}

/** 获取聊天页左侧联系人列表 */
export function getChatContacts(): ChatContact[] {
  const contacts: ChatContact[] = []

  // Boss 聊天页联系人容器：DIV.chat-user.v2
  const container = document.querySelector('[class*="chat-user"]')
  if (!container) return contacts

  // 联系人项是容器内的直接子 DIV
  const items = container.querySelectorAll(':scope > div, :scope > a, :scope > li')
  items.forEach((el, i) => {
    const text = (el.textContent || '').trim()
    if (!text || text.length < 5) return

    // 排除非联系人的 UI 元素（过滤栏、标签页等）
    const excludeWords = ['全部未读', '全部', '未读', '新招呼', '仅沟通', '有交换', '有面试', '不感兴趣', 'AI筛选', '提交', '更多', '已读', '筛选']
    if (excludeWords.some(w => text.startsWith(w) || text === w)) return

    // 必须有时间戳格式（HH:MM）或名称格式才是联系人
    const hasTime = /\d{1,2}:\d{2}/.test(text.slice(0, 6))
    if (!hasTime && text.length < 15) return

    // 提取名称（时间戳后面的中文字符）
    const cleanText = text.replace(/^\d{1,2}:\d{2}/, '').trim()
    const nameMatch = cleanText.match(/^([一-龥]{2,4})/)
    const name = nameMatch ? nameMatch[1] : cleanText.slice(0, 5)
    const company = cleanText.slice(name.length, name.length + 15).trim()

    contacts.push({
      id: el.getAttribute('data-id') || el.getAttribute('data-uid') || `chat-${i}`,
      name,
      company,
      element: el as HTMLElement,
    })
  })

  return contacts
}

/** 点击联系人打开对话 */
export async function clickContact(contact: ChatContact): Promise<boolean> {
  contact.element.scrollIntoView({ behavior: 'smooth', block: 'center' })
  await new Promise((r) => setTimeout(r, 600))

  // 尝试多种点击方式
  const el = contact.element
  el.click()
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
  el.dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, view: window }))

  // 也尝试点击元素内的第一个链接或可交互子元素
  const inner = el.querySelector('a, button, [class*="name"], [class*="title"]') as HTMLElement | null
  if (inner) {
    inner.click()
    inner.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
  }

  await new Promise((r) => setTimeout(r, 1000))
  return true
}

/**
 * 检查当前对话是否已发过简历。
 * 在聊天记录中搜索已发送标记文本。
 */
export function hasResumeSentInChat(): boolean {
  const markers = ['附件简历请求已发送', '简历已发送', '已发送简历', '附件简历已投递', '简历请求已发送']
  const chatArea = document.querySelector('[class*="chat-content"], [class*="chat-message"], [class*="message-list"], [class*="chat-dialog"]')
  const body = (chatArea?.textContent || document.body.textContent || '')
  return markers.some((m) => body.includes(m))
}

/** 在对话工具栏中找「发简历」按钮并点击 */
export async function clickSendResume(): Promise<boolean> {
  await new Promise((r) => setTimeout(r, 1000))

  // 只搜 button，且文本精确等于「发简历」
  let btn: HTMLElement | null = null
  const allBtnTexts: string[] = []
  for (const b of document.querySelectorAll<HTMLElement>('button')) {
    const t = (b.textContent || '').trim()
    if (t.length >= 2 && t.length <= 15) allBtnTexts.push(t)
    if (t === '发简历') { btn = b; break }
  }
  console.log('[clickSendResume] All buttons:', allBtnTexts.join(', '))
  console.log('[clickSendResume] Found btn:', btn ? (btn.textContent || '').trim() : 'NULL')

  if (!btn) return false

  btn.scrollIntoView({ block: 'center' })
  await new Promise((r) => setTimeout(r, 300))
  btn.click()
  await new Promise((r) => setTimeout(r, 1500))
  return true
}

/** 在简历弹窗中选简历并点发送 */
export async function selectAndSendResume(): Promise<boolean> {
  // 等待弹窗出现
  await new Promise((r) => setTimeout(r, 1000))

  // 收集弹窗内所有按钮文字供调试
  const allBtns = document.querySelectorAll('button, [role="button"], [class*="btn"]')
  const btnList = Array.from(allBtns).map(b => (b.textContent || '').trim()).filter(t => t.length >= 2 && t.length <= 10).join(',')
  console.log('[selectAndSendResume] Buttons in dialog:', btnList || 'none')

  // 找并点击「发送」或「确定」按钮
  const keywords = ['发送', '确定', '确认发送', '立刻投递', '立即投递', '投递']
  let sendBtn: HTMLElement | null = null

  // 优先在弹窗/modal 内搜索
  const dialog = document.querySelector('[class*="dialog"], [class*="modal"], [class*="drawer"], [class*="popup"], .dialog-wrap')
  const root = (dialog as ParentNode) || document
  const all = root.querySelectorAll<HTMLElement>('button, span, a, div')
  for (const el of all) {
    const text = (el.textContent || '').trim()
    if (keywords.includes(text)) {
      sendBtn = el.closest('button') as HTMLElement | null || el
      break
    }
  }

  // 全局兜底
  if (!sendBtn) {
    for (const el of document.querySelectorAll<HTMLElement>('button')) {
      if (keywords.includes((el.textContent || '').trim())) {
        sendBtn = el; break
      }
    }
  }

  if (!sendBtn) return false

  sendBtn.click()
  await new Promise((r) => setTimeout(r, 1500))
  return true
}

/** 关闭详情侧边面板（非推荐岗位释放资源，并清理意外遮罩） */
export async function closeDetailPanel(): Promise<void> {
  dismissUnexpectedModals()

  // Boss 详情面板关闭方式多样：点 X 按钮 / 点遮罩 / ESC
  const closeBtn = document.querySelector(
    '.job-detail-container [class*="close"], .job-detail-box [class*="close"], [class*="detail-close"]'
  ) as HTMLElement | null
  if (closeBtn && closeBtn.offsetParent !== null) {
    closeBtn.click()
    await new Promise((r) => setTimeout(r, 300))
    dismissUnexpectedModals()
    return
  }
  // 兜底：ESC
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await new Promise((r) => setTimeout(r, 300))
  dismissUnexpectedModals()
}

/** 从 Boss 聊天会话中提取最后一条由对方（HR/面试官）发出的提问或消息 */
export function getLastHrMessageFromChat(): {
  text: string
  sender?: string
  time?: string
} | null {
  // Boss 直聘聊天面板消息项选择器：通常由 .item-friend / [class*="friend"] 标识对方消息
  const chatMessages = Array.from(
    document.querySelectorAll<HTMLElement>(
      '.chat-message .item-friend, [class*="message-list"] [class*="friend"], [class*="chat-item"][class*="friend"], .chat-record .item-friend',
    ),
  )

  if (chatMessages.length === 0) {
    const allItems = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.chat-message [class*="item"], [class*="message-item"], [class*="chat-record"] > div',
      ),
    )
    for (let i = allItems.length - 1; i >= 0; i--) {
      const el = allItems[i]
      const cls = (el.className || '').toLowerCase()
      if (!cls.includes('myself') && !cls.includes('system') && !cls.includes('time')) {
        chatMessages.push(el)
        break
      }
    }
  }

  if (chatMessages.length === 0) return null
  const lastItem = chatMessages[chatMessages.length - 1]

  const textEl =
    lastItem.querySelector<HTMLElement>(
      '.text, [class*="text"], .chat-text, [class*="message-content"]',
    ) || lastItem
  const rawText = (textEl.textContent || '').replace(/\s+/g, ' ').trim()
  if (!rawText) return null

  const nameEl = lastItem.querySelector<HTMLElement>('[class*="name"]')
  const timeEl = lastItem.querySelector<HTMLElement>('[class*="time"]')

  return {
    text: rawText,
    sender: nameEl?.textContent?.trim() || 'HR',
    time: timeEl?.textContent?.trim(),
  }
}

/** 将生成的建议话术自动填入聊天输入框，并支持模拟点击发送 */
export async function fillChatInputAndSend(
  text: string,
  sendImmediately = false,
): Promise<boolean> {
  const inputEl = document.querySelector<HTMLElement>(
    '#chat-input, [contenteditable="true"], .chat-input, textarea[class*="input"], [class*="chat-input"] [contenteditable]',
  )

  if (!inputEl) {
    console.warn('[fillChatInputAndSend] Chat input not found')
    return false
  }

  inputEl.scrollIntoView({ block: 'center' })
  inputEl.focus()
  await new Promise((r) => setTimeout(r, 100))

  if (inputEl.isContentEditable) {
    inputEl.innerHTML = ''
    document.execCommand('insertText', false, text)
    inputEl.dispatchEvent(new Event('input', { bubbles: true }))
    inputEl.dispatchEvent(new Event('change', { bubbles: true }))
  } else {
    ;(inputEl as HTMLInputElement | HTMLTextAreaElement).value = text
    inputEl.dispatchEvent(new Event('input', { bubbles: true }))
    inputEl.dispatchEvent(new Event('change', { bubbles: true }))
  }

  await new Promise((r) => setTimeout(r, 200))

  if (sendImmediately) {
    const sendBtn = document.querySelector<HTMLElement>(
      'button.btn-send, [class*="btn-send"], button[class*="send"], [class*="op-btn-send"], button:has-text("发送")',
    )
    if (sendBtn && sendBtn.offsetParent !== null) {
      sendBtn.click()
    } else {
      inputEl.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          bubbles: true,
        }),
      )
    }
  }

  return true
}

/** 关闭当前弹窗 */
export async function closeChatDialog(): Promise<void> {
  const closeSelectors = [
    '[class*="dialog"] [class*="close"]',
    '[class*="modal"] [class*="close"]',
    '.dialog-container [class*="close"]',
    '[class*="dialog"] .icon-close',
    '.ant-modal-close',
  ]
  for (const sel of closeSelectors) {
    const btn = document.querySelector(sel) as HTMLElement | null
    if (btn && btn.offsetParent !== null) {
      btn.click()
      await new Promise((r) => setTimeout(r, 300))
      return
    }
  }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await new Promise((r) => setTimeout(r, 300))
}
