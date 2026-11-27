import type { Resume } from '../types/resume'
import type { Project, SkillLevel } from '../types/resume'

// Common skill keywords by category
const SKILL_KEYWORDS = [
  // Programming languages
  'JavaScript', 'TypeScript', 'Python', 'Java', 'Go', 'Rust', 'C++', 'C#', 'PHP', 'Ruby',
  'Swift', 'Kotlin', 'Dart', 'Scala', 'Shell', 'Bash',
  // Frontend
  'React', 'Vue', 'Angular', 'Next.js', 'Nuxt', 'Svelte', 'HTML', 'CSS', 'Sass', 'Less',
  'Webpack', 'Vite', 'Babel', 'ESLint', 'TailwindCSS', 'Bootstrap', 'jQuery',
  // Backend
  'Node.js', 'Express', 'Koa', 'NestJS', 'Spring', 'Spring Boot', 'Django', 'Flask',
  'FastAPI', 'Gin', 'Rails', 'Laravel', '.NET', 'GraphQL', 'RESTful',
  // Database
  'MySQL', 'PostgreSQL', 'MongoDB', 'Redis', 'Elasticsearch', 'Oracle', 'SQLite',
  'Cassandra', 'DynamoDB', 'ClickHouse',
  // DevOps
  'Docker', 'Kubernetes', 'Jenkins', 'GitLab CI', 'GitHub Actions', 'Nginx', 'Linux',
  'AWS', 'Azure', 'GCP', 'Terraform', 'Ansible', 'Prometheus', 'Grafana',
  // AI/ML
  'Machine Learning', 'Deep Learning', 'NLP', 'Computer Vision', 'TensorFlow', 'PyTorch',
  'Keras', 'Scikit-learn', 'Pandas', 'NumPy', 'LLM', 'LangChain',
  // Design
  'Figma', 'Sketch', 'Adobe XD', 'Photoshop', 'Illustrator', 'After Effects',
  // Languages
  'English', '英语', 'CET-6', 'CET-4', 'TEM-8', '日语', '韩语',
  // General
  '项目管理', '团队管理', '敏捷开发', 'Scrum', '产品设计', '数据分析', 'PPT', 'Excel',
  '需求分析', '测试', '自动化测试', '性能优化', '微服务', '系统架构',
] as const

// ─── 日期与年限解析（A1：真实工作年限） ───

