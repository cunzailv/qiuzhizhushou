/**
 * 城市名 → 招聘平台城市码映射。
 *
 * 历史 bug（2026-11-17 现场）：用户在「设置 → 工作地点」填了「杭州」，
 * 但后台补仓只按岗位名搜索（如「后端开发」），不带城市。Boss 按账号/IP
 * 定位返回的多是本地（深圳）岗位，采集时又被「杭州」这个地点条件事后硬筛，
 * 于是每轮「语义对口 39 个 → 地点筛掉 39 个 → 入队 0」，队列永远空转。
 *
 * 修法：地点筛选不能只做事后过滤，必须在**搜索阶段**就把城市带进 URL。
 * 这一个文件是纯函数、零依赖，供 background 构造搜索 URL 与做 URL 匹配复用。
 *
 * 城市码来自 Boss 直聘搜索页公开参数（city=101010100 等），多年稳定。
 * 未知城市返回空串：宁可回退到「不限城市」，也不要猜一个错的城市码把搜索带偏。
 */

export interface CityCode {
  /** Boss 城市码 */
  code: string
  /** 51job / 智联 / 猎聘用的城市中文名（部分平台 URL 直接吃中文） */
  name: string
}

/** 主流城市码表（含常见别名） */
export const CITY_CODES: Record<string, CityCode> = {
  北京: { code: '101010100', name: '北京' },
  上海: { code: '101020100', name: '上海' },
  广州: { code: '101280100', name: '广州' },
  深圳: { code: '101280600', name: '深圳' },
  杭州: { code: '101210100', name: '杭州' },
  成都: { code: '101270100', name: '成都' },
  武汉: { code: '101200100', name: '武汉' },
  南京: { code: '101190100', name: '南京' },
  西安: { code: '101110100', name: '西安' },
  重庆: { code: '101040100', name: '重庆' },
  天津: { code: '101030100', name: '天津' },
  苏州: { code: '101190400', name: '苏州' },
  长沙: { code: '101250100', name: '长沙' },
  郑州: { code: '101180100', name: '郑州' },
  东莞: { code: '101281600', name: '东莞' },
  佛山: { code: '101280800', name: '佛山' },
  珠海: { code: '101280700', name: '珠海' },
  厦门: { code: '101230200', name: '厦门' },
  福州: { code: '101230100', name: '福州' },
  青岛: { code: '101120200', name: '青岛' },
  济南: { code: '101120100', name: '济南' },
  合肥: { code: '101220100', name: '合肥' },
  宁波: { code: '101210400', name: '宁波' },
  无锡: { code: '101190200', name: '无锡' },
  昆明: { code: '101290100', name: '昆明' },
  大连: { code: '101070200', name: '大连' },
  沈阳: { code: '101070100', name: '沈阳' },
  哈尔滨: { code: '101050100', name: '哈尔滨' },
  长春: { code: '101060100', name: '长春' },
  石家庄: { code: '101090100', name: '石家庄' },
  南宁: { code: '101300100', name: '南宁' },
  贵阳: { code: '101260100', name: '贵阳' },
  海口: { code: '101310100', name: '海口' },
  太原: { code: '101100100', name: '太原' },
  南昌: { code: '101240100', name: '南昌' },
  兰州: { code: '101160100', name: '兰州' },
  乌鲁木齐: { code: '101130100', name: '乌鲁木齐' },
  香港: { code: '101321500', name: '香港' },
}

/** 已知城市码反查（用于 URL 匹配时确认当前页是否目标城市） */
const CODE_TO_CITY: Record<string, CityCode> = Object.fromEntries(
  Object.values(CITY_CODES).map((c) => [c.code, c]),
)

/**
 * 从用户填写的「工作地点」文本解析出第一个可识别的城市。
 *
 * - 支持逗号 / 空格 / 顿号等分隔，取第一个能匹配上的城市
 * - 「杭州」「杭州市」「浙江杭州」都能识别出杭州
 * - 一个都不认识时返回 null —— 调用方据此回退到「不限城市」
 */
export function parseTargetCity(locations?: string | null): CityCode | null {
  const raw = String(locations || '').trim()
  if (!raw) return null
  // 用分隔符切开，逐段尝试精确 / 包含匹配（长名优先，避免「西安」被「西」误命中）
  const parts = raw.split(/[,，、;；\s|/\\]+/).filter(Boolean)
  const names = Object.keys(CITY_CODES).sort((a, b) => b.length - a.length)
  for (const part of parts) {
    const clean = part.replace(/[市省区]$/, '').trim()
    for (const name of names) {
      if (clean === name || clean.includes(name)) return CITY_CODES[name]
    }
  }
  return null
}

/** URL 里是否已经是目标城市（Boss 用 city=城市码；其它平台用中文名） */
export function urlMatchesCity(url: string, city: CityCode | null): boolean {
  if (!city) return true // 未指定城市 → 任何城市页都算匹配
  if (!url) return false
  try {
    const u = new URL(url)
    const cityParam = u.searchParams.get('city') || ''
    if (cityParam) {
      // Boss 数字码
      if (CODE_TO_CITY[cityParam]) return CODE_TO_CITY[cityParam].code === city.code
      // 其它平台可能直接放中文名
      return decodeURIComponent(cityParam).includes(city.name)
    }
    // 兼容 dq / area / location 等别名
    for (const key of ['dq', 'area', 'location', 'cityName']) {
      const v = u.searchParams.get(key)
      if (v && decodeURIComponent(v).includes(city.name)) return true
    }
    return false
  } catch {
    return url.includes(city.code) || url.includes(city.name)
  }
}
