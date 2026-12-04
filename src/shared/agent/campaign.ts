// Campaign 生命周期控制与战报聚合

import type { Campaign, CampaignLog } from './queue-store'
import { isGoalAchieved, isMustAchieve } from './capacity-goal'
import {
  getCampaign,
  saveCampaign,
  createNewCampaign,
  appendCampaignLog,
  mutateCampaign,
} from './queue-store'
import type { PlatformId, TimeWindow, IntervalConfig } from './quota'
import {
  isWithinWindow,
  getSavedTimeWindows,
  getSavedIntervalConfig,
  getSavedPlatformQuotas,
  MIN_PLATFORM_QUOTA,
  MAX_PLATFORM_QUOTA,
  DEFAULT_INTERVAL_CONFIG,
} from './quota'

export interface CampaignStats {
  id: string
  status: Campaign['status']
  pausedReason?: Campaign['pausedReason']
  totalTasks: number
  pending: number
  running: number
  done: number
  skipped: number
  failed: number
  paused: number
  platformBreakdown: Record<
    PlatformId,
    {
      quota: number
      applied: number
      skipped: number
      failed: number
      exhausted: boolean
      enabled: boolean
    }
  >
  aiBudgetUsed: number
  isWithinWindow: boolean
  /** 当前 campaign 实际生效的投递时段；UI 目标产能可达性必须与后台用同一份 */
  windows: TimeWindow[]
  intervalConfig: IntervalConfig
  restUntil?: number
  /** 「N 小时投满 M 份」目标产能（含 startedAt），面板据此算进度与可达性 */
  capacityGoal?: Campaign['capacityGoal']
  logs: CampaignLog[]
}

/** 聚合当前 Campaign 的战报与统计信息 */
export function aggregateCampaignStats(campaign: Campaign): CampaignStats {
  let pending = 0
  let running = 0
  let done = 0
  let skipped = 0
  let failed = 0
  let paused = 0

  for (const t of campaign.tasks) {
    switch (t.status) {
      case 'pending':
        pending++
        break
      case 'running':
        running++
        break
      case 'done':
        done++
        break
      case 'skipped':
        skipped++
        break
      case 'failed':
        failed++
        break
      case 'paused':
        paused++
        break
    }
  }

  return {
    id: campaign.id,
    status: campaign.status,
    pausedReason: campaign.pausedReason,
    totalTasks: campaign.tasks.length,
    pending,
    running,
    done,
    skipped,
    failed,
    paused,
    platformBreakdown: campaign.quotas,
    aiBudgetUsed: campaign.aiBudgetUsed,
    isWithinWindow: isWithinWindow(campaign.windows),
    windows: campaign.windows || [],
    intervalConfig: campaign.intervalConfig || DEFAULT_INTERVAL_CONFIG,
    restUntil: campaign.restUntil,
    capacityGoal: campaign.capacityGoal,
    logs: campaign.logs || [],
  }
}

/** 启动全新的投递活动或复用已有的未完成活动 */
export async function startCampaign(
  customQuotas?: Partial<Record<PlatformId, number>>,
  enabledPlatforms?: PlatformId[],
  windows?: TimeWindow[],
): Promise<Campaign> {
  const actualWindows = windows && windows.length > 0 ? windows : await getSavedTimeWindows()
  const savedInterval = await getSavedIntervalConfig()
  const effectiveQuotas: Partial<Record<PlatformId, number>> = {
    ...(await getSavedPlatformQuotas()),
    ...(customQuotas ?? {}),
  }
  const existing = await mutateCampaign(async (cmp) => {
    if (!cmp || (cmp.status !== 'running' && cmp.status !== 'paused')) return null
    cmp.status = 'running'
    cmp.pausedReason = undefined
    cmp.windows = actualWindows
    cmp.intervalConfig = savedInterval
    // 复用活动时同步最新配额，否则「改了数量再点开跑」仍会沿用旧计划
    for (const pid of Object.keys(cmp.quotas) as PlatformId[]) {
      const nextQuota = effectiveQuotas?.[pid]
      if (nextQuota === undefined || !Number.isFinite(nextQuota)) continue
      cmp.quotas[pid].quota = Math.min(
        MAX_PLATFORM_QUOTA,
        Math.max(MIN_PLATFORM_QUOTA, Math.round(nextQuota)),
      )
      if (cmp.quotas[pid].exhausted && cmp.quotas[pid].applied < cmp.quotas[pid].quota) {
        cmp.quotas[pid].exhausted = false
      }
    }
    if (enabledPlatforms && enabledPlatforms.length > 0) {
      for (const pid of Object.keys(cmp.quotas) as PlatformId[]) {
        cmp.quotas[pid].enabled = enabledPlatforms.includes(pid)
      }
    }
    await saveCampaign(cmp)
    return cmp
  })
  if (existing) {
    await appendCampaignLog('🚀 AIbot 流水线启动，开始全自动巡检与调度投递...', 'info')
    return existing
  }
  const cmp = await createNewCampaign(customQuotas, enabledPlatforms, actualWindows)
  await appendCampaignLog('🚀 AIbot 流水线创建并开跑...', 'info')
  return cmp
}

