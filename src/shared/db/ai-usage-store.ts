import { db } from './index'
import type { AiUsageRecord, AiUsageSummary } from '../types/ai-usage'
import { dayString, summarizeUsage } from '../ai/usage'

/** 记录一次真实 AI 调用；存储失败不能影响主链路 */
export async function recordAiUsage(
  input: Omit<AiUsageRecord, 'id' | 'at' | 'date'>,
): Promise<void> {
  try {
    const now = Date.now()
    await db.aiUsage.add({ ...input, at: now, date: dayString(now) })
  } catch {
    // ignore：用量记录是观测能力，不允许拖垮投递
  }
}

export async function getAiUsageRecords(limit = 50): Promise<AiUsageRecord[]> {
  try {
    return await db.aiUsage.orderBy('at').reverse().limit(limit).toArray()
  } catch {
    return []
  }
}

export async function getAiUsageSummary(days = 7): Promise<AiUsageSummary> {
  try {
    return summarizeUsage(await db.aiUsage.toArray(), days)
  } catch {
    return summarizeUsage([], days)
  }
}

export async function clearAiUsage(): Promise<void> {
  try {
    await db.aiUsage.clear()
  } catch {
    // ignore
  }
}
