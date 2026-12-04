// Boss 直聘 · 意外弹窗与遮罩脱困（从 action-simulator 拆出）
//
// 职责单一：发现并关闭挡住列表/详情的第三方弹窗与遮罩，让后续的卡片激活、
// 按钮点击不被拦截。与「找按钮 / 点按钮 / 收集卡片」互不耦合。
// 拆分原因：这套逻辑自带一整套选择器与关键词表，混在 2500 行的主文件里时，
// 调一个弹窗关键词要跨越大量无关代码。

// M4 诊断埋点：与本地同名的审计日志函数区分开，写入 auditLogs(source='self_healing')
import { recordSelfHealingEvent as recordDiagnosticEvent } from '../../db/diagnostics-store'

const MODAL_CONTAINER_SELECTORS = [
  '.dialog-wrap',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[aria-modal="true"]',
  '.boss-dialog',
  '[class*="dialog-box"]',
  '[class*="dialog-container"]',
  '.dialog-lib-box',
  '.chat-dialog',
  '.boss-popup',
  '[class*="popup-wrap"]',
  '[class*="popup-box"]',
  '[class*="modal-wrap"]',
  '[class*="modal-dialog"]',
  '[class*="modal-container"]',
  '.ant-modal',
  '.el-dialog',
  '.el-dialog__wrapper',
  '[class*="guide-dialog"]',
  '[class*="banner-dialog"]',
].join(', ')

/** 遮罩层选择器合集：覆盖各平台与主流 UI 库的半透明全屏背景 */
const MASK_BACKDROP_SELECTORS = [
  '.dialog-mask',
  '.modal-backdrop',
  '.v-modal',
  '.mask',
  '[class*="dialog-mask"]',
  '[class*="modal-backdrop"]',
  '[class*="v-modal"]',
  '[class*="popup-mask"]',
  '[class*="ant-modal-mask"]',
  '[class*="el-overlay"]',
  '[class*="modal-overlay"]',
  '[class*="backdrop"]',
].join(', ')

/** 常见非正向/关闭/取消文案启发式白名单 */
const DISMISS_BUTTON_TEXTS = [
  '取消',
  '放弃',
  '暂不',
  '我知道了',
  '知道了',
  '关闭',
  '忽略',
  '下次再说',
  '暂不体验',
  '暂不参与',
  '再看看',
  '退出',
  '拒绝',
  '跳过',
  '稍后再说',
]

/** 干扰/负向/非核心阻塞弹窗关键词 */
const UNEXPECTED_MODAL_KEYWORDS = [
  // 负向反馈与减少推荐
  '不合适的原因',
  '为什么不合适',
  '减少此类推荐',
  '选择原因',
  '不感兴趣',
  '不想看该',
  '屏蔽该公司',
  '不喜欢',
  '不再显示',
  '关闭推荐',
  // 客户端/APP 推广与升级通知
  '下载APP',
  '下载客户端',
  '扫码下载',
  '体验新版',
  '新版本上线',
  '升级提示',
  '立即升级',
  '更新提示',
  '版本更新',
  '升级新版',
  '安装客户端',
  '系统升级',
  // 调研问卷与活动浮层
  '问卷调研',
  '满意度评价',
  '求职体验调研',
  '求职反馈',
  '活动详情',
  '新人专享',
  '抽奖',
  '体验问卷',
  '给个好评',
  // 非关键提醒与引导
  '防骗提醒',
  '求职安全提醒',
  '安全防范小贴士',
  '温馨提示',
  '新手引导',
  '功能推荐',
  '隐私政策更新',
  '服务协议更新',
]

/**
 * 判断是否属于必须严格保护的正向交互弹窗或高危风控验证（严禁误杀）
 */
function isProtectedDialog(el: HTMLElement): boolean {
  const text = el.textContent || ''

  // 1. 正常打招呼开聊弹窗（包含输入框或打招呼关键词）
  const hasGreetingText =
    text.includes('打招呼') ||
    text.includes('开聊') ||
    text.includes('发送打招呼语') ||
    text.includes('编辑打招呼语') ||
    text.includes('发送简历') ||
    text.includes('打个招呼')
  const hasGreetingInput = !!el.querySelector(
    'textarea, div[contenteditable="true"], input[type="text"], [class*="chat-input"], [class*="greeting"]'
  )
  if (hasGreetingText && (hasGreetingInput || el.classList.contains('chat-dialog') || el.className.includes('chat'))) {
    return true
  }

  // 2. 真实安全风控滑块验证（需交由风控模块或人工介入，不可静默强关）
  const hasCaptchaMarker =
    text.includes('滑块验证') ||
    text.includes('请完成安全验证') ||
    text.includes('滑动验证') ||
    text.includes('安全验证') ||
    text.includes('验证码') ||
    !!el.querySelector('.geetest_holder, [class*="geetest"], [class*="captcha"], #nc_container, [class*="baxia"]')
  if (hasCaptchaMarker) {
    return true
  }

  // 3. 每日沟通上限硬阻断（由风控检测器统一感知并停止整场任务，不作为普通弹窗强关）
  if (text.includes('沟通上限') || text.includes('沟通次数已达上限') || (text.includes('已达上限') && text.includes('沟通'))) {
    return true
  }

  // 4. 主岗位详情展示抽屉（非阻塞性弹窗）
  if (
    (el.classList.contains('job-detail-box') || el.classList.contains('job-detail-container')) &&
    !el.getAttribute('role')?.includes('dialog')
  ) {
    return true
  }

  return false
}

