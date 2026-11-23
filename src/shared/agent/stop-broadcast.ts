/**
 * 半自动投递「停止」的广播兜底。
 *
 * 背景：popup 的停止按钮原本只依赖组件内存里的 runningTabId。但从网页浮窗/侧栏
 * 启动投递、或关闭重开 popup 后，这个局部 state 会丢失（而「停止」按钮仍凭 runtime
 * 订阅显示为运行中），导致停止指令根本发不出去、投递继续跑。
 *
 * 广播是安全的：content 的 stopApply() 有 `if (!isApplying) return` 幂等保护，
 * 非运行中的 tab 收到 EXECUTE_STOP 是空操作，只有真正在投递的那个 tab 会停。
 *
 * 本模块保持纯函数（依赖注入 chrome 能力），便于单测覆盖「runningTabId 丢失」场景。
 */

export interface StopBroadcastDeps {
  queryTabs: (query: chrome.tabs.QueryInfo) => Promise<chrome.tabs.Tab[]>
  sendMessage: (tabId: number, message: unknown) => Promise<unknown>
}

export interface StopBroadcastResult {
  /** 成功送达 EXECUTE_STOP 的 tab 数量 */
  delivered: number
  /** 查询到的候选 tab 数量 */
  attempted: number
}

/**
 * 向所有匹配的招聘站 tab 广播 EXECUTE_STOP。
 * 单个 tab 发送失败（无 content script / 已关闭）会被忽略，不影响其它 tab。
 */
export async function broadcastExecuteStop(
  urlPatterns: string[],
  deps: StopBroadcastDeps,
): Promise<StopBroadcastResult> {
  let tabs: chrome.tabs.Tab[] = []
  try {
    tabs = await deps.queryTabs({ url: urlPatterns })
  } catch {
    return { delivered: 0, attempted: 0 }
  }

  const results = await Promise.all(
    tabs.map(async (tab) => {
      if (typeof tab.id !== 'number') return false
      try {
        await deps.sendMessage(tab.id, { type: 'EXECUTE_STOP' })
        return true
      } catch {
        // 该 tab 没有 content script 或已关闭，跳过
        return false
      }
    }),
  )

  return {
    delivered: results.filter(Boolean).length,
    attempted: tabs.length,
  }
}
