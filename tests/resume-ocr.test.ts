import { describe, it, expect } from 'vitest'
import { makeOcrFingerprint, OCR_CACHE_PREFIX } from '../src/shared/parser/ocr-fingerprint'

describe('扫描件 OCR 优化 · 缓存指纹', () => {
  it('同一文件生成相同指纹（重复上传命中缓存）', () => {
    const a = makeOcrFingerprint('resume.pdf', 12345, 1700000000000, 4)
    const b = makeOcrFingerprint('resume.pdf', 12345, 1700000000000, 4)
    expect(a).toBe(b)
  })

  it('文件名 / 大小 / 修改时间 / 页数任一变化都换指纹', () => {
    const base = makeOcrFingerprint('resume.pdf', 12345, 1700000000000, 4)
    expect(makeOcrFingerprint('other.pdf', 12345, 1700000000000, 4)).not.toBe(base)
    expect(makeOcrFingerprint('resume.pdf', 99999, 1700000000000, 4)).not.toBe(base)
    expect(makeOcrFingerprint('resume.pdf', 12345, 1700000000001, 4)).not.toBe(base)
    expect(makeOcrFingerprint('resume.pdf', 12345, 1700000000000, 2)).not.toBe(base)
  })

  it('指纹带命名空间前缀，避免和 AI 响应缓存冲突', () => {
    expect(makeOcrFingerprint('a', 1, 1, 4)).toMatch(new RegExp(`^${OCR_CACHE_PREFIX}`))
  })

  it('不同输入不会碰撞（抽样 100 组）', () => {
    const keys = new Set<string>()
    for (let i = 0; i < 100; i++) {
      keys.add(makeOcrFingerprint(`file-${i}.pdf`, 1000 + i, 1700000000000 + i, 4))
    }
    expect(keys.size).toBe(100)
  })
})
