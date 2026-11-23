// 半自动「停止」广播兜底回归：
// 修复「点停止报『未找到运行中的页面』但投递还在继续」——根因是 popup 的
// runningTabId 局部 state 丢失，停止指令发不出去。广播是可靠兜底。
import { describe, expect, it, vi } from 'vitest'
import {
  broadcastExecuteStop,
  type StopBroadcastDeps,
} from '../src/shared/agent/stop-broadcast'

const PATTERNS = ['https://www.zhipin.com/*', 'https://www.liepin.com/*']

function depsWith(
  tabs: Array<{ id?: number; url: string }>,
  sendImpl?: (tabId: number, message: unknown) => Promise<unknown>,
): { deps: StopBroadcastDeps; send: ReturnType<typeof vi.fn> } {
  const queryTabs = vi.fn(async () => tabs as chrome.tabs.Tab[])
  const send = vi.fn(
    sendImpl ?? (async () => ({ success: true })),
  )
  return {
    deps: {
      queryTabs: queryTabs as unknown as StopBroadcastDeps['queryTabs'],
      sendMessage: send as unknown as StopBroadcastDeps['sendMessage'],
    },
    send,
  }
}

describe('停止广播兜底', () => {
  it('把 EXECUTE_STOP 发给所有招聘站 tab，并统计成功送达数', async () => {
    const { deps, send } = depsWith([
      { id: 11, url: 'https://www.zhipin.com/web/geek/job' },
      { id: 22, url: 'https://www.liepin.com/job' },
    ])

    const result = await broadcastExecuteStop(PATTERNS, deps)

    expect(result).toEqual({ delivered: 2, attempted: 2 })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenCalledWith(11, { type: 'EXECUTE_STOP' })
    expect(send).toHaveBeenCalledWith(22, { type: 'EXECUTE_STOP' })
  })

  it('runningTabId 丢失场景：仍能靠广播命中真正运行中的那个 tab', async () => {
    // 模拟 popup 重开：唯一运行中的 tab 是 22，但 popup 已不记得它。
    // 广播遍历所有 tab，只有 isApplying=true 的 content 会真正停（幂等由 content 保证）。
    const { deps, send } = depsWith([
      { id: 11, url: 'https://www.zhipin.com/web/geek/job' },
      { id: 22, url: 'https://www.liepin.com/job' },
      { id: 33, url: 'https://www.51job.com/job' },
    ])

    const result = await broadcastExecuteStop(PATTERNS, deps)

    // 三个 tab 都收到停止信号 → 运行中的那个必然被覆盖
    expect(result.delivered).toBe(3)
    expect(send.mock.calls.map((c) => c[0])).toEqual([11, 22, 33])
  })

  it('部分 tab 没有 content script / 已关闭时忽略失败，其余照常送达', async () => {
    const { deps } = depsWith(
      [
        { id: 11, url: 'https://www.zhipin.com/web/geek/job' },
        { id: 22, url: 'https://www.liepin.com/job' },
      ],
      async (tabId) => {
        if (tabId === 11) throw new Error('Receiving end does not exist')
        return { success: true }
      },
    )

    const result = await broadcastExecuteStop(PATTERNS, deps)

    expect(result).toEqual({ delivered: 1, attempted: 2 })
  })

  it('没有有效 tab id 时不发送，返回 0', async () => {
    const { deps, send } = depsWith([
      { url: 'https://www.zhipin.com/web/geek/job' }, // 无 id
    ])

    const result = await broadcastExecuteStop(PATTERNS, deps)

    expect(result).toEqual({ delivered: 0, attempted: 1 })
    expect(send).not.toHaveBeenCalled()
  })

  it('没有任何招聘站 tab 时返回 0，不抛错', async () => {
    const { deps } = depsWith([])

    const result = await broadcastExecuteStop(PATTERNS, deps)

    expect(result).toEqual({ delivered: 0, attempted: 0 })
  })

  it('tabs.query 抛错时静默返回 0，不阻断停止流程', async () => {
    const deps: StopBroadcastDeps = {
      queryTabs: vi.fn(async () => {
        throw new Error('chrome.tabs.query failed')
      }) as unknown as StopBroadcastDeps['queryTabs'],
      sendMessage: vi.fn(async () => ({})),
    }

    const result = await broadcastExecuteStop(PATTERNS, deps)

    expect(result).toEqual({ delivered: 0, attempted: 0 })
  })
})
