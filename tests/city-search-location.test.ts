/**
 * 城市带入搜索 URL 的回归测试（2026-11-17 现场空转问题）。
 *
 * 现场：用户「工作地点」填「杭州」，但后台搜索只带岗位名不带城市，
 * Boss 按 IP 返回深圳岗位，随后被「杭州」地点筛选全砍 → 每轮入队 0、队列空转。
 * 这些用例锁定「城市解析 → URL 构造 → URL 匹配守卫」整条链路。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { parseTargetCity, urlMatchesCity } from '../src/shared/agent/city-codes'
import { getPlatformSearchUrl, isOnTargetSearchUrl } from '../src/background/tab-manager'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf-8')

describe('城市解析 parseTargetCity', () => {
  it('标准城市名与带「市」后缀都能解析', () => {
    expect(parseTargetCity('杭州')?.code).toBe('101210100')
    expect(parseTargetCity('杭州市')?.code).toBe('101210100')
    expect(parseTargetCity('深圳')?.code).toBe('101280600')
    expect(parseTargetCity('北京')?.code).toBe('101010100')
  })

  it('带省份前缀也能命中', () => {
    expect(parseTargetCity('浙江杭州')?.code).toBe('101210100')
    expect(parseTargetCity('广东省深圳市')?.code).toBe('101280600')
  })

  it('多城市取第一个可识别的', () => {
    expect(parseTargetCity('上海, 杭州')?.code).toBe('101020100')
  })

  it('空值 / 不认识的文本返回 null（回退不限城市，不猜错码）', () => {
    expect(parseTargetCity('')).toBeNull()
    expect(parseTargetCity(null)).toBeNull()
    expect(parseTargetCity('某个不存在的地方')).toBeNull()
  })
})

describe('搜索 URL 带城市（治本）', () => {
  const hz = parseTargetCity('杭州')!

  it('Boss 搜索 URL 带 city=101210100', () => {
    expect(getPlatformSearchUrl('boss', '后端开发', 1, hz)).toContain('city=101210100')
  })

  it('不传城市时 URL 保持原样（向后兼容）', () => {
    expect(getPlatformSearchUrl('boss', '后端开发', 1)).not.toContain('city=')
  })

  it('城市不匹配时 isOnTargetSearchUrl 返回 false（触发重新导航到目标城市）', () => {
    const sz = 'https://www.zhipin.com/web/geek/job?query=%E5%90%8E%E7%AB%AF&city=101280600'
    expect(isOnTargetSearchUrl(sz, '后端', 1, hz)).toBe(false)
  })

  it('城市匹配时返回 true，避免每轮重复导航', () => {
    const hzUrl = 'https://www.zhipin.com/web/geek/job?query=%E5%90%8E%E7%AB%AF&city=101210100'
    expect(isOnTargetSearchUrl(hzUrl, '后端', 1, hz)).toBe(true)
  })

  it('未指定城市时任意城市页都算匹配', () => {
    expect(urlMatchesCity('https://www.zhipin.com/web/geek/job?city=101280600', null)).toBe(true)
  })

  it('页码游标按城市隔离，换城市不继承旧城市页码', () => {
    const bg = read('src/background/campaign-service.ts')
    expect(bg).toContain('`${platform}:${primaryCareerKeyword}:${collectCity?.code')
  })
})

describe('半自动聊天页现场复原静态契约', () => {
  it('投递后调用 cleanupUi 关弹窗解锁滚动（原半自动缺失，导致卡在沟通页）', () => {
    const src = read('src/content/index.ts')
    expect(src).toContain('import { executeCampaignTask, cleanupUi }')
    expect(src).toContain('await cleanupUi(adapter).catch(() => {})')
  })

  it('循环守卫检测聊天页并退回列表页', () => {
    const src = read('src/content/index.ts')
    expect(src).toContain('async function returnToJobListAfterChat')
    expect(src).toContain('window.history.back()')
    expect(src).toContain('await returnToJobListAfterChat()')
  })
})

describe('诊断可见性静态契约', () => {
  it('日志把「工作地点筛掉 N」单列，地点空转不再藏在「其他条件」', () => {
    const bg = read('src/background/campaign-service.ts')
    expect(bg).toContain('工作地点筛掉 ${byLocation} 个')
    expect(bg).toContain('filteredByLocation')
  })
})
