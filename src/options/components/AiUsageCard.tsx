import React, { useCallback, useEffect, useState } from 'react'
import { Card } from '../../components/ui/card'
import { Badge } from '../../components/ui/badge'
import { RefreshCw, Coins, Activity, Zap } from 'lucide-react'
import { getAiUsageRecords, getAiUsageSummary, clearAiUsage } from '../../shared/db/ai-usage-store'
import { getAiBudgetLimit, getAiUsageToday } from '../../shared/ai/ai-budget'
import type { AiUsageRecord, AiUsageSummary } from '../../shared/types/ai-usage'

function formatCount(value: number): string {
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: value < 10 ? 2 : 0 }).format(value)
}

function formatMoney(value: number): string {
  if (value <= 0) return '¥0'
  return `¥${value.toFixed(3)}`
}

export function AiUsageCard() {
  const [summary, setSummary] = useState<AiUsageSummary | null>(null)
  const [records, setRecords] = useState<AiUsageRecord[]>([])
  const [todayUsed, setTodayUsed] = useState(0)
  const [todayLimit, setTodayLimit] = useState(0)

  const load = useCallback(async () => {
    try {
      const [s, r, used, limit] = await Promise.all([
        getAiUsageSummary(7),
        getAiUsageRecords(8),
        getAiUsageToday(),
        getAiBudgetLimit(),
      ])
      setSummary(s)
      setRecords(r)
      setTodayUsed(used)
      setTodayLimit(limit)
    } catch {
      setSummary(null)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const hasUnknownPrice = records.some((r) => !r.costKnown)

  return (
    <Card className="p-5">
      <div className="flex items-center gap-2 mb-1">
        <Coins className="w-5 h-5 text-primary" />
        <h3 className="text-sm font-medium text-text-primary">AI 用量与成本</h3>
        <span className="text-xs text-text-muted">近 7 天 · 真实 token usage</span>
        <div className="flex-1" />
        <button
          onClick={() => void load()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-surface-dark text-text-muted text-xs hover:text-text-primary"
          title="刷新用量"
        >
          <RefreshCw className="w-3 h-3" />
          刷新
        </button>
      </div>

      <div className="grid grid-cols-4 gap-3 mt-4">
        <div>
          <p className="text-xs text-text-muted">今日调用</p>
          <p className="text-xl font-medium text-text-primary">{todayUsed}/{todayLimit}</p>
        </div>
        <div>
          <p className="text-xs text-text-muted">Token 总量</p>
          <p className="text-xl font-medium text-text-primary">{formatCount(summary?.totalTokens || 0)}</p>
        </div>
        <div>
          <p className="text-xs text-text-muted">估算成本</p>
          <p className="text-xl font-medium text-text-primary">{formatMoney(summary?.costCny || 0)}</p>
        </div>
        <div>
          <p className="text-xs text-text-muted">缓存命中</p>
          <p className="text-xl font-medium text-text-primary">{summary?.cachedCalls || 0} 次</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 mt-4">
        <Badge variant="info">输入 {formatCount(summary?.promptTokens || 0)}</Badge>
        <Badge variant="info">输出 {formatCount(summary?.completionTokens || 0)}</Badge>
        {!!summary?.fallbackCalls && <Badge variant="warning">备用模型 {summary.fallbackCalls} 次</Badge>}
        {hasUnknownPrice && <Badge variant="warning">部分模型价格未内置，仅统计 token</Badge>}
      </div>

      {records.length === 0 ? (
        <p className="text-xs text-text-muted mt-4">暂无 AI 调用记录。完成一次语义评分或打招呼生成后，这里会显示真实用量。</p>
      ) : (
        <div className="mt-4 space-y-2">
          {records.slice(0, 6).map((r) => (
            <div key={r.id ?? r.traceId} className="flex items-center justify-between gap-3 text-xs">
              <div className="min-w-0 flex-1">
                <p className="text-text-primary truncate">
                  <Activity className="w-3 h-3 inline mr-1 text-text-muted" />
                  {r.feature} · {r.model}
                  {r.cached && <span className="ml-1 text-success">缓存</span>}
                  {r.fallback && <span className="ml-1 text-warning">备用</span>}
                </p>
                <p className="text-text-muted truncate font-mono">{r.traceId.slice(0, 18)}</p>
              </div>
              <span className="text-text-secondary shrink-0">
                <Zap className="w-3 h-3 inline mr-1" />
                {formatCount(r.totalTokens)} tok
              </span>
              <span className="text-text-primary shrink-0">{formatMoney(r.costCny)}</span>
            </div>
          ))}
        </div>
      )}

      {records.length > 0 && (
        <button
          onClick={async () => { await clearAiUsage(); await load() }}
          className="mt-4 text-xs text-text-muted hover:text-danger"
        >
          清空本地用量记录
        </button>
      )}
    </Card>
  )
}
