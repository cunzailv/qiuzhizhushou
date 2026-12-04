import React, { useEffect, useState } from 'react'
import { Card } from '../../components/ui/card'
import { Button } from '../../components/ui/button'
import {
  RefreshCw, Download, Copy, Check, ExternalLink, CircleCheck, CircleX, Loader2, Info, AlertTriangle, Terminal,
} from 'lucide-react'
import {
  checkForUpdate, getLocalVersion,
  type UpdateCheckResult,
} from '../../shared/update/version-check'
import { getExternalAiConfig, getExternalAiStatus } from '../../shared/bridge/config'

type Notify = (message: string, type: 'success' | 'error' | 'warning' | 'info') => void

interface UpdateResult {
  ok: boolean
  phase: string
  error?: string
  detail?: string
  before: { version: string }
  after: { version: string }
  versionChanged: boolean
  needsReload: boolean
  hint?: string
  steps: Array<{ label: string; ok: boolean; skipped?: boolean; durationMs: number; output?: string }>
}

interface BridgeStatus {
  enabled: boolean
  paired: boolean
  connected: boolean
  bridgeUrl: string
  token: string
}

async function readBridge(): Promise<BridgeStatus | null> {
  try {
    const [cfg, status] = await Promise.all([getExternalAiConfig(), getExternalAiStatus()])
    if (!cfg.enabled || !cfg.paired || !cfg.token || !status.connected) return null
    return {
      enabled: cfg.enabled, paired: cfg.paired, connected: status.connected,
      bridgeUrl: cfg.bridgeUrl, token: cfg.token,
    }
  } catch { return null }
}

