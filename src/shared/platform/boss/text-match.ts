// Boss 直聘 · 岗位/公司名文本匹配（从 action-simulator 拆出）
//
// 这里全部是零依赖纯函数：不做任何 DOM 查询、不碰 chrome API、不引入 AI/存储模块，
// 因此可以脱离浏览器单独测试，也被其它平台适配器复用。
// 拆分原因：action-simulator 原本 2500+ 行，文本匹配与「点击/滚动/收集」等 DOM 操作
// 混在一起，改一处匹配规则要在两千行里翻找。

export interface FuzzyMatchResult {
  matched: boolean
  score: number // 0.0 - 1.0
  titleScore: number
  companyScore: number
  reasons: string[]
}

export function cleanTitle(text: string): string {
  return text
    .toLowerCase()
    .replace(/[（(【[].*?[）)】\]]/g, '') // 去除括号内容如（AI 智能体方向），得到核心岗位如 "全栈工程师"
    .replace(/[\s\-_/\\（）()【】[\]·•/]/g, '')
    .trim()
}

export function cleanFullText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[（【]/g, '(')
    .replace(/[）】]/g, ')')
    .replace(/[\s\-_/\\·•/]/g, '')
    .trim()
}

/** 清理并提取公司主体核心词（去除地名、有限公司、科技有限公司等通用行政后缀与括号说明） */
export function cleanCompanyName(name: string): string {
  return cleanFullText(name)
    .replace(/[(（].*?[)）]/g, '')
    .replace(/(深圳|广州|北京|上海|杭州|成都|武汉|南京|苏州|西安|长沙|东莞|重庆)(市)?/g, '')
    .replace(/(有限责任公司|股份有限公司|科技有限责任公司|网络技术服务有限公司|技术服务有限公司|网络科技有限公司|信息科技有限公司|科技有限公司|网络科技|信息科技|技术服务|服务有限公司|发展有限公司|网络技术|软件技术|集团有限公司|有限公司|分公司|集团|科技)/g, '')
    .trim()
}

/** 双向智能公司名匹配：处理全称与简称不对称（如预期“深圳市方圆宝科技有限公司” vs 页面卡片“方圆宝”） */
export function isCompanyMatch(text: string, expectedCompany: string): boolean {
  if (!expectedCompany) return true
  const normExpected = cleanFullText(expectedCompany)
  const coreExpected = cleanCompanyName(expectedCompany)
  const normText = cleanFullText(text)
  const coreText = cleanCompanyName(text)

  if (normText.includes(normExpected)) return true
  if (coreExpected.length >= 2 && normText.includes(coreExpected)) return true
  if (coreText.length >= 2 && normExpected.includes(coreText)) return true
  if (coreExpected.length >= 2 && coreText.includes(coreExpected)) return true
  return false
}

/** 双向智能职位名匹配：处理带括号或前缀后缀不对称 */
export function isTitleMatch(text: string, expectedTitle: string): boolean {
  if (!expectedTitle) return true
  const normExpected = cleanFullText(expectedTitle)
  const coreExpected = cleanTitle(expectedTitle)
  const normText = cleanFullText(text)
  const coreText = cleanTitle(text)

  if (normText.includes(normExpected)) return true
  if (coreExpected && normText.includes(coreExpected)) return true
  if (coreText.length >= 2 && normExpected.includes(coreText)) return true
  if (coreExpected && coreText.includes(coreExpected)) return true

  // 针对带斜杠 / 分隔符的复合职位（如 "全栈产品工程师 / 独立开发者"、"技术经理/架构师"）
  const subParts = expectedTitle
    .split(/[/、|]+/)
    .map((s) => cleanTitle(s))
    .filter((s) => s.length >= 2)
  if (subParts.length > 1 && subParts.some((p) => normText.includes(p) || coreText.includes(p))) {
    return true
  }

  return false
}

// ============================================================================
// 去行政后缀模糊多词匹配系统 (Fuzzy Multi-Word Match Engine)
// ============================================================================

const GEOGRAPHIC_PREFIX_SUFFIX_REGEX = new RegExp(
  '(' +
  '北京|上海|天津|重庆|' +
  '广东|深圳|广州|东莞|佛山|珠海|中山|惠州|江门|汕头|' +
  '浙江|杭州|宁波|温州|嘉兴|湖州|绍兴|金华|衢州|舟山|台州|丽水|' +
  '江苏|南京|无锡|徐州|常州|苏州|南通|连云港|淮安|盐城|扬州|镇江|泰州|宿迁|' +
  '四川|成都|绵阳|德阳|' +
  '湖北|武汉|宜昌|襄阳|' +
  '湖南|长沙|株洲|湘潭|' +
  '陕西|西安|咸阳|' +
  '山东|济南|青岛|烟台|潍坊|' +
  '福建|福州|厦门|泉州|' +
  '河南|郑州|洛阳|' +
  '河北|石家庄|唐山|保定|' +
  '安徽|合肥|芜湖|' +
  '江西|南昌|赣州|' +
  '辽宁|沈阳|大连|' +
  '黑龙江|哈尔滨|' +
  '吉林|长春|' +
  '云南|昆明|贵州|贵阳|广西|南宁|桂林|海南|海口|三亚|山西|太原|内蒙古|呼和浩特|宁夏|银川|新疆|乌鲁木齐|西藏|拉萨|青海|西宁|甘肃|兰州' +
  ')(市|省|自治区|特别行政区|区|县)?',
  'g'
)

