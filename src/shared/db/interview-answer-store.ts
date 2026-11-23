/**
 * 面试答题助手 · 历史记录存储。
 *
 * 只在扩展页面（popup）读写，无需 content script 共享，故采用最轻量的
 * chrome.storage.local 单 key 存 JSON 数组（与 butler 聊天历史同一模式），
 * 零数据库迁移。AI 调用失败时也有预置参考答案兜底，历史仍可正常保存。
 */

export interface InterviewAnswerRecord {
  id: string
  /** 题号（预置题用，如 'q3'；自由录入为空串） */
  questionNo: string
  /** 题目原文 */
  question: string
  /** 题目类型：text=简答 / choice=选择 / info=基本信息 */
  questionType: 'text' | 'choice' | 'info'
  /** 公司 / 问卷来源标签 */
  source: string
  /** 回答正文（AI 生成或用户手填） */
  answer: string
  /** 答案来源：preset=内置参考答案 / ai=AI 生成 / manual=手填 */
  origin: 'preset' | 'ai' | 'manual'
  /** 时间戳（ms） */
  updatedAt: number
}

const STORAGE_KEY = 'interview_answer_records'
const COMPANIES_KEY = 'interview_companies'
const ACTIVE_COMPANY_KEY = 'interview_active_company'
const MAX_RECORDS = 200

/** 用户自建的公司/面试场次（预置题库里的公司不入库，由题库提供） */
export interface InterviewCompany {
  id: string
  name: string
  /** 若该公司由预置题库生成，记下题库 id */
  presetBankId?: string
  createdAt: number
}

/** 公司 id 直接用去空白后的名字，读历史时可读、且天然与记录 source 对齐 */
export function companyIdFromName(name: string): string {
  return (name || '').trim().replace(/\s+/g, ' ').slice(0, 40)
}

export function buildAnswerId(questionNo: string, source: string, at = Date.now()): string {
  const safeQ = (questionNo || 'free').replace(/[^a-zA-Z0-9_-]/g, '')
  const safeS = source.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '').slice(0, 12)
  return `${safeS || 'case'}-${safeQ}-${at}`
}

/** 纯函数：插入/更新一条记录（按 questionNo+source 覆盖），并按最近时间排序裁剪 */
export function upsertAnswerRecord(
  list: readonly InterviewAnswerRecord[],
  record: InterviewAnswerRecord,
): InterviewAnswerRecord[] {
  const key = (r: InterviewAnswerRecord) => `${r.source}::${r.questionNo}`
  const next = [record, ...list.filter((r) => key(r) !== key(record))]
  return next
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_RECORDS)
}

/** 从一段文本中提取题目关键词，用于生成记录 id 的短标识 */
export function questionFingerprint(question: string): string {
  const clean = question.replace(/\s+/g, '').slice(0, 24)
  let hash = 0
  for (let i = 0; i < clean.length; i++) {
    hash = (hash * 31 + clean.charCodeAt(i)) | 0
  }
  return `q_${Math.abs(hash).toString(36)}`
}

export async function listInterviewAnswers(): Promise<InterviewAnswerRecord[]> {
  try {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return []
    const res = await chrome.storage.local.get(STORAGE_KEY)
    const list = res?.[STORAGE_KEY]
    if (!Array.isArray(list)) return []
    return list
      .filter(
        (r): r is InterviewAnswerRecord =>
          !!r && typeof r.question === 'string' && typeof r.answer === 'string',
      )
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  } catch {
    return []
  }
}

export async function saveInterviewAnswer(
  input: Omit<InterviewAnswerRecord, 'id' | 'updatedAt'> & { id?: string; updatedAt?: number },
): Promise<InterviewAnswerRecord[]> {
  const record: InterviewAnswerRecord = {
    ...input,
    id: input.id || buildAnswerId(input.questionNo, input.source),
    updatedAt: input.updatedAt || Date.now(),
  }
  const next = upsertAnswerRecord(await listInterviewAnswers(), record)
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [STORAGE_KEY]: next })
    }
  } catch {
    // 存储不可用时仍返回内存结果，不阻断答题
  }
  return next
}

export async function deleteInterviewAnswer(id: string): Promise<InterviewAnswerRecord[]> {
  const next = (await listInterviewAnswers()).filter((r) => r.id !== id)
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [STORAGE_KEY]: next })
    }
  } catch {
    // ignore
  }
  return next
}