export function UpdateCard({ onNotify }: { onNotify: Notify }) {
  const [result, setResult] = useState<UpdateCheckResult | null>(null)
  const [checking, setChecking] = useState(false)
  const [bridge, setBridge] = useState<BridgeStatus | null>(null)
  const [updating, setUpdating] = useState(false)
  const [updateResult, setUpdateResult] = useState<UpdateResult | null>(null)
  const [showLog, setShowLog] = useState(false)
  const [copied, setCopied] = useState(false)
  const localVersion = getLocalVersion()

  async function load(force = false) {
    setChecking(true)
    try {
      const check = await checkForUpdate(force)
      setResult(check)
      setBridge(await readBridge())
    } finally {
      setChecking(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  async function handleOneClickUpdate() {
    if (!bridge) {
      onNotify('本地桥接未连接：请先运行 ./scripts/install.sh 并在下方「外部 AI 接入」点连接', 'warning')
      return
    }
    setUpdating(true)
    setUpdateResult(null)
    setShowLog(false)
    try {
      const res = await fetch(`${bridge.bridgeUrl.replace(/\/+$/, '')}/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bridge.token}` },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(300_000), // 构建可能较久
      })
      const body = await res.json().catch(() => ({})) as UpdateResult & { error?: string }
      if (!res.ok && !body.steps) {
        throw new Error(body.error || `更新请求失败（HTTP ${res.status}）`)
      }
      setUpdateResult(body)
      if (body.ok) {
        onNotify(`已更新到 ${body.after.version}，请到 chrome://extensions 点「重新加载」`, 'success')
        // 更新后立刻刷新一次检查结果
        void load(true)
      } else {
        setShowLog(true)
        onNotify(body.error || '更新失败，展开日志查看原因', 'error')
      }
    } catch (err) {
      const message = String((err as { message?: string })?.message || err)
      onNotify(`更新失败：${message}`, 'error')
    } finally {
      setUpdating(false)
    }
  }

  async function copyCommand() {
    const cmd = result?.manifest?.updateCommand || 'git pull && npm install && npm run build'
    try {
      await navigator.clipboard.writeText(cmd)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
      onNotify('更新命令已复制，粘贴到项目目录的终端执行', 'success')
    } catch { onNotify('复制失败，请手动选择命令', 'error') }
  }

  function openExtensions() {
    void chrome.tabs.create({ url: 'chrome://extensions' })
  }

  const hasUpdate = result?.hasUpdate === true
  const bridgeReady = !!bridge

  return (
    <Card>
      <div className="flex items-center gap-2 mb-1">
        <Download className="w-5 h-5 text-primary-light" />
        <span className="font-medium text-text-primary">版本更新</span>
        {hasUpdate && (
          <span className="ml-1 text-xs px-2 py-0.5 rounded-md bg-success/10 text-success border border-success/20 font-medium">
            发现新版本
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <span className="text-xs text-text-muted">当前版本</span>
        <code className="text-sm font-mono text-text-primary">v{localVersion}</code>
        {result?.latest && (
          <>
            <span className="text-xs text-text-muted">·</span>
            <span className="text-xs text-text-muted">最新版本</span>
            <code className="text-sm font-mono text-text-primary">v{result.latest}</code>
          </>
        )}
        <Button variant="ghost" size="sm" onClick={() => void load(true)} loading={checking} className="ml-auto">
          <RefreshCw className="w-3.5 h-3.5" /> 检查更新
        </Button>
      </div>

      {result?.error && !hasUpdate && (
        <div className="flex items-start gap-2 p-2.5 rounded-lg bg-warning/10 border border-warning/20 mb-3">
          <Info className="w-4 h-4 text-warning shrink-0 mt-0.5" />
          <p className="text-xs text-warning leading-relaxed">{result.error}</p>
        </div>
      )}

      {hasUpdate && result?.manifest && (
        <div className="rounded-xl border border-success/20 bg-success/5 p-3 mb-3">
          <div className="flex items-center gap-2 mb-2">
            <CircleCheck className="w-4 h-4 text-success" />
            <span className="text-sm font-medium text-text-primary">
              {result.manifest.title || `v${result.manifest.version} 已发布`}
            </span>
            {result.manifest.releasedAt && (
              <span className="text-xs text-text-muted ml-auto">{result.manifest.releasedAt}</span>
            )}
          </div>
          {result.manifest.changelog && result.manifest.changelog.length > 0 && (
            <ul className="space-y-1 mb-1">
              {result.manifest.changelog.slice(0, 8).map((item, i) => (
                <li key={i} className="flex items-start gap-2 text-xs text-text-secondary leading-relaxed">
                  <span className="mt-1.5 w-1 h-1 rounded-full bg-primary-light shrink-0" />
                  {item.text}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* 操作区 */}
      <div className="space-y-2">
        {hasUpdate && (
          bridgeReady ? (
            <Button onClick={() => void handleOneClickUpdate()} loading={updating} size="md" className="w-full">
              {updating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
              {updating ? '正在拉取代码并构建（约 10-60 秒）…' : '一键更新（拉取代码 + 重新构建）'}
            </Button>
          ) : (
            <Button variant="secondary" onClick={() => void copyCommand()} size="md" className="w-full">
              {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              {copied ? '已复制' : '复制更新命令（需在项目目录终端执行）'}
            </Button>
          )
        )}

        {!hasUpdate && !checking && (
          <div className="flex items-center gap-2 text-xs text-text-muted">
            <CircleCheck className="w-4 h-4 text-success" />
            当前已是最新版本
          </div>
        )}

        {!bridgeReady && hasUpdate && (
          <p className="text-xs text-text-muted leading-relaxed flex items-start gap-1.5">
            <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            想体验「一键更新」：在项目目录运行 <code className="font-mono text-primary-light">./scripts/install.sh</code>，
            再到下方「外部 AI 接入」点「连接本地桥接」。未配置时可用上面的命令手动更新。
          </p>
        )}
      </div>

      {/* 更新结果与日志 */}
      {updateResult && (
        <div className={`mt-3 rounded-xl border p-3 ${updateResult.ok ? 'border-success/20 bg-success/5' : 'border-danger/20 bg-danger/5'}`}>
          <div className="flex items-center gap-2 mb-1.5">
            {updateResult.ok ? <CircleCheck className="w-4 h-4 text-success" /> : <CircleX className="w-4 h-4 text-danger" />}
            <span className={`text-sm font-medium ${updateResult.ok ? 'text-success' : 'text-danger'}`}>
              {updateResult.ok ? `更新成功：v${updateResult.before.version} → v${updateResult.after.version}` : '更新失败'}
            </span>
          </div>
          {updateResult.ok && (
            <div className="flex items-start gap-2 mt-2">
              <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="text-xs text-text-secondary leading-relaxed">{updateResult.hint}</p>
                <button
                  onClick={openExtensions}
                  className="inline-flex items-center gap-1 mt-2 text-xs text-primary-light hover:underline"
                >
                  打开 chrome://extensions <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            </div>
          )}
          {updateResult.error && (
            <div className="flex items-start gap-2 mt-1">
              <Terminal className="w-4 h-4 text-text-muted shrink-0 mt-0.5" />
              <p className="text-xs text-text-secondary leading-relaxed">{updateResult.error}</p>
            </div>
          )}
          {updateResult.steps.length > 0 && (
            <div className="mt-2">
              <button
                onClick={() => setShowLog(!showLog)}
                className="text-xs text-primary-light hover:underline"
              >
                {showLog ? '收起' : '展开'}执行日志
              </button>
              {showLog && (
                <div className="mt-2 space-y-1.5 max-h-64 overflow-y-auto">
                  {updateResult.steps.map((step, i) => (
                    <div key={i} className="rounded-lg bg-surface-darkest p-2">
                      <div className="flex items-center gap-2">
                        <span className={`text-xs ${step.skipped ? 'text-warning' : step.ok ? 'text-success' : 'text-danger'}`}>
                          {step.skipped ? '·' : step.ok ? '✓' : '✗'}
                        </span>
                        <span className="text-xs text-text-primary">{step.label}</span>
                        <span className="text-xs text-text-muted ml-auto">{Math.round(step.durationMs / 1000)}s</span>
                      </div>
                      {step.output && (
                        <pre className="text-xs text-text-muted mt-1 whitespace-pre-wrap break-all max-h-28 overflow-y-auto">{step.output}</pre>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  )
}
