import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { compareVersions, parseVersion, getLocalVersion } from '../src/shared/update/version-check'

describe('version-check 纯函数', () => {
  describe('parseVersion', () => {
    it('解析标准三段版本号', () => {
      expect(parseVersion('1.2.0')).toEqual([1, 2, 0])
      expect(parseVersion('v2.10.3')).toEqual([2, 10, 3])
    })

    it('容忍尾部后缀与空白', () => {
      expect(parseVersion(' 1.3.0-beta ')).toEqual([1, 3, 0])
    })

    it('非法输入返回 null', () => {
      expect(parseVersion('unknown')).toBeNull()
      expect(parseVersion('')).toBeNull()
      expect(parseVersion(null)).toBeNull()
      expect(parseVersion(undefined)).toBeNull()
    })
  })

  describe('compareVersions', () => {
    it('按 major/minor/patch 逐段比较', () => {
      expect(compareVersions('1.3.0', '1.2.9')).toBe(1)
      expect(compareVersions('2.0.0', '1.99.99')).toBe(1)
      expect(compareVersions('1.2.10', '1.2.9')).toBe(1)
      expect(compareVersions('1.2.0', '1.2.1')).toBe(-1)
      expect(compareVersions('1.2.0', '1.2.0')).toBe(0)
    })

    it('非法版本视为更旧，避免误报新版本', () => {
      expect(compareVersions('unknown', '1.2.0')).toBe(-1)
      expect(compareVersions('1.2.0', 'unknown')).toBe(1)
      expect(compareVersions('unknown', 'unknown')).toBe(0)
    })

    it('带 v 前缀等价', () => {
      expect(compareVersions('v1.2.0', '1.2.0')).toBe(0)
    })
  })

  describe('getLocalVersion', () => {
    const originalChrome = globalThis.chrome

    afterEach(() => {
      globalThis.chrome = originalChrome
    })

    it('非扩展环境回退 unknown', () => {
      // @ts-expect-error 测试环境删除 chrome 全局
      delete globalThis.chrome
      expect(getLocalVersion()).toBe('unknown')
    })

    it('扩展环境读取 manifest.version', () => {
      globalThis.chrome = {
        runtime: { getManifest: () => ({ version: '1.2.0' }) },
      } as unknown as typeof chrome
      expect(getLocalVersion()).toBe('1.2.0')
    })
  })
})
