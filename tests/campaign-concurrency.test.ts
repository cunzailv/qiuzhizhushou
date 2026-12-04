import { describe, it, expect, beforeEach, vi } from 'vitest'

/**
 * Campaign 读-改-写并发安全回归（2026-12-04）。
 *
 * 修复前：getCampaign() → 改 → saveCampaign() 无锁，两个任务同时完成时
 * 后写者用旧快照整份覆盖，配额只 +1，投递数被少算。
 * 修复后：所有写走 mutateCampaign 串行链，必须验证并发下不丢更新。
 */

const mockStorage: Record<string, any> = {}

/** 模拟真实 storage 的异步延迟，让并发读改写必然交错 */
function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

beforeEach(() => {
  for (const k of Object.keys(mockStorage)) delete mockStorage[k]
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (keys: string | string[]) => {
          await delay(1) // 模拟 IO 延迟，制造交错窗口
          if (typeof keys === 'string') return { [keys]: mockStorage[keys] }
          const res: Record<string, any> = {}
          for (const k of keys) res[k] = mockStorage[k]
          return res
        }),
        set: vi.fn(async (obj: Record<string, any>) => {
          await delay(1)
          Object.assign(mockStorage, obj)
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys]
          for (const k of list) delete mockStorage[k]
        }),
      },
    },
  })
})

async function loadQueueStore() {
  return import('../src/shared/agent/queue-store')
}

describe('campaign 并发安全：配额不丢更新', () => {
  it('两个任务同时完成，配额必须 +2（修复前只 +1）', async () => {
    const qs = await loadQueueStore()
    const cmp = await qs.createNewCampaign({ boss: 10 }, ['boss'])
    // 手工塞两个 running 任务
    cmp.tasks.push(
      {
        id: 't1', jobId: 'j1', platform: 'boss', jobTitle: 'PHP 开发', company: 'A 公司',
        jobUrl: 'https://example.com/1', status: 'running', attempts: 1, createdAt: Date.now(),
      } as any,
      {
        id: 't2', jobId: 'j2', platform: 'boss', jobTitle: '后端开发', company: 'B 公司',
        jobUrl: 'https://example.com/2', status: 'running', attempts: 1, createdAt: Date.now(),
      } as any,
    )
    await qs.saveCampaign(cmp)

    // 并发回执：两个任务同时完成
    await Promise.all([
      qs.updateTaskResult('t1', { status: 'done' }),
      qs.updateTaskResult('t2', { status: 'done' }),
    ])

    const after = await qs.getCampaign()
    expect(after).not.toBeNull()
    expect(after!.quotas.boss.applied).toBe(2) // 关键：不能是 1
    expect(after!.tasks.find((t) => t.id === 't1')!.status).toBe('done')
    expect(after!.tasks.find((t) => t.id === 't2')!.status).toBe('done')
  })

  it('十个任务同时完成，配额必须 +10', async () => {
    const qs = await loadQueueStore()
    const cmp = await qs.createNewCampaign({ boss: 50 }, ['boss'])
    for (let i = 0; i < 10; i++) {
      cmp.tasks.push({
        id: `t${i}`, jobId: `j${i}`, platform: 'boss', jobTitle: `岗位${i}`, company: `公司${i}`,
        jobUrl: `https://example.com/${i}`, status: 'running', attempts: 1, createdAt: Date.now(),
      } as any)
    }
    await qs.saveCampaign(cmp)

    await Promise.all(
      Array.from({ length: 10 }, (_, i) => qs.updateTaskResult(`t${i}`, { status: 'done' })),
    )

    const after = await qs.getCampaign()
    expect(after!.quotas.boss.applied).toBe(10)
  })

  it('done 与 skipped 并发，两个计数器各自正确', async () => {
    const qs = await loadQueueStore()
    const cmp = await qs.createNewCampaign({ boss: 10 }, ['boss'])
    cmp.tasks.push(
      {
        id: 'a', jobId: 'ja', platform: 'boss', jobTitle: 'A', company: 'A',
        jobUrl: 'https://example.com/a', status: 'running', attempts: 1, createdAt: Date.now(),
      } as any,
      {
        id: 'b', jobId: 'jb', platform: 'boss', jobTitle: 'B', company: 'B',
        jobUrl: 'https://example.com/b', status: 'running', attempts: 1, createdAt: Date.now(),
      } as any,
    )
    await qs.saveCampaign(cmp)

    await Promise.all([
      qs.updateTaskResult('a', { status: 'done' }),
      qs.updateTaskResult('b', { status: 'skipped' }),
    ])

    const after = await qs.getCampaign()
    expect(after!.quotas.boss.applied).toBe(1)
    expect(after!.quotas.boss.skipped).toBe(1)
  })

  it('并发认领不会把同一任务发给两个执行器（防重复投递）', async () => {
    const qs = await loadQueueStore()
    const cmp = await qs.createNewCampaign({ boss: 10 }, ['boss'])
    cmp.tasks.push({
      id: 'only', jobId: 'jonly', platform: 'boss', jobTitle: '唯一岗位', company: 'C',
      jobUrl: 'https://example.com/only', status: 'pending', attempts: 0, createdAt: Date.now(),
    } as any)
    await qs.saveCampaign(cmp)

    const [r1, r2] = await Promise.all([qs.claimNextTask(), qs.claimNextTask()])
    const claimed = [r1.task, r2.task].filter(Boolean)
    // 同一任务只能被认领一次
    expect(claimed.length).toBe(1)
    expect(claimed[0]!.id).toBe('only')
  })

  it('并发日志写入不丢条目', async () => {
    const qs = await loadQueueStore()
    await qs.createNewCampaign({ boss: 10 }, ['boss'])

    await Promise.all(
      Array.from({ length: 8 }, (_, i) => qs.appendCampaignLog(`并发日志 ${i}`, 'info')),
    )

    const after = await qs.getCampaign()
    const hit = after!.logs.filter((l) => l.message.startsWith('并发日志'))
    expect(hit.length).toBe(8)
  })

  it('mutateCampaign 异常不会卡死后续写入', async () => {
    const qs = await loadQueueStore()
    await qs.createNewCampaign({ boss: 10 }, ['boss'])

    await expect(
      qs.mutateCampaign(async () => { throw new Error('模拟写入异常') }),
    ).rejects.toThrow('模拟写入异常')

    // 后续写入仍能正常进行
    const ok = await qs.mutateCampaign(async (c) => {
      if (!c) return false
      c.quotas.boss.quota = 20
      await qs.saveCampaign(c)
      return true
    })
    expect(ok).toBe(true)
    const after = await qs.getCampaign()
    expect(after!.quotas.boss.quota).toBe(20)
  })
})