const CORPORATE_SUFFIX_REGEX = new RegExp(
  '(' +
  '网络科技服务有限公司|网络技术服务有限公司|科学技术服务有限公司|信息技术服务有限公司|技术服务有限公司|' +
  '网络科技有限公司|信息科技有限公司|软件技术有限公司|科学技术有限公司|数字科技有限公司|数据技术有限公司|智能科技有限公司|' +
  '电子商务有限公司|文化传播有限公司|广告传媒有限公司|企业管理咨询有限公司|投资管理有限公司|' +
  '有限责任公司|股份有限公司|股份合作公司|全民所有制|合伙企业\\(有限合伙\\)|合伙企业|有限合伙|个人独资企业|' +
  '控股集团有限公司|投资集团有限公司|产业集团有限公司|发展集团有限公司|建设集团有限公司|' +
  '控股有限公司|投资有限公司|实业有限公司|发展有限公司|集团有限公司|' +
  '互联网科技|网络技术|网络科技|信息科技|信息技术|软件技术|技术服务|数据技术|智能科技|数字科技|' +
  '控股集团|投资集团|产业集团|发展集团|建设集团|实业集团|' +
  '责任公司|股份有限公司|股份公司|有限公司|分公司|总公司|办事处|事务所|代表处|' +
  '集团|控股|实业|科技|网络|信息|软件' +
  ')',
  'g'
)

/**
 * 强化去行政后缀与主体提取：覆盖全量省市、政企法律结构、行业后缀与多重嵌套括号
 */
export function cleanCompanyNameEnhanced(name: string): string {
  if (!name) return ''
  let cleaned = cleanFullText(name)
    .replace(/[(（[【][^()（）[\]【】]*?(中国|总部|研发中心|大中华区|亚太区|全球|创新中心|事业部|分部)[^()（）[\]【】]*?[)）\]】]/g, '')
    .replace(/[()（）[\]【】]/g, '')
    .replace(GEOGRAPHIC_PREFIX_SUFFIX_REGEX, '')
    .replace(CORPORATE_SUFFIX_REGEX, '')
    .trim()

  if (cleaned.length < 2) {
    cleaned = cleanFullText(name).replace(/[()（）[\]【】]/g, '').trim()
  }
  return cleaned
}

/** 提取职位核心分词关键词（支持斜杠分隔符、中英文混合、技术栈与常见职级特征词） */
export function extractTitleTokens(title: string): string[] {
  if (!title) return []
  const norm = title
    .toLowerCase()
    .replace(/[()（）[\]【】]/g, ' ')

  // 分词时注意保留诸如 node.js, vue.js, .net 等技术栈点号，按斜杠、空格、下划线、加号等切分
  const rawParts = norm.split(/[/、|·\-_+,\s]+/).filter(Boolean)
  const tokens = new Set<string>()

  const commonWords = [
    '前端', '后端', '全栈', '开发', '工程师', '架构师', '专家',
    '总监', '经理', '测试', '运维', '算法', '产品', '数据',
    '安全', '高级', '资深', '初级', '中级', '独立开发者', '独立开发',
    'web', 'react', 'vue', 'node', 'java', 'python', 'go', 'golang',
  ]

  for (const part of rawParts) {
    if (part.length >= 2) {
      tokens.add(part)
    }
    for (const cw of commonWords) {
      if (part.includes(cw)) {
        tokens.add(cw)
      }
    }
  }

  return Array.from(tokens)
}

/**
 * 去行政后缀模糊多词匹配与相似度综合评分
 * 支持以下两种调用约定：
 * 1. fuzzyMultiWordMatch(cardText, expectedTitle, expectedCompany, threshold = 0.55)
 * 2. fuzzyMultiWordMatch(targetTitle, targetCompany, cardText, cardTitle?, cardCompany?, threshold?)
 */