/** 扩展自有 UI 不能被自愈清理当成页面弹窗/遮罩隐藏 */
function isExtensionOwnedUi(el: HTMLElement): boolean {
  if (el.id === 'boss-assistant-panel' || el.id === 'boss-assistant-trigger') return true
  return typeof el.closest === 'function'
    && !!el.closest('#boss-assistant-panel, #boss-assistant-trigger')
}

/**
 * 自动识别并关闭页面上的意外阻塞性弹窗（例如“请选择不合适的原因”、“升级提示”、“APP推荐”、“问卷”等）
 * 解除半透明遮罩与 body 滚动/指针锁定，保证自动化与用户操作畅通无阻。
 *
 * @param doc 目标文档（默认为 document）
 * @returns boolean 若有任何弹窗关闭、遮罩清除或视图复原，返回 true；若页面无任何阻塞，返回 false。
 */
export function dismissUnexpectedModals(doc: Document = document): boolean {
  let dismissed = false

  try {
    if (!doc || !doc.body) return false

    // 1. 扫描页面中所有潜在弹窗
    const dialogs = Array.from(doc.querySelectorAll<HTMLElement>(MODAL_CONTAINER_SELECTORS))

    for (const dialog of dialogs) {
      if (isExtensionOwnedUi(dialog)) continue
      // 忽略不可见元素
      if (
        dialog.offsetWidth === 0 &&
        dialog.offsetHeight === 0 &&
        (!dialog.getClientRects || dialog.getClientRects().length === 0)
      ) {
        continue
      }

      // 保护正向打招呼与风控验证弹窗
      if (isProtectedDialog(dialog)) {
        continue
      }

      const text = dialog.textContent || ''
      const isKnownUnexpected = UNEXPECTED_MODAL_KEYWORDS.some((kw) => text.includes(kw))
      const hasDialogRole =
        dialog.getAttribute('role') === 'dialog' ||
        dialog.getAttribute('role') === 'alertdialog' ||
        dialog.getAttribute('aria-modal') === 'true'

      // 若命中干扰关键词，或属于非保护的通用浮层弹窗
      if (isKnownUnexpected || hasDialogRole) {
        // Step 1: 优先点击“取消”/“我知道了”等文本型按钮
        const cancelBtn = Array.from(
          dialog.querySelectorAll<HTMLElement>('button, a, span, [role="button"], div')
        ).find((el) => {
          const t = el.textContent?.trim() || ''
          return (
            DISMISS_BUTTON_TEXTS.includes(t) ||
            el.classList.contains('btn-cancel') ||
            el.className.includes('cancel') ||
            el.className.includes('dismiss')
          )
        })

        if (cancelBtn) {
          try {
            cancelBtn.click()
            dismissed = true
          } catch { /* 预期内异常，安全忽略 */ }
        } else {
          // Step 2: 查找关闭图标（.icon-close, SVG, unicode × 等）
          const closeBtn = Array.from(
            dialog.querySelectorAll<HTMLElement>(
              'button, a, span, i, [role="button"], ' +
                '.icon-close, .dialog-close, .iboss-close, .boss-popup__close, .ant-modal-close, .el-dialog__close, ' +
                '[aria-label*="close" i], [aria-label*="关闭"], [title*="关闭"], [title*="close" i], ' +
                '.close, [class*="close" i], [class*="Close"], button svg, a svg'
            )
          ).find((el) => {
            const t = el.textContent?.trim() || ''
            return (
              t === '×' ||
              t === '✕' ||
              t === '✖' ||
              t === '╳' ||
              t === 'X' ||
              t === 'x' ||
              el.tagName.toLowerCase() === 'svg' ||
              !!el.querySelector('svg') ||
              el.className.toLowerCase().includes('close') ||
              el.getAttribute('aria-label')?.toLowerCase().includes('close')
            )
          })

          if (closeBtn) {
            try {
              closeBtn.click()
              dismissed = true
            } catch { /* 预期内异常，安全忽略 */ }
          }
        }

        // Step 3: 发送 ESC 键盘事件兜底
        try {
          const escEvent = new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            keyCode: 27,
            which: 27,
            bubbles: true,
            cancelable: true,
          })
          dialog.dispatchEvent(escEvent)
          const targetWin = doc.defaultView || window
          targetWin.dispatchEvent(escEvent)
          doc.dispatchEvent(escEvent)
        } catch { /* 预期内异常，安全忽略 */ }

        // Step 4: 强制隐藏/清除仍残留的弹窗 DOM 节点，防止卡死
        if (
          dialog.isConnected &&
          dialog.style.display !== 'none' &&
          (dialog.offsetWidth > 0 || dialog.offsetHeight > 0 || (dialog.getClientRects && dialog.getClientRects().length > 0))
        ) {
          dialog.style.display = 'none'
          dialog.style.pointerEvents = 'none'
          dismissed = true
        }
      }
    }

    // 2. 检查页面是否存在正在活跃的正向交互弹窗
    const hasActiveChatDialog = Array.from(
      doc.querySelectorAll<HTMLElement>('.chat-dialog, .dialog-wrap, [class*="chat-modal"]')
    ).some(
      (d) =>
        isProtectedDialog(d) &&
        d.style.display !== 'none' &&
        (d.offsetWidth > 0 || d.offsetHeight > 0 || (d.getClientRects && d.getClientRects().length > 0))
    )

    // 3. 清理遗留的孤立遮罩层与全屏高 z-index 阻塞浮层
    if (!hasActiveChatDialog) {
      const masks = doc.querySelectorAll<HTMLElement>(MASK_BACKDROP_SELECTORS)
      for (const mask of Array.from(masks)) {
        if (isExtensionOwnedUi(mask)) continue
        if (mask.style.display === 'none') continue
        if (mask.offsetWidth > 0 || mask.offsetHeight > 0 || (mask.getClientRects && mask.getClientRects().length > 0)) {
          mask.style.display = 'none'
          mask.style.pointerEvents = 'none'
          dismissed = true
        }
      }

      // 探测高 z-index (>= 1000) 的全屏固定定位遮蔽层
      const fixedDivs = doc.querySelectorAll<HTMLElement>('div[style*="fixed"], div[style*="z-index"]')
      for (const div of Array.from(fixedDivs)) {
        if (isExtensionOwnedUi(div)) continue
        if (div.style.display === 'none') continue
        const style = div.style
        const zIndex = parseInt(style.zIndex, 10)
        if (
          (style.position === 'fixed' || style.position === 'absolute') &&
          zIndex >= 1000 &&
          (div.offsetWidth > 0 || div.offsetHeight > 0)
        ) {
          div.style.display = 'none'
          div.style.pointerEvents = 'none'
          dismissed = true
        }
      }
    }

    // 4. 彻底复原 Body 与 DocumentElement 视口滚动与交互（解除 scroll freeze / pointer-events freeze）
    if (!hasActiveChatDialog) {
      if (doc.body) {
        if (doc.body.style.overflow === 'hidden') {
          doc.body.style.overflow = ''
          dismissed = true
        }
        if (doc.body.style.position === 'fixed') {
          doc.body.style.position = ''
          dismissed = true
        }
        if (doc.body.style.pointerEvents === 'none') {
          doc.body.style.pointerEvents = ''
          dismissed = true
        }
        const lockClasses = ['modal-open', 'dialog-open', 'has-modal', 'popup-show', 'overflow-hidden']
        for (const cls of lockClasses) {
          if (doc.body.classList.contains(cls)) {
            doc.body.classList.remove(cls)
            dismissed = true
          }
        }
      }

      if (doc.documentElement) {
        if (doc.documentElement.style.overflow === 'hidden') {
          doc.documentElement.style.overflow = ''
          dismissed = true
        }
        if (doc.documentElement.style.pointerEvents === 'none') {
          doc.documentElement.style.pointerEvents = ''
          dismissed = true
        }
      }
    }
  } catch {
    // 任务优先保障：永不向外抛出异常
  }

  // M4 埋点：弹窗/遮罩/滚动锁死被强制清除时记录归因（fire-and-forget，不阻断主链路）
  if (dismissed) {
    void recordDiagnosticEvent({
      platform: 'boss',
      category: 'modal_dismissed',
      triggerDescription: '检测到意外弹窗、全屏遮罩或视口滚动锁死',
      bypassPath: 'force_dismiss_and_viewport_restore',
      success: true,
    }).catch(() => {})
  }

  return dismissed
}