interface DatePoint {
  year: number
  month: number
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function parseDatePoint(str: string): DatePoint | null {
  const m = str.match(/(\d{4})[.\-/年](\d{1,2})?/)
  if (!m) return null
  return { year: Number(m[1]), month: m[2] ? Number(m[2]) : 1 }
}

function diffYears(a: DatePoint, b: DatePoint): number {
  const months = (b.year - a.year) * 12 + (b.month - a.month)
  return Math.max(0, Math.round((months / 12) * 10) / 10)
}

/**
 * 从一段文本中解析起止日期。
 * 支持：2020.06-2023.05 / 2020/6至2023/5 / 2020.06 - 至今 / 2019.7～现在 等。
 * 返回格式化的 startDate/endDate（YYYY-MM，至今为空串）与推算年限。
 */
export function parseDateRange(text: string): { startDate: string; endDate: string; years: number } | null {
  const pair = text.match(
    /(\d{4})[.\-/年](\d{1,2})?[.\-/月]?\s*(?:-|至|—|–|~|到|－)\s*(\d{4})[.\-/年](\d{1,2})?[.\-/月]?/
  )
  if (pair) {
    const start = parseDatePoint(`${pair[1]}-${pair[2] ?? 1}`)
    const end = parseDatePoint(`${pair[3]}-${pair[4] ?? 1}`)
    if (start && end) {
      return {
        startDate: `${start.year}-${pad2(start.month)}`,
        endDate: `${end.year}-${pad2(end.month)}`,
        years: diffYears(start, end),
      }
    }
  }
  // 开放区间：2020.06 - 至今
  const open = text.match(/(\d{4})[.\-/年](\d{1,2})?[.\-/月]?\s*(?:-|至|—|–|~|到)\s*(?:至今|现在|今|present)/i)
  if (open) {
    const start = parseDatePoint(`${open[1]}-${open[2] ?? 1}`)
    const now = new Date()
    if (start) {
      return {
        startDate: `${start.year}-${pad2(start.month)}`,
        endDate: '',
        years: diffYears(start, { year: now.getFullYear(), month: now.getMonth() + 1 }),
      }
    }
  }
  return null
}

/** 根据工作经历起止日期累计年限（实习按 0.5 计；无日期段不贡献） */
export function computeYearsOfExperience(
  items: Array<{ startDate: string; endDate: string; position: string }>
): number {
  let total = 0
  for (const item of items) {
    if (!item.startDate) continue
    const start = parseDatePoint(item.startDate)
    if (!start) continue
    const end = item.endDate ? parseDatePoint(item.endDate) : { year: new Date().getFullYear(), month: new Date().getMonth() + 1 }
    if (!end) continue
    let years = diffYears(start, end)
    if (/实习|intern/i.test(item.position)) years *= 0.5
    total += years
  }
  return Math.min(40, Math.round(total * 10) / 10)
}

// ─── 技能分级（A1） ───

const SKILL_LEVEL_PATTERNS: Array<{ level: SkillLevel; pattern: RegExp }> = [
  { level: 'expert', pattern: /精通\s*([\w+#.·-]+(?:\s[\w+#.·-]+)*|[\u4e00-\u9fa5]{2,12})/g },
  { level: 'proficient', pattern: /(?:熟练掌握|熟练运用|熟练|掌握)\s*([\w+#.·-]+(?:\s[\w+#.·-]+)*|[\u4e00-\u9fa5]{2,12})/g },
  { level: 'familiar', pattern: /熟悉\s*([\w+#.·-]+(?:\s[\w+#.·-]+)*|[\u4e00-\u9fa5]{2,12})/g },
  { level: 'basic', pattern: /(?:了解|入门)\s*([\w+#.·-]+(?:\s[\w+#.·-]+)*|[\u4e00-\u9fa5]{2,12})/g },
]

/** 从简历文本中提取"技能 + 熟练度"（精通/熟练/熟悉/了解） */
export function extractSkillLevels(text: string): Array<{ skill: string; level: SkillLevel }> {
  const entries: Array<{ skill: string; level: SkillLevel }> = []
  const seen = new Set<string>()
  for (const { level, pattern } of SKILL_LEVEL_PATTERNS) {
    pattern.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text)) !== null) {
      const skill = match[1].trim().replace(/[，。；、,;。\s]+$/, '')
      if (skill.length >= 2 && !seen.has(`${level}:${skill}`)) {
        seen.add(`${level}:${skill}`)
        entries.push({ skill, level })
      }
    }
  }
  return entries
}

function extractName(text: string): string {
  const namePattern = /(?:姓名|名字)[\s:：]*[（(]?[^\s\n]{2,4}[）)]?/i
  const match = text.match(namePattern)
  if (match) {
    return match[0].replace(/(?:姓名|名字)[\s:：]*/, '').replace(/[（()]/g, '').trim()
  }
  // Try first line
  const lines = text.split('\n').filter((l) => l.trim())
  if (lines.length > 0 && lines[0].trim().length <= 4) {
    return lines[0].trim()
  }
  return ''
}

function extractEmail(text: string): string {
  const emailPattern = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/
  const match = text.match(emailPattern)
  return match ? match[0] : ''
}

function extractPhone(text: string): string {
  const phonePattern = /1[3-9]\d{1}[-\s]?\d{4}[-\s]?\d{4}/
  const match = text.match(phonePattern)
  if (match) return match[0].replace(/[-\s]/g, '')
  // International format
  const intlPattern = /(?:\+86[-\s]?)?1[3-9]\d{9}/
  const intlMatch = text.match(intlPattern)
  return intlMatch ? intlMatch[0].replace(/[-\s+86]/g, '').replace(/^1/, '1') : ''
}

function extractCity(text: string): string {
  const cities = [
    '北京', '上海', '深圳', '广州', '杭州', '成都', '南京', '武汉', '西安',
    '苏州', '重庆', '天津', '长沙', '郑州', '东莞', '青岛', '厦门', '合肥',
    '佛山', '大连', '福州', '无锡', '宁波', '济南', '沈阳', '昆明', '南昌',
  ]
  for (const city of cities) {
    if (text.includes(city)) return city
  }
  return ''
}

/**
 * 技能词边界匹配：避免子串误伤。
 * 旧版用 `text.includes(keyword)`，导致：
 *   - Django → 误抽 Go（"Djan-go"）
 *   - Nginx  → 误抽 Gin（"N-gin-x"）
 *   - JavaScript → 误抽 Java（"Java-script"）
 *   - PostgreSQL → 误抽 SQL（"Postgre-sql"）
 * 这些错位技能会一路污染匹配评分、搜索词和画像。
 *
 * 规则：英文/数字技能要求两侧不是字母数字；中文技能（项目管理等）沿用的字面包含。
 */
function containsWholeWord(text: string, keyword: string): boolean {
  const lower = text.toLowerCase()
  const kw = keyword.toLowerCase()
  if (/[\u4e00-\u9fa5]/.test(kw)) return lower.includes(kw)
  // .NET / C++ / C# / Node.js 等特殊符号：转义后按边界匹配
  const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const boundary = /^[a-z0-9]/.test(kw) ? '(?![a-z0-9#+])' : ''
  const leading = /[a-z0-9]$/.test(kw) ? '(?<![a-z0-9+#])' : ''
  const re = new RegExp(`${leading}${escaped}${boundary}`, 'i')
  return re.test(text)
}

function extractSkills(text: string): string[] {
  const skills = new Set<string>()

  for (const keyword of SKILL_KEYWORDS) {
    if (containsWholeWord(text, keyword)) {
      skills.add(keyword)
    }
  }

  return Array.from(skills)
}

function extractEducation(text: string): Resume['structuredData']['education'] {
  const education: Resume['structuredData']['education'] = []
  const schoolPatterns = [
    /(?:学校|院校|毕业院校)[\s：:]*([^\n]{2,30})/g,
    /([^\n]{2,20}(?:大学|学院|University|College))/g,
  ]

  const foundSchools = new Set<string>()
  for (const pattern of schoolPatterns) {
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text)) !== null) {
      // 去掉日期 / 编号前缀，避免 school = "2016-2020 XX大学"
      const school = match[1]
        .trim()
        .replace(/^[\s\d]{0,4}[.\-/年]\s*\d{0,2}\s*[.\-/月]?\s*(?:-|至|—|~|到)\s*(?:\d{2,4}[.\-/年]?\d{0,2}\s*[.\-/月]?\s*)?/, '')
        .replace(/^[\d\s.\-/年至—~到]+/, '')
        .trim()
      if (school && school.length >= 2 && !foundSchools.has(school)) {
        foundSchools.add(school)
        education.push({ school, degree: '', major: '', startDate: '', endDate: '' })
      }
    }
  }

  // 每段教育从「自己那一行」取学历 / 专业 / 日期，避免全局第一个学历套到所有段
  const degreePattern = /(本科|硕士|博士|大专|学士|Bachelor|Master|PhD|MBA)/i
  const majorPattern = /(?:专业|major)[\s：:]*([^\n,，]{2,20})/i
  for (const entry of education) {
    // 在原文中定位该学校所在行
    const line = text.split('\n').find((l) => l.includes(entry.school)) || ''
    const source = line || text
    const dm = source.match(degreePattern)
    if (dm) {
      const d = dm[1]
      if (/本科|Bachelor|学士/i.test(d)) entry.degree = '本科'
      else if (/硕士|Master|MBA/i.test(d)) entry.degree = '硕士'
      else if (/博士|PhD/i.test(d)) entry.degree = '博士'
      else if (/大专/i.test(d)) entry.degree = '大专'
      else entry.degree = d
    }
    const mm = source.match(majorPattern)
    if (mm?.[1]) {
      entry.major = mm[1].trim()
    } else if (source !== text) {
      // 无「专业：」标签的常见格式：「XX大学 计算机科学与技术 本科」——
      // 取学校名之后、学历词之前的中文词作为专业
      const afterSchool = source.split(entry.school)[1] || ''
      const candidate = afterSchool
        .replace(degreePattern, ' ')
        .match(/[\u4e00-\u9fa5]{2,12}/)?.[0]
      if (candidate && !/(大学|学院|本科|硕士|博士|大专)/.test(candidate)) {
        entry.major = candidate
      }
    }
    const range = parseDateRange(line) || parseDateRange(text.slice(text.indexOf(entry.school) - 30, text.indexOf(entry.school) + entry.school.length + 10))
    if (range) {
      entry.startDate = range.startDate
      entry.endDate = range.endDate
    }
  }

  return education
}

/**
 * 从一段工作经历文本中提取**职位名**，不是职责描述。
 *
 * 用户反馈「核心模块开发」被当成搜索词 —— 旧版用
 * `/[^\n]{2,20}(工程师|开发|...)/` 在整段文字里找，
 * 遇到「某某科技\n负责核心模块开发，参与了订单系统的设计与开发」这种
 * 没写独立职位行的简历，就把整句职责当成 position，
 * 再经 extractTargetCareers → 搜索词，搜出一堆不对口的岗位。
 *
 * 新规则（宁缺毋滥）：
 *  1. 只认「独立成行、整行就是职位名」的行；
 *  2. 排除含职责动词（负责 / 参与 / 主导 / 完成…）的行；
 *  3. 排除以业务词（核心 / 模块 / 订单 / 系统…）开头的伪职位；
 *  4. 找不到就返回空，让搜索词提取回退到技能 / 简历名等可信来源。
 */
const POSITION_ROLE_SUFFIX = '(?:工程师|经理|设计师|架构师|主管|总监|开发|研发|Engineer|Manager|Designer|Developer|Architect)'
const POSITION_PREFIX = '(?:高级|资深|实习|初级|Senior|Junior|Lead|Staff|Principal)'
/** 整行就是一个职位名（允许级前缀 + 技术栈词 + 职位后缀） */
const STANDALONE_POSITION_RE = new RegExp(
  `^\\s*${POSITION_PREFIX}?\\s*[\\u4e00-\\u9fa5A-Za-z0-9+#./]{1,16}\\s*${POSITION_ROLE_SUFFIX}\\s*$`,
  'i',
)
/** 职责动词 / 业务修饰词：命中即说明这不是职位名而是职责描述 */
const DUTY_PHRASE_RE = /(负责|参与|主导|承担|完成|协助|推动|优化|设计|开发过|熟悉|精通|核心|模块|订单|库存|报表|系统|平台|网站)/i

function extractPositionFromWorkItem(item: string): string {
  const lines = item.split('\n').map((l) => l.trim()).filter(Boolean)
  for (const line of lines) {
    // 独立职位行：整行匹配职位名，且不含职责动词 / 业务修饰词
    if (STANDALONE_POSITION_RE.test(line) && !DUTY_PHRASE_RE.test(line)) {
      return line
    }
  }
  // 公司名与职位写在同一行的情况（「2020.06 - 2023.05 深圳某科技公司 后端工程师」）：
  // 用「公司后缀」之后的内容作为候选，非贪婪匹配避免把职位名一起吃掉。
  const firstLine = lines[0] || ''
  // 找公司名后缀的结束位置：可能有「科技」+「公司」连写，取靠后的那个
  const suffixes = Array.from(firstLine.matchAll(/(?:有限公司|公司|科技|集团|有限|Tech|Inc|Corp|Ltd)/gi))
  if (suffixes.length > 0) {
    const last = suffixes[suffixes.length - 1]
    const after = last.index + last[0].length
    const inline = firstLine.slice(after).trim()
    if (inline && STANDALONE_POSITION_RE.test(inline) && !DUTY_PHRASE_RE.test(inline)) {
      return inline
    }
  }
  return ''
}

function extractWorkExperience(text: string): Resume['structuredData']['workExperience'] {
  const experience: Resume['structuredData']['workExperience'] = []

  // Try to find work experience section
  const sectionPatterns = [
    /(?:工作经历|工作经验|实习经历|WORK EXPERIENCE|PROFESSIONAL EXPERIENCE)[\s\S]*?(?=(?:教育经历|项目经历|技能|EDUCATION|PROJECTS|SKILLS|$))/i,
  ]

  for (const pattern of sectionPatterns) {
    const match = text.match(pattern)
    if (match) {
      const section = match[0]
      // 剥离标题行，再按空行/项目符号/编号（"数字+点+空格"，避免误切日期）切分条目
      const body = section
        .replace(/^(?:工作经历|工作经验|实习经历|WORK EXPERIENCE|PROFESSIONAL EXPERIENCE)\s*[:：]?\s*\n?/i, '')
        .trim()
      const items = body.split(/(?:\n\s*\n)|(?:\n\s*(?:●|·|•|-|\d+\.\s))/)

      for (const item of items) {
        if (item.trim().length < 10) continue
        const companyPattern = /([^\n]{2,40}(?:公司|科技|集团|有限|Tech|Inc|Corp|Ltd))/
        const companyMatch = item.match(companyPattern)
        const positionMatch = extractPositionFromWorkItem(item)

        if (companyMatch || positionMatch) {
          // A1: 解析起止日期
          const range = parseDateRange(item)
          experience.push({
            company: companyMatch?.[1]?.trim() || '',
            position: positionMatch.trim(),
            startDate: range?.startDate || '',
            endDate: range?.endDate || '',
            description: item.trim().substring(0, 500),
          })
        }
      }
    }
  }

  return experience
}

/** A1: 项目经历提取（名称/角色/日期/技术栈） */
export function extractProjects(text: string): Project[] {
  const projects: Project[] = []
  const sectionPatterns = [
    /(?:项目经历|项目经验|项目成果|PROJECTS|PROJECT EXPERIENCE)[\s\S]*?(?=(?:工作经历|工作经验|教育经历|技能|荣誉|WORK EXPERIENCE|EDUCATION|SKILLS|$))/i,
  ]

  for (const pattern of sectionPatterns) {
    const match = text.match(pattern)
    if (!match) continue
    const section = match[0]
    // 剥离标题行，再按空行/项目符号/编号切分条目
    const body = section
      .replace(/^(?:项目经历|项目经验|项目成果|PROJECTS|PROJECT EXPERIENCE)\s*[:：]?\s*\n?/i, '')
      .trim()
    const items = body.split(/(?:\n\s*\n)|(?:\n\s*(?:●|·|•|-|\d+\.\s))/)

    for (const item of items) {
      if (item.trim().length < 10) continue
      const namePattern = /(?:项目名|项目名称)[\s：:]*([^\n]{2,40})/
      const rolePattern = /(?:角色|职责|担任|负责)[\s：:]*([^\n，,]{2,20})/
      const nameMatch = item.match(namePattern)
      const roleMatch = item.match(rolePattern)
      const range = parseDateRange(item)
      const firstLine = item.trim().split('\n')[0]?.trim() || ''
      projects.push({
        name: nameMatch?.[1]?.trim() || firstLine.substring(0, 30),
        role: roleMatch?.[1]?.trim() || '',
        startDate: range?.startDate || '',
        endDate: range?.endDate || '',
        description: item.trim().substring(0, 500),
        technologies: extractSkills(item),
      })
    }
  }

  return projects
}

export function extractStructuredData(text: string): Resume['structuredData'] {
  const workExperience = extractWorkExperience(text)
  return {
    name: extractName(text),
    phone: extractPhone(text),
    email: extractEmail(text),
    city: extractCity(text),
    // A1: 由工作经历起止日期推算真实年限（不再是恒 0）
    yearsOfExperience: computeYearsOfExperience(workExperience),
    education: extractEducation(text),
    workExperience,
    // A1: 项目经历提取（不再是恒空）
    projects: extractProjects(text),
    skills: extractSkills(text),
    summary: text.substring(0, 500),
  }
}