export function fuzzyMultiWordMatch(
  arg1: string,
  arg2: string,
  arg3: string,
  arg4?: string | number,
  arg5?: string,
  arg6?: number
): FuzzyMatchResult {
  let targetTitle = ''
  let targetCompany = ''
  let cardText = ''
  let cardTitle = ''
  let cardCompany = ''
  let threshold = 0.55

  if (typeof arg4 === 'string') {
    // 5-param signature: (targetTitle, targetCompany, cardText, cardTitle?, cardCompany?, threshold?)
    targetTitle = arg1 || ''
    targetCompany = arg2 || ''
    cardText = arg3 || ''
    cardTitle = arg4 || ''
    cardCompany = arg5 || ''
    if (typeof arg6 === 'number') threshold = arg6
  } else {
    if (typeof arg4 === 'number') {
      threshold = arg4
    }
    const norm1 = cleanFullText(arg1 || '')
    const norm2 = cleanFullText(arg2 || '')
    const norm3 = cleanFullText(arg3 || '')

    const arg1HasCardMarkers = /\d+-\d+[kK千元]|25-35|20-40|\d+k/i.test(arg1) || norm1.length > norm2.length + norm3.length
    const arg3HasCardMarkers = /\d+-\d+[kK千元]|25-35|20-40|\d+k/i.test(arg3) || norm3.length > norm1.length + norm2.length

    if (arg1HasCardMarkers || (!arg3HasCardMarkers && (norm1.includes(norm2) || norm1.includes(norm3)))) {
      cardText = arg1
      targetTitle = arg2
      targetCompany = arg3
    } else if (arg3HasCardMarkers || (norm3.includes(norm1) || norm3.includes(norm2))) {
      targetTitle = arg1
      targetCompany = arg2
      cardText = arg3
    } else {
      const core2 = cleanCompanyNameEnhanced(arg2)
      if (core2 !== cleanFullText(arg2) || /公司|科技|网络|技术/.test(arg2)) {
        targetTitle = arg1
        targetCompany = arg2
        cardText = arg3
      } else {
        cardText = arg1
        targetTitle = arg2
        targetCompany = arg3
      }
    }
  }

  const normCardText = cleanFullText(cardText + ' ' + cardTitle + ' ' + cardCompany)
  const reasons: string[] = []

  // 1. 职位名匹配度计算
  let titleScore = 0
  const expectedTokens = extractTitleTokens(targetTitle)
  if (expectedTokens.length === 0) {
    titleScore = 1.0
    reasons.push('Title is empty, default titleScore=1.0')
  } else {
    let matchedTokenCount = 0
    for (const token of expectedTokens) {
      if (normCardText.includes(token)) {
        matchedTokenCount++
      }
    }
    titleScore = matchedTokenCount / expectedTokens.length
    reasons.push(`Title tokens matched ${matchedTokenCount}/${expectedTokens.length}`)
  }

  // 2. 公司名匹配度计算
  let companyScore = 0
  if (!targetCompany) {
    companyScore = 1.0
    reasons.push('Company is empty, default companyScore=1.0')
  } else {
    const rawExpectedCompany = cleanFullText(targetCompany)
    const coreExpectedCompany = cleanCompanyNameEnhanced(targetCompany)

    if (normCardText.includes(rawExpectedCompany)) {
      companyScore = 1.0
      reasons.push(`Exact company match: "${rawExpectedCompany}"`)
    } else if (coreExpectedCompany.length >= 2 && normCardText.includes(coreExpectedCompany)) {
      companyScore = 1.0
      reasons.push(`Cleaned company match: "${coreExpectedCompany}"`)
    } else {
      const cardCompanyCore = cleanCompanyNameEnhanced(cardCompany || cardText)
      if (
        coreExpectedCompany.length >= 2 &&
        cardCompanyCore.length >= 2 &&
        (cardCompanyCore.includes(coreExpectedCompany) || coreExpectedCompany.includes(cardCompanyCore))
      ) {
        companyScore = 0.85
        reasons.push(`Bidirectional core company overlap: "${coreExpectedCompany}" ~ "${cardCompanyCore}"`)
      } else {
        companyScore = 0.0
        reasons.push(`Company mismatch: expected "${coreExpectedCompany}"`)
      }
    }
  }

  // 3. 综合评分加权（0.55 * Stitle + 0.45 * Scompany，若公司明确不匹配则严惩）
  let compositeScore = 0
  if (targetCompany && companyScore === 0) {
    compositeScore = titleScore * 0.3
  } else if (!targetCompany) {
    compositeScore = titleScore
  } else {
    compositeScore = titleScore * 0.55 + companyScore * 0.45
  }

  const matched = compositeScore >= threshold
  return {
    matched,
    score: parseFloat(compositeScore.toFixed(3)),
    titleScore: parseFloat(titleScore.toFixed(3)),
    companyScore: parseFloat(companyScore.toFixed(3)),
    reasons,
  }
}
