import React, { useState, useEffect } from 'react'
import { getStats } from '../../shared/db/application-store'
import { loadSharedApplyFilters, persistSharedFilters } from '../../shared/agent/filter-config'
import { log } from '../../shared/utils/logger'
import type { ApplyFilters } from '../../shared/types/filters'
import { DEFAULT_FILTERS } from '../../shared/types/filters'
import FilterPanel from '../components/FilterPanel'
import BatchControlCard from '../components/BatchControlCard'
import { subscribeAssistantState } from '../../shared/assistant-state'
import type { AssistantRuntimeState } from '../../shared/runtime-state'
import { getScrapeCount } from '../../shared/db/job-scrape-store'
import { getSetting, setSetting } from '../../shared/db/settings-store'
import { CONSERVATIVE_VALUES } from '../../shared/types/safety-preset'
import { Database, Download } from 'lucide-react'

const MOD = 'Popup:Dashboard'

interface DashboardProps {
  onStartApply?: (filters: ApplyFilters) => void
  onStopApply?: () => void
  onScrapeJobs?: (maxJobs: number, withDetail: boolean) => void
  applyRunning?: boolean
  runtime: AssistantRuntimeState
}

export default function Dashboard({
  onStartApply,
  onStopApply,
  onScrapeJobs,
  applyRunning,
  runtime,
}: DashboardProps) {
  const [stats, setStats] = useState({ total: 0, today: 0, interview: 0, read: 0, passRate: 0 })
  const [filters, setFilters] = useState<ApplyFilters>(DEFAULT_FILTERS)
  const [filterCollapsed, setFilterCollapsed] = useState(true)
  const [scrapeCount, setScrapeCount] = useState(0)
  const [scraping, setScraping] = useState(false)
  // 采集数量跟随「设置 → 单次扫描数量」，不再硬编码 20
  const [scrapeLimit, setScrapeLimit] = useState<number>(CONSERVATIVE_VALUES.maxScanCount)

  useEffect(() => {
    loadData()
  }, [])

  // 采集库数量 + 采集上限：打开时读一次，设置页/导出页改动时实时同步
  useEffect(() => {
    const refreshCount = () => { void getScrapeCount().then(setScrapeCount).catch(() => {}) }
    const refreshLimit = () => {
      void getSetting<number>('maxScanCount', CONSERVATIVE_VALUES.maxScanCount)
        .then((v) => setScrapeLimit(Number.isFinite(v) && v >= 0 ? v : CONSERVATIVE_VALUES.maxScanCount))
        .catch(() => {})
    }
    refreshCount()
    refreshLimit()
    const onChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local') return
      if (changes['job_scrape_library']) refreshCount()
      if (changes['setting_maxScanCount']) refreshLimit()
    }
    chrome.storage.onChanged?.addListener(onChange)
    return () => chrome.storage.onChanged?.removeListener(onChange)
  }, [])

  async function handleScrape() {
    if (scraping || !onScrapeJobs) return
    setScraping(true)
    try {
      onScrapeJobs(scrapeLimit, true)
      // 采集在 content 侧异步进行，count 由 storage.onChanged 自动刷新
      setTimeout(() => setScraping(false), 3000)
    } catch {
      setScraping(false)
    }
  }

  // AIbot 页 / 设置页 / 网页浮窗改了 AI 评分开关时，概览筛选条件实时同步
  useEffect(() => {
    return subscribeAssistantState((state) => {
      setFilters((prev) => prev.enableAiMatch === state.enableAiMatch
        ? prev
        : { ...prev, enableAiMatch: state.enableAiMatch })
    })
  }, [])

  async function loadData() {
    const s = await getStats()
    setStats(s)

    // 与 AIbot 全自动流水线共用同一份筛选配置（shared/agent/filter-config）
    try {
      setFilters(await loadSharedApplyFilters())
    } catch {
      // 保留 DEFAULT_FILTERS
    }
  }

  async function handleFilterChange(updates: Partial<ApplyFilters>) {
    const newFilters = { ...filters, ...updates }
    setFilters(newFilters)
    log(MOD, 'filterChange', 'Filters updated:', Object.keys(updates).map(k => `${k}=${(updates as Record<string, unknown>)[k]}`).join(', '))
    // 持久化到共享配置：AI 评分开关双写 enableAiMatch / filterEnableAiMatch，
    // 让 content 与 AIbot 全自动流水线立即读到同一份值。
    void persistSharedFilters(updates).catch(() => {})
  }

  // 两处「开始」入口（筛选卡片 / 批量沟通控制台）统一锁定：避免重复申请锁把运行进度清零
  const startLocked = !!applyRunning || runtime.mode === 'manual' || runtime.mode === 'autopilot'

  function handleStart() {
    if (startLocked) {
      log(MOD, 'handleStart', 'Ignored — another run is active')
      return
    }
    log(MOD, 'handleStart', 'User clicked 开始智能沟通', {
      jobTitles: filters.jobTitles,
      locations: filters.locations,
      salaryRange: `${filters.salaryMin ?? '?'}-${filters.salaryMax ?? '?'}K`,
      experience: filters.experience,
      education: filters.education,
      excludeKeywords: filters.excludeKeywords,
      enableAiMatch: filters.enableAiMatch,
      minMatchScore: filters.minMatchScore,
    })
    onStartApply?.(filters)
  }

  const statCards = [
    { label: '今日投递', value: stats.today },
    { label: '总投递数', value: stats.total },
    { label: 'HR已读', value: stats.read },
    { label: '面试邀约', value: stats.interview },
    { label: '转化率', value: `${stats.passRate}%` },
  ]

  return (
    <div className="p-4 space-y-4">
      {/* 品牌头与「开始沟通」已移除：App 全局头部已有标题与平台徽章，
          启动入口统一收敛到「沟通筛选条件」与「批量沟通控制台」两处 */}

      {/* Filters */}
      <FilterPanel
        filters={filters}
        onChange={handleFilterChange}
        onStartApply={handleStart}
        collapsed={filterCollapsed}
        onToggleCollapse={() => setFilterCollapsed(!filterCollapsed)}
        startDisabled={startLocked}
      />

      {/* 一行紧凑数字：不再用 5 个独立卡片与彩色图标 */}
      <div className="grid grid-cols-5 gap-2 rounded-xl border border-surface-hairline bg-surface-darkest p-3">
        {statCards.map((stat) => (
          <div key={stat.label} className="text-center min-w-0">
            <p className="text-base font-medium text-text-primary tabular-nums">{stat.value}</p>
            <p className="text-xs text-text-muted truncate">{stat.label}</p>
          </div>
        ))}
      </div>

      {/* 批量沟通控制台（替换原「最近投递」，与「追踪」页不再重复） */}
      <BatchControlCard
        runtime={runtime}
        filters={filters}
        applyRunning={!!applyRunning}
        onStartApply={handleStart}
        onStopApply={() => onStopApply?.()}
        onFilterChange={handleFilterChange}
      />

      {/* 只采集不投递：抓岗位 + 提技能，供导出分析「公司要什么技能」 */}
      <div className="rounded-xl border border-surface-hairline bg-surface-darkest p-3 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-text-muted" />
            <div>
              <p className="text-sm text-text-primary">只采集岗位（不投递）</p>
              <p className="text-xs text-text-muted">自动翻页抓取 + 提技能，边采边存、退出不丢，累计 {scrapeCount} 个</p>
            </div>
          </div>
        </div>
        {/* 采集数量：直接在这里改，写入共享设置 setting_maxScanCount，与设置页联动 */}
        <div className="flex items-center gap-2">
          <label htmlFor="scrape-limit" className="text-xs text-text-muted whitespace-nowrap">每次采集数量</label>
          <select
            id="scrape-limit"
            value={scrapeLimit}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10)
              setScrapeLimit(v)
              void setSetting('maxScanCount', v).catch(() => {})
            }}
            className="input-field flex-1 text-xs"
          >
            {[10, 20, 30, 50, 80, 100, 150, 200].map((v) => (
              <option key={v} value={v}>{v} 个</option>
            ))}
            <option value={0}>不限制</option>
          </select>
        </div>
        <button
          onClick={handleScrape}
          disabled={scraping || applyRunning}
          className="w-full px-3 py-2 text-xs rounded-lg bg-surface-dark text-text-secondary hover:text-text-primary transition-colors disabled:opacity-50"
        >
          {scraping ? '采集中…（已边采边存，可随时关闭）' : '开始自动翻页采集岗位'}
        </button>
        <button
          onClick={() => { void chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS', payload: { tab: 'export' } }).catch(() => {}) }}
          className="w-full flex items-center justify-center gap-1 text-xs text-text-muted hover:text-primary-light transition-colors"
        >
          <Download className="w-3 h-3" />
          打开导出中心看技能统计 / 导出 CSV
        </button>
      </div>
    </div>
  )
}