export async function clearInterviewAnswers(): Promise<void> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.remove(STORAGE_KEY)
    }
  } catch {
    // ignore
  }
}

// ─────────── 公司 / 面试场次管理 ───────────

export async function listInterviewCompanies(): Promise<InterviewCompany[]> {
  try {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return []
    const res = await chrome.storage.local.get(COMPANIES_KEY)
    const list = res?.[COMPANIES_KEY]
    if (!Array.isArray(list)) return []
    return list.filter(
      (c): c is InterviewCompany =>
        !!c && typeof c.id === 'string' && typeof c.name === 'string',
    )
  } catch {
    return []
  }
}

/** 纯函数：新增公司（同名幂等），返回新列表 */
export function upsertCompany(
  list: readonly InterviewCompany[],
  name: string,
  presetBankId?: string,
  at = Date.now(),
): InterviewCompany[] {
  const id = companyIdFromName(name)
  if (!id) return [...list]
  if (list.some((c) => c.id === id)) return [...list]
  return [...list, { id, name: id, presetBankId, createdAt: at }]
}

export async function saveInterviewCompany(
  name: string,
  presetBankId?: string,
): Promise<InterviewCompany[]> {
  const next = upsertCompany(await listInterviewCompanies(), name, presetBankId)
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [COMPANIES_KEY]: next })
    }
  } catch {
    // ignore
  }
  return next
}

export async function deleteInterviewCompany(id: string): Promise<InterviewCompany[]> {
  const next = (await listInterviewCompanies()).filter((c) => c.id !== id)
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [COMPANIES_KEY]: next })
    }
  } catch {
    // ignore
  }
  return next
}

/** 删除某公司名下的全部答题记录（删除公司时一并清理，避免残留孤儿分组） */
export async function deleteAnswersBySource(source: string): Promise<InterviewAnswerRecord[]> {
  const next = (await listInterviewAnswers()).filter((a) => a.source !== source)
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [STORAGE_KEY]: next })
    }
  } catch {
    // ignore
  }
  return next
}

export async function getActiveCompanyId(): Promise<string> {
  try {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return ''
    const res = await chrome.storage.local.get(ACTIVE_COMPANY_KEY)
    return typeof res?.[ACTIVE_COMPANY_KEY] === 'string' ? res[ACTIVE_COMPANY_KEY] : ''
  } catch {
    return ''
  }
}

export async function setActiveCompanyId(id: string): Promise<void> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [ACTIVE_COMPANY_KEY]: id })
    }
  } catch {
    // ignore
  }
}

// ─────────── 按公司分组（纯函数，便于单测） ───────────

export interface AnswerGroup {
  source: string
  answers: InterviewAnswerRecord[]
}

/**
 * 按 source（公司）分组历史回答。
 * 未知来源归入「未分类」，始终排在最后，保证新记录不被埋没。
 */
export function groupAnswersBySource(list: readonly InterviewAnswerRecord[]): AnswerGroup[] {
  const buckets = new Map<string, InterviewAnswerRecord[]>()
  for (const a of list) {
    const key = a.source || '未分类'
    const bucket = buckets.get(key) ?? []
    bucket.push(a)
    buckets.set(key, bucket)
  }
  const groups = Array.from(buckets, ([source, answers]) => ({
    source,
    answers: [...answers].sort((a, b) => b.updatedAt - a.updatedAt),
  }))
  return groups.sort((a, b) => {
    if (a.source === '未分类') return 1
    if (b.source === '未分类') return -1
    return (b.answers[0]?.updatedAt ?? 0) - (a.answers[0]?.updatedAt ?? 0)
  })
}

// ─────────── 列表分页（纯函数，便于单测） ───────────

export interface PageResult<T> {
  items: T[]
  /** 当前页（1 起，越界时已被夹到合法范围；空列表为 1） */
  page: number
  totalPages: number
  total: number
  pageSize: number
}

/** pageSize <= 0 表示「全部显示」，不分页 */
export function paginate<T>(list: readonly T[], page: number, pageSize: number): PageResult<T> {
  const total = list.length
  if (pageSize <= 0) {
    return { items: [...list], page: 1, totalPages: 1, total, pageSize: 0 }
  }
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const safePage = Math.min(Math.max(1, Number.isFinite(page) ? Math.trunc(page) : 1), totalPages)
  const start = (safePage - 1) * pageSize
  return {
    items: list.slice(start, start + pageSize),
    page: safePage,
    totalPages,
    total,
    pageSize,
  }
}
