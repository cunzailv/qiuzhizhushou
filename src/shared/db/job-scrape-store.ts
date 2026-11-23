/**
 * 岗位采集库 ——「只采集不投递」功能的数据存储。
 *
 * 用途：用户想批量抓取平台岗位、看看这些公司到底要什么技能，用于选方向/补技能，
 * 完全不投递、不沟通、不评分、不进投递队列。数据与投递记录（application-store）完全隔离。
 *
 * 存 chrome.storage.local（跨 popup / options / content 三端可读），按 id 去重。
 */
import type { JobCard } from '../types/job'
import { log, logWarn } from '../utils/logger'

const MOD = 'JobScrapeStore'
export const JOB_SCRAPE_KEY = 'job_scrape_library'

/** 采集库中的一条岗位（JobCard + 采集元数据 + 结构化技能） */
export interface ScrapedJob extends JobCard {
  scrapedAt: string
  /** 采集时的搜索关键词 */
  keyword?: string
  /** 采集来源平台 */
  platform?: string
}

/** 技能频次统计项 */
export interface SkillFrequency {
  skill: string
  count: number
  /** 作为必须项出现的次数 */
  requiredCount: number
}

export async function getScrapedJobs(): Promise<ScrapedJob[]> {
  try {
    const res = await chrome.storage.local.get(JOB_SCRAPE_KEY)
    const list = res?.[JOB_SCRAPE_KEY]
    return Array.isArray(list) ? (list as ScrapedJob[]) : []
  } catch (err) {
    logWarn(MOD, 'getScrapedJobs', err)
    return []
  }
}

/** 按 id 去重追加，返回本次新采集条数 */
export async function addScrapedJobs(incoming: ScrapedJob[]): Promise<number> {
  if (!incoming.length) return 0
  try {
    const existing = await getScrapedJobs()
    const seen = new Set(existing.map((j) => jobIdentity(j)))
    let added = 0
    const merged = [...existing]
    for (const job of incoming) {
      const key = jobIdentity(job)
      if (seen.has(key)) continue
      seen.add(key)
      merged.push(job)
      added++
    }
    await chrome.storage.local.set({ [JOB_SCRAPE_KEY]: merged })
    log(MOD, 'addScrapedJobs', `新增 ${added} 条，库内共 ${merged.length} 条`)
    return added
  } catch (err) {
    logWarn(MOD, 'addScrapedJobs', err)
    return 0
  }
}

export async function clearScrapedJobs(): Promise<void> {
  try {
    await chrome.storage.local.remove(JOB_SCRAPE_KEY)
    log(MOD, 'clearScrapedJobs', '采集库已清空')
  } catch (err) {
    logWarn(MOD, 'clearScrapedJobs', err)
  }
}

export async function getScrapeCount(): Promise<number> {
  return (await getScrapedJobs()).length
}

/** 去重口径：优先平台+id，其次公司+标题 */
export function jobIdentity(job: Pick<ScrapedJob, 'id' | 'companyName' | 'title' | 'platform'>): string {
  if (job.id) return `${job.platform || ''}:${job.id}`
  return `${job.platform || ''}:${job.companyName}:${job.title}`
}

/**
 * 统计技能频次（纯函数，便于测试与 UI 展示）。
 * 只统计有 requirements.skills 的岗位；技能名 trim + 去重后计数，
 * 同时记录作为「必须项」出现的次数，方便区分硬技能与加分项。
 */
export function aggregateSkillFrequencies(jobs: ScrapedJob[]): SkillFrequency[] {
  const map = new Map<string, { count: number; requiredCount: number }>()
  for (const job of jobs) {
    const skills = job.requirements?.skills || []
    const perJob = new Map<string, { label: string; required: boolean }>()
    for (const s of skills) {
      const name = (s?.skill || '').trim()
      if (!name) continue
      // 大小写不敏感归一（PHP/php 视为同一技能），展示保留首次出现的写法
      const key = name.toLowerCase()
      const prev = perJob.get(key)
      perJob.set(key, {
        label: prev?.label || name,
        required: (prev?.required ?? false) || s.required === true,
      })
    }
    for (const { label, required } of perJob.values()) {
      const entry = map.get(label) || { count: 0, requiredCount: 0 }
      entry.count++
      if (required) entry.requiredCount++
      map.set(label, entry)
    }
  }
  return Array.from(map.entries())
    .map(([skill, v]) => ({ skill, count: v.count, requiredCount: v.requiredCount }))
    .sort((a, b) => b.count - a.count || b.requiredCount - a.requiredCount || a.skill.localeCompare(b.skill))
}
