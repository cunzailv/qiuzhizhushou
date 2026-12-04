import { describe, it, expect } from 'vitest'
import {
  canStartAutomation, normalizeLockout, makeLockout, describeLockout, NO_LOCKOUT,
  type SafetyLockout,
} from '../src/shared/agent/safety-lockout'

describe('安全熔断锁 · 封号后不得自动重启投递', () => {
  const lockedBlock: SafetyLockout = {
    locked: true, reason: 'blocked', platform: 'boss', lockedAt: 1700000000000,
  }

  it('未上锁时允许启动', () => {
    expect(canStartAutomation(NO_LOCKOUT)).toBe(true)
    expect(canStartAutomation({ ...NO_LOCKOUT, locked: false })).toBe(true)
  })

  it('账号受限 / 验证码上锁时，一律拒绝启动', () => {
    expect(canStartAutomation(lockedBlock)).toBe(false)
    expect(canStartAutomation({ ...lockedBlock, reason: 'captcha' })).toBe(false)
    expect(canStartAutomation({ ...lockedBlock, platform: null })).toBe(false)
  })

  it('脏数据规范化：只有 locked===true 才上锁', () => {
    expect(normalizeLockout({ locked: 'true', reason: 'blocked' }).locked).toBe(false)
    expect(normalizeLockout({ locked: 1, reason: 'blocked' }).locked).toBe(false)
    expect(normalizeLockout({ locked: true, reason: 'unknown' }).reason).toBeNull()
    expect(normalizeLockout(null).locked).toBe(false)
    expect(normalizeLockout('garbage').locked).toBe(false)
  })

  it('makeLockout 生成上锁记录，同一事件复用 lockedAt 避免刷时间', () => {
    const first = makeLockout('blocked', 'boss', 1000, null)
    expect(first.locked).toBe(true)
    expect(first.reason).toBe('blocked')
    expect(first.platform).toBe('boss')
    expect(first.lockedAt).toBe(1000)

    const again = makeLockout('blocked', 'boss', 9999, first)
    expect(again.lockedAt).toBe(1000) // 复用，不刷成 9999

    const different = makeLockout('captcha', 'boss', 9999, first)
    expect(different.lockedAt).toBe(9999) // 不同事件，重置时间

    const otherPlatform = makeLockout('blocked', 'liepin', 8888, first)
    expect(otherPlatform.lockedAt).toBe(8888)
  })

  it('describeLockout 给出可操作的解锁指引', () => {
    const text = describeLockout(lockedBlock)
    expect(text).toContain('账号受限')
    expect(text).toContain('boss')
    expect(text).toContain('手动解除')
    expect(describeLockout(NO_LOCKOUT)).toBe('')
  })

  it('模拟真实链路上锁后，任何 start/resume 入口都被拦下', () => {
    // 上锁
    const lock = makeLockout('blocked', 'boss', Date.now(), null)
    // 各种恢复入口都先过 canStartAutomation
    expect(canStartAutomation(lock)).toBe(false) // campaignService.start
    expect(canStartAutomation(lock)).toBe(false) // campaignService.resume
    expect(canStartAutomation(lock)).toBe(false) // runCampaignTick
    expect(canStartAutomation(lock)).toBe(false) // triggerAutoCollect / 外部 AI RPC
    // 用户显式解锁后才能启动
    expect(canStartAutomation(NO_LOCKOUT)).toBe(true)
    expect(canStartAutomation(normalizeLockout({ locked: false }))).toBe(true)
  })
})
