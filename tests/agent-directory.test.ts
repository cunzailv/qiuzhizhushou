import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  listCustomAgents, createCustomAgent, deleteCustomAgent, getCustomAgent, updateCustomAgent,
  listWorkflows, createWorkflow, deleteWorkflow, getWorkflow, updateWorkflow,
} from '../src/shared/db/agent-directory-store'
import { BUILTIN_AGENTS, findBuiltinAgent, invokeBuiltinAgent } from '../src/shared/agent/butler/agent-directory'
import { db } from '../src/shared/db'

// Mock chrome storage（invokeBuiltinAgent 的空数据路径依赖 Dexie，日报路径依赖 storage）
const storageMap: Record<string, any> = {}
;(globalThis as any).chrome = {
  storage: {
    local: {
      get: vi.fn(async (keys: any, cb?: (res: any) => void) => {
        let res: Record<string, any> = {}
        if (typeof keys === 'string') res = { [keys]: storageMap[keys] }
        else if (Array.isArray(keys)) keys.forEach((k) => (res[k] = storageMap[k]))
        else if (typeof keys === 'object' && keys !== null) Object.keys(keys).forEach((k) => (res[k] = storageMap[k] !== undefined ? storageMap[k] : keys[k]))
        else res = { ...storageMap }
        if (cb) cb(res)
        return res
      }),
      set: vi.fn(async (items: any, cb?: () => void) => {
        Object.assign(storageMap, items)
        if (cb) cb()
      }),
      remove: vi.fn(async (keys: any, cb?: () => void) => {
        const arr = Array.isArray(keys) ? keys : [keys]
        arr.forEach((k) => delete storageMap[k])
        if (cb) cb()
      }),
      clear: vi.fn(async (cb?: () => void) => {
        Object.keys(storageMap).forEach((k) => delete storageMap[k])
        if (cb) cb()
      }),
    },
  },
  runtime: { lastError: null },
}

describe('M3 · 智能体目录 + 工作流存储 (agent-directory-store)', () => {
  beforeEach(async () => {
    await db.customAgents.clear()
    await db.workflows.clear()
    Object.keys(storageMap).forEach((k) => delete storageMap[k])
  })

  describe('自定义智能体 CRUD', () => {
    it('创建 → 列表 → 读取 → 更新 → 删除 全链路', async () => {
      const agent = await createCustomAgent({
        name: '薪酬谈判专家',
        description: '帮我分析 offer 并给谈薪话术',
        systemPrompt: '你是资深 HR 与薪酬谈判顾问',
        allowedTools: ['get_dashboard_stats', 'list_applications'],
      })

      expect(agent.id).toBeTruthy()
      expect(agent.enabled).toBe(true)
      expect(agent.name).toBe('薪酬谈判专家')

      const list = await listCustomAgents()
      expect(list.length).toBe(1)
      expect(list[0].allowedTools).toEqual(['get_dashboard_stats', 'list_applications'])

      const got = await getCustomAgent(agent.id)
      expect(got?.systemPrompt).toBe('你是资深 HR 与薪酬谈判顾问')

      await updateCustomAgent(agent.id, { name: '薪酬谈判专家 v2', enabled: false })
      const updated = await getCustomAgent(agent.id)
      expect(updated?.name).toBe('薪酬谈判专家 v2')
      expect(updated?.enabled).toBe(false)

      await deleteCustomAgent(agent.id)
      expect(await listCustomAgents()).toHaveLength(0)
    })
  })

  describe('工作流 CRUD', () => {
    it('创建 → 列表 → 读取 → 更新 lastRun → 删除 全链路', async () => {
      const wf = await createWorkflow({
        name: '每日收尾',
        description: '导出报表 + 生成日报',
        steps: [
          { tool: 'export_applications_csv', args: { limit: 50 }, label: '导出投递 CSV' },
          { tool: 'generate_daily_report', args: {}, label: '生成日报' },
        ],
      })

      expect(wf.id).toBeTruthy()
      expect(wf.steps).toHaveLength(2)

      const list = await listWorkflows()
      expect(list.length).toBe(1)

      const got = await getWorkflow(wf.id)
      expect(got?.steps[0].tool).toBe('export_applications_csv')

      await updateWorkflow(wf.id, {
        lastRun: { at: new Date().toISOString(), ok: true, summary: '2/2 步成功' },
      })
      const updated = await getWorkflow(wf.id)
      expect(updated?.lastRun?.ok).toBe(true)
      expect(updated?.lastRun?.summary).toBe('2/2 步成功')

      await deleteWorkflow(wf.id)
      expect(await listWorkflows()).toHaveLength(0)
    })
  })
})

describe('M3 · 内置智能体目录 (agent-directory)', () => {
  it('目录包含 5 个稳定 id 的智能体，findBuiltinAgent 可命中', () => {
    expect(BUILTIN_AGENTS.length).toBe(5)
    const ids = BUILTIN_AGENTS.map((a) => a.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const required of ['review', 'followup', 'resume_audit', 'daily_report', 'interview_analysis']) {
      expect(ids).toContain(required)
      expect(findBuiltinAgent(required)).toBeDefined()
    }
    expect(findBuiltinAgent('not_exist')).toBeUndefined()
  })

  it('invokeBuiltinAgent 对未知 id 返回 ok=false 且带 error', async () => {
    const res = await invokeBuiltinAgent('not_exist')
    expect(res.ok).toBe(false)
    expect(res.error).toContain('未知内置智能体')
  })

  it('invokeBuiltinAgent 复盘：无投递数据时友好引导，不报错', async () => {
    await db.applications.clear()
    const res = await invokeBuiltinAgent('review')
    expect(res.ok).toBe(true)
    expect(res.text).toContain('还没有投递记录')
  })

  it('invokeBuiltinAgent 跟进：无候选时友好引导，不报错', async () => {
    await db.applications.clear()
    const res = await invokeBuiltinAgent('followup')
    expect(res.ok).toBe(true)
    expect(res.text).toContain('没有超时未回复')
  })

  it('invokeBuiltinAgent 简历诊断：无默认简历时友好引导，不报错', async () => {
    await db.resumes.clear()
    const res = await invokeBuiltinAgent('resume_audit')
    expect(res.ok).toBe(true)
    expect(res.text).toContain('尚未找到默认简历')
  })
})