/** 暂停 Campaign（可附带挂起原因：验证码/风控/人工等） */
export async function pauseCampaign(reason: Campaign['pausedReason'] = 'user'): Promise<Campaign | null> {
  const campaign = await mutateCampaign(async (cmp) => {
    if (!cmp) return null
    cmp.status = 'paused'
    cmp.pausedReason = reason
    await saveCampaign(cmp)
    return cmp
  })
  if (campaign) await appendCampaignLog(`⏸️ AIbot 已暂停 (原因: ${reason})`, 'warn')
  return campaign
}

/** 恢复 Campaign（人工解除验证码后从断点继续） */
export async function resumeCampaign(): Promise<Campaign | null> {
  const campaign = await mutateCampaign(async (cmp) => {
    if (!cmp) return null
    cmp.status = 'running'
    cmp.pausedReason = undefined
    // 将处于 paused 态的任务恢复为 pending
    for (const t of cmp.tasks) {
      if (t.status === 'paused') {
        t.status = 'pending'
      }
    }
    await saveCampaign(cmp)
    return cmp
  })
  if (campaign) await appendCampaignLog('▶️ AIbot 已恢复执行，继续派发投递任务', 'success')
  return campaign
}

/** 终止 Campaign */
export async function abortCampaign(reason?: string): Promise<Campaign | null> {
  const campaign = await mutateCampaign(async (cmp) => {
    if (!cmp) return null
    cmp.status = 'aborted'
    if (reason) cmp.pausedReason = 'blocked'
    await saveCampaign(cmp)
    return cmp
  })
  if (campaign) await appendCampaignLog(`⏹️ AIbot 流水线已终止${reason ? ` (${reason})` : ''}`, 'error')
  return campaign
}

/** 检查 Campaign 是否所有已启用的平台配额都已经达成或任务已空 */
export function isCampaignFinished(campaign: Campaign): boolean {
  if (campaign.status === 'done' || campaign.status === 'aborted') return true

  const platforms = (Object.keys(campaign.quotas) as PlatformId[]).filter(
    (p) => campaign.quotas[p].enabled !== false,
  )

  /**
   * 必达模式：只要平台已确认投递数还没到目标，就**永远不算完成**。
   * 否则「所有启用平台配额打满 / 被标日限」会提前把流水线判成 done，
   * 用户设的目标就再也没人推进了 —— 这正是「设定了目标必须成功」要堵死的出口。
   * 达成本身的停机由调度层显式处理（带通知与留痕），不靠这个通用判定。
   */
  if (isMustAchieve(campaign.capacityGoal)) {
    const applied = platforms.reduce((sum, p) => sum + (campaign.quotas[p].applied || 0), 0)
    if (!isGoalAchieved(campaign.capacityGoal!, applied)) return false
  }

  if (platforms.length === 0) return true

  // 只有「所有启用平台的配额达成 / 被平台限流耗尽」才算真正完成。
  //
  // 注意：队列里暂时没有 pending 任务 **不等于** 完成。
  // 岗位会被跳过（匹配分不足）或被筛掉，这时队列会短暂见底，
  // 但配额还没投满，应该继续补仓找新岗位。
  // 历史上这里一旦「无 pending」就 return true，导致刚跳过一两个岗位
  // 就宣布「所有平台任务圆满完成」并停止整个流水线。
  return platforms.every((p) => {
    const q = campaign.quotas[p]
    return q.exhausted || q.applied >= q.quota
  })
}
