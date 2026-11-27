import { describe, it, expect } from 'vitest'
import { runAgentEvals } from '../src/shared/agent/agent-eval'

describe('AI 策略评测集', () => {
  it('golden case 全部通过', () => {
    const report = runAgentEvals()
    expect(report.total).toBeGreaterThanOrEqual(10)
    expect(report.failed).toBe(0)
    expect(report.passed).toBe(report.total)
  })

  it('每个 case 都有可读结果', () => {
    const report = runAgentEvals()
    for (const r of report.results) {
      expect(r.id).toBeTruthy()
      expect(r.group).toBeTruthy()
      expect(r.name).toBeTruthy()
      expect(typeof r.detail).toBe('string')
    }
  })
})
