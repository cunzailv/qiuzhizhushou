/**
 * 半自动「投两个就跳沟通页卡住」跨页面续跑回归测试（2026-11-17）。
 *
 * 现场：Boss 点「立即沟通」整页跳到 /web/geek/chat，直接销毁 content script，
 * 内存里的 for 循环和 history.back() 恢复都来不及跑（新代码日志出现 0 次）。
 * 这些用例锁定「落盘会话 → 聊天页回退 → 列表页续跑 → 停止/关机清标记」整条链路。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import {
  MANUAL_RUN_SESSION_KEY,
  isValidManualRunSession,
  shouldReturnFromChat,
  shouldResumeOnListPage,
  isChatUrl,
  type ManualRunSession,
} from '../src/shared/agent/manual-run-session'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf-8')

const listSession: ManualRunSession = {
  sourceUrl: 'https://www.zhipin.com/web/geek/job?query=%E5%90%8E%E7%AB%AF&city=101210100',
  mode: 'batch',
  filters: null,
  startedAt: Date.now(),
}

describe('会话数据结构校验', () => {
  it('存储键固定，便于跨版本读取同一份续跑状态', () => {
    expect(MANUAL_RUN_SESSION_KEY).toBe('aibot_manual_run_session')
  })

  it('合法的列表页会话通过校验', () => {
    expect(isValidManualRunSession(listSession)).toBe(true)
  })

  it('脏数据 / 旧数据不通过校验，避免误跳转', () => {
    expect(isValidManualRunSession(null)).toBe(false)
    expect(isValidManualRunSession({})).toBe(false)
    expect(isValidManualRunSession({ sourceUrl: '', mode: 'batch' })).toBe(false)
    expect(isValidManualRunSession({ sourceUrl: 'https://x.com', mode: 'autopilot' })).toBe(false)
  })
})

describe('聊天页回退决策', () => {
  it('聊天页 + 有效会话 → 回退', () => {
    expect(shouldReturnFromChat({ isChatPage: true, session: listSession })).toBe(true)
  })

  it('非聊天页不回退', () => {
    expect(shouldReturnFromChat({ isChatPage: false, session: listSession })).toBe(false)
  })

  it('没有会话（正常浏览聊天）不回退', () => {
    expect(shouldReturnFromChat({ isChatPage: true, session: null })).toBe(false)
  })

  it('来源 URL 自身就是聊天页 → 拒绝，避免来回跳死循环', () => {
    const bad: ManualRunSession = { ...listSession, sourceUrl: 'https://www.zhipin.com/web/geek/chat' }
    expect(shouldReturnFromChat({ isChatPage: true, session: bad })).toBe(false)
    expect(shouldResumeOnListPage({ isListPage: true, session: bad })).toBe(false)
  })
})

describe('列表页续跑决策', () => {
  it('列表页 + 有效会话 → 续跑', () => {
    expect(shouldResumeOnListPage({ isListPage: true, session: listSession })).toBe(true)
  })

  it('非列表页不续跑', () => {
    expect(shouldResumeOnListPage({ isListPage: false, session: listSession })).toBe(false)
  })

  it('没有会话不续跑', () => {
    expect(shouldResumeOnListPage({ isListPage: true, session: null })).toBe(false)
  })
})

describe('聊天 URL 识别', () => {
  it('Boss / 通用聊天路径都能识别', () => {
    expect(isChatUrl('https://www.zhipin.com/web/geek/chat')).toBe(true)
    expect(isChatUrl('https://www.zhipin.com/web/geek/chat/index')).toBe(true)
    expect(isChatUrl('https://www.zhipin.com/web/geek/message?x=1')).toBe(true)
  })

  it('岗位搜索页不误判为聊天页', () => {
    expect(isChatUrl('https://www.zhipin.com/web/geek/job?query=php')).toBe(false)
  })
})

describe('跨页面续跑链路静态契约', () => {
  const content = read('src/content/index.ts')

  it('启动半自动时落盘会话（记录来源列表页）', () => {
    expect(content).toContain('await saveManualRunSession({')
    expect(content).toContain('sourceUrl: window.location.href,')
  })

  it('init 时聊天页自动回退，列表页自动续跑', () => {
    expect(content).toContain('void autoReturnFromChatIfNeeded(pageType)')
    expect(content).toContain('void autoResumeOnListPageIfNeeded(pageType)')
    expect(content).toContain('window.location.href = session!.sourceUrl')
  })

  it('续跑靠 shared applied ids 幂等跳过已沟通岗位', () => {
    expect(content).toContain('void startApply(session!.mode, session!.filters ?? undefined, true)')
    expect(content).toContain('const appliedJobIds = await getSharedAppliedJobIds()')
  })

  it('正常结束 / 用户停止 / 全局关 bot 都会清标记', () => {
    expect(content).toContain('void clearManualRunSession()')
    expect(read('src/background/index.ts')).toContain('void clearManualRunSession()')
  })
})
