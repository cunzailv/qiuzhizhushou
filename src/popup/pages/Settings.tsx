import React, { useState, useEffect, useRef } from 'react'
import { Card } from '../../components/ui/card'
import { Button } from '../../components/ui/button'
import { Toast } from '../../components/ui/toast'
import { setSetting, getAllSettings } from '../../shared/db/settings-store'
import { testAIConnection, BUILTIN_MODELS, getPresetById, getCustomModels, saveCustomModels, generateCustomModelId, getAiUsageToday, getAiBudgetLimit, resetAiBudget } from '../../shared/ai'
import type { ModelPreset } from '../../shared/ai'
import { getBlacklist } from '../../shared/db/blacklist-store'
import { exportApplications } from '../../shared/export'
import { getAllApplications } from '../../shared/db/application-store'
import type { PluginSettings } from '../../shared/types/settings'
import { DEFAULT_SETTINGS } from '../../shared/types/settings'
import {
  SAFETY_PRESETS,
  SAFETY_PROFILE_LABELS,
  detectSafetyProfile,
  getSafetyPreset,
  type SafetyProfileId,
} from '../../shared/types/safety-preset'
// 求职画像 · 底线 · 自主授权 已迁至「简历」模块（与简历绑定，此处不再重复展示）
import { NotificationSettingsCard } from '../components/NotificationSettingsCard'
import { UpdateCard } from '../../options/components/UpdateCard'
import {
  Key, Zap, Shield, Download, AlertTriangle,
  ChevronDown, ExternalLink, Plus, X, LayoutDashboard,
} from 'lucide-react'

export default function Settings() {
  const [settings, setLocalSettings] = useState<PluginSettings>(DEFAULT_SETTINGS)
  const [toast, setToast] = useState<{ visible: boolean; message: string; type: 'success' | 'error' | 'warning' | 'info' }>({ visible: false, message: '', type: 'info' })
  const [testing, setTesting] = useState(false)
  const [blacklistCount, setBlacklistCount] = useState(0)
  const [showModelDropdown, setShowModelDropdown] = useState(false)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const [customModels, setCustomModels] = useState<ModelPreset[]>([])
  const [showAddForm, setShowAddForm] = useState(false)
  const [newModel, setNewModel] = useState({ name: '', provider: '', baseUrl: '', modelName: '' })
  const [aiUsage, setAiUsage] = useState<{ used: number; limit: number } | null>(null)

  const allModels = [...BUILTIN_MODELS, ...customModels]
  const selectedPreset = allModels.find(m => m.id === settings.modelPreset)
  const isCustom = settings.modelPreset === 'custom'

  useEffect(() => {
    loadSettings()
    function handleClick(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowModelDropdown(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [])

  async function loadSettings() {
    const all = await getAllSettings()
    const merged = { ...DEFAULT_SETTINGS, ...all } as PluginSettings
    setLocalSettings(merged)

    const cm = await getCustomModels()
    setCustomModels(cm)

    const bl = await getBlacklist()
    setBlacklistCount(bl.length)

    refreshAiUsage()
  }

  async function refreshAiUsage() {
    const [used, limit] = await Promise.all([getAiUsageToday(), getAiBudgetLimit()])
    setAiUsage({ used, limit })
  }

  async function handleResetAiBudget() {
    await resetAiBudget()
    await refreshAiUsage()
    showToast('今日 AI 调用计数已重置', 'success')
  }

  async function handleSave(updates: Partial<PluginSettings>) {
    const newSettings = { ...settings, ...updates }
    setLocalSettings(newSettings)
    for (const [key, value] of Object.entries(updates)) {
      await setSetting(key, value)
    }
  }

  // 手动改任一项节奏参数 → 自动标记为「自定义」档
  function rhythmPatch(patch: Partial<PluginSettings>): Partial<PluginSettings> {
    return { ...patch, safetyProfile: detectSafetyProfile({ ...settings, ...patch }) }
  }

  async function handleApplySafetyPreset(id: Exclude<SafetyProfileId, 'custom'>) {
    const preset = SAFETY_PRESETS[id]
    await handleSave({ ...preset.values, safetyProfile: preset.id })
    showToast(`已切换为「${preset.label}」档`, preset.id === 'aggressive' ? 'warning' : 'success')
  }

  async function handleSelectPreset(presetId: string, preset?: ModelPreset) {
    setShowModelDropdown(false)
    const p = preset || getPresetById(presetId) || customModels.find(m => m.id === presetId)
    if (!p) return

    const updates: Partial<PluginSettings> = {
      modelPreset: presetId,
      apiBaseUrl: p.baseUrl,
      modelName: p.modelName,
    }
    await handleSave(updates)
  }

  async function handleAddCustomModel() {
    const { name, provider, baseUrl, modelName } = newModel
    if (!name.trim() || !baseUrl.trim() || !modelName.trim()) {
      showToast('请填写模型名称、API 地址和模型名', 'warning')
      return
    }
    const newPreset: ModelPreset = {
      id: generateCustomModelId(),
      name: name.trim(),
      provider: provider.trim() || '自定义',
      baseUrl: baseUrl.trim(),
      modelName: modelName.trim(),
      description: `${provider || '自定义'} - ${modelName}`,
      free: false,
      docsUrl: '',
      isCustom: true,
    }
    const updated = [...customModels, newPreset]
    await saveCustomModels(updated)
    setCustomModels(updated)
    setNewModel({ name: '', provider: '', baseUrl: '', modelName: '' })
    setShowAddForm(false)
    // 自动选中新添加的模型
    await handleSelectPreset(newPreset.id, newPreset)
    showToast('自定义模型已添加', 'success')
  }

  async function handleDeleteCustomModel(id: string) {
    const updated = customModels.filter(m => m.id !== id)
    await saveCustomModels(updated)
    setCustomModels(updated)
    // 如果当前选中的是被删除的模型，切回默认
    if (settings.modelPreset === id) {
      const defaultPreset = BUILTIN_MODELS[0]
      await handleSelectPreset(defaultPreset.id, defaultPreset)
    }
    showToast('已删除', 'info')
  }

  async function handleTestAPI() {
    setTesting(true)
    const result = await testAIConnection()
    showToast(result.message, result.success ? 'success' : 'error')
    setTesting(false)
    refreshAiUsage()
  }

  async function handleExport() {
    const apps = await getAllApplications()
    if (apps.length === 0) {
      showToast('暂无沟通记录可导出', 'warning')
      return
    }
    exportApplications({ applications: apps, format: 'xlsx' })
    showToast('导出成功', 'success')
  }

  function showToast(message: string, type: 'success' | 'error' | 'warning' | 'info') {
    setToast({ visible: true, message, type })
    setTimeout(() => setToast({ ...toast, visible: false }), 3000)
  }

  return (
    <div className="p-4 space-y-4">
      <h2 className="text-lg font-medium gradient-text">设置</h2>

      {/* 版本更新：检查新版本 / 一键更新 */}
      <UpdateCard onNotify={showToast} />

      {/* AI Model Selection */}
      <Card>
        <div className="flex items-center gap-2 mb-3">
          <Key className="w-4 h-4 text-primary-light" />
          <span className="text-sm font-medium text-text-primary">AI 模型配置</span>
        </div>
        <div className="space-y-2">
          {/* Model Preset Dropdown */}
          <div>
            <label className="text-xs text-text-muted mb-1 block">选择模型</label>
            <div className="relative" ref={dropdownRef}>
              <button
                onClick={() => setShowModelDropdown(!showModelDropdown)}
                className="w-full input-field flex items-center justify-between text-left pr-8"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-medium truncate">
                    {selectedPreset ? `${selectedPreset.name}` : '选择模型'}
                  </span>
                  <span className="text-xs text-text-muted truncate">
                    {selectedPreset?.provider}
                  </span>
                </div>
                <ChevronDown className={`w-3.5 h-3.5 text-text-muted shrink-0 transition-transform ${showModelDropdown ? 'rotate-180' : ''}`} />
              </button>

              {showModelDropdown && (
                <div className="absolute top-full left-0 right-0 mt-1 p-1 rounded-xl bg-surface-dark border border-surface-hairline shadow-xl z-50 max-h-[260px] overflow-y-auto">
                  {allModels.map((model) => (
                    <button
                      key={model.id}
                      onClick={() => handleSelectPreset(model.id, model)}
                      className={`w-full px-3 py-2 rounded-lg text-left transition-colors hover:bg-surface-dark ${
                        settings.modelPreset === model.id ? 'bg-surface-dark' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-text-primary truncate">{model.name}</div>
                          <div className="text-xs text-text-muted">{model.provider} · {model.description.substring(0, 20)}</div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {settings.modelPreset === model.id && (
                            <div className="w-2 h-2 rounded-full bg-primary-light" />
                          )}
                          {model.isCustom && (
                            <span
                              onClick={(e) => { e.stopPropagation(); handleDeleteCustomModel(model.id) }}
                              className="p-0.5 rounded hover:bg-danger/20 text-text-muted hover:text-red-400"
                              title="删除此模型"
                            >
                              <X className="w-3 h-3" />
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Add custom model button */}
            {!showAddForm ? (
              <button
                onClick={() => setShowAddForm(true)}
                className="flex items-center gap-1 text-xs text-text-muted hover:text-primary-light transition-colors mt-1"
              >
                <Plus className="w-3 h-3" />
                添加自定义模型
              </button>
            ) : (
              <div className="mt-2 p-2 rounded-lg bg-surface-dark border border-surface-hairline space-y-1.5">
                <input
                  type="text"
                  value={newModel.name}
                  onChange={(e) => setNewModel({ ...newModel, name: e.target.value })}
                  className="input-field text-xs"
                  placeholder="显示名称，如 GPT-4o"
                />
                <input
                  type="text"
                  value={newModel.provider}
                  onChange={(e) => setNewModel({ ...newModel, provider: e.target.value })}
                  className="input-field text-xs"
                  placeholder="厂商，如 OpenAI"
                />
                <input
                  type="text"
                  value={newModel.baseUrl}
                  onChange={(e) => setNewModel({ ...newModel, baseUrl: e.target.value })}
                  className="input-field text-xs"
                  placeholder="API 地址，如 https://api.openai.com/v1"
                />
                <input
                  type="text"
                  value={newModel.modelName}
                  onChange={(e) => setNewModel({ ...newModel, modelName: e.target.value })}
                  className="input-field text-xs"
                  placeholder="模型名，如 gpt-4o"
                />
                <div className="flex gap-2">
                  <button
                    onClick={handleAddCustomModel}
                    className="flex-1 px-2 py-1 rounded bg-surface-dark text-primary-light text-xs hover:bg-surface-dark transition-colors"
                  >
                    保存
                  </button>
                  <button
                    onClick={() => { setShowAddForm(false); setNewModel({ name: '', provider: '', baseUrl: '', modelName: '' }) }}
                    className="px-2 py-1 rounded bg-surface-darkest text-text-muted text-xs hover:text-text-secondary transition-colors"
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* API Key Input */}
          <div>
            <label className="text-xs text-text-muted mb-1 block">API Key</label>
            <input
              type="password"
              value={settings.apiKey}
              onChange={(e) => handleSave({ apiKey: e.target.value })}
              className="input-field"
              placeholder={
                selectedPreset
                  ? `输入 ${selectedPreset.provider} 的 API Key`
                  : '输入 API Key'
              }
            />
            {selectedPreset && selectedPreset.docsUrl && (
              <a
                href={selectedPreset.docsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 mt-1 text-xs text-primary-light hover:underline"
              >
                获取 {selectedPreset.provider} API Key
                <ExternalLink className="w-2.5 h-2.5" />
              </a>
            )}
          </div>

          {/* Custom model: show manual fields */}
          {isCustom && (
            <>
              <div>
                <label className="text-xs text-text-muted mb-1 block">API Base URL</label>
                <input
                  type="text"
                  value={settings.apiBaseUrl}
                  onChange={(e) => handleSave({ apiBaseUrl: e.target.value })}
                  className="input-field"
                  placeholder="https://api.openai.com/v1"
                />
              </div>
              <div>
                <label className="text-xs text-text-muted mb-1 block">模型名称</label>
                <input
                  type="text"
                  value={settings.modelName}
                  onChange={(e) => handleSave({ modelName: e.target.value })}
                  className="input-field"
                  placeholder="gpt-4o-mini"
                />
              </div>
            </>
          )}

          {/* Toggle + Test */}
          <div className="flex items-center justify-between pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.aiEnabled}
                onChange={(e) => handleSave({ aiEnabled: e.target.checked })}
                className="w-4 h-4 rounded accent-primary"
              />
              <span className="text-xs text-text-secondary">启用 AI 分析</span>
            </label>
            <Button size="sm" variant="secondary" onClick={handleTestAPI} loading={testing}>
              <Zap className="w-3 h-3" />
              测试连接
            </Button>
          </div>

          {/* C4: AI 每日预算护栏 */}
          <div>
            <label className="text-xs text-text-muted mb-1 block">
              每日 AI 调用预算上限: {settings.aiDailyBudget ?? 50} 次（超限自动回退本地）
            </label>
            <input
              type="range"
              min={5}
              max={200}
              step={5}
              value={settings.aiDailyBudget ?? 50}
              onChange={(e) => handleSave(rhythmPatch({ aiDailyBudget: parseInt(e.target.value) }))}
              className="w-full accent-primary"
            />
            <div className="flex items-center justify-between mt-1.5">
              <span className={`text-xs ${aiUsage && aiUsage.used >= aiUsage.limit ? 'text-error font-medium' : 'text-text-muted'}`}>
                今日已用: {aiUsage ? `${aiUsage.used} / ${aiUsage.limit} 次` : '加载中…'}
                {aiUsage && aiUsage.used >= aiUsage.limit && '（已超限，AI 已暂停）'}
              </span>
              <button
                onClick={handleResetAiBudget}
                className="text-xs text-primary-light hover:underline"
                type="button"
              >
                重置今日计数
              </button>
            </div>
          </div>
        </div>
      </Card>

      {/* 求职画像与底线已迁至「简历」模块 */}
      <div className="rounded-xl border border-surface-hairline bg-black/[0.02] p-3">
        <p className="text-xs font-medium text-text-primary">求职画像 · 底线 · 自主授权</p>
        <p className="text-xs text-text-muted mt-1 leading-relaxed">
          这些配置与简历绑定，已统一放到「简历」页下方管理，此处不再重复展示。
        </p>
      </div>

      {/* 跨端实时通知推送 (Webhook: 飞书/钉钉/企微/Server酱/Bark) */}
      <NotificationSettingsCard onNotify={showToast} />

      {/* Anti-bot Settings */}
      <Card>
        <div className="flex items-center gap-2 mb-2">
          <Shield className="w-4 h-4 text-success" />
          <span className="text-sm font-medium text-text-primary">防封策略</span>
          <span className="ml-auto text-xs px-1.5 py-0.5 rounded-md bg-success/10 text-success">
            {SAFETY_PROFILE_LABELS[(settings.safetyProfile ?? 'conservative') as SafetyProfileId]}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5 mb-2">
          {Object.values(SAFETY_PRESETS).map((preset) => {
            const active = settings.safetyProfile === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleApplySafetyPreset(preset.id)}
                title={`${preset.tagline}｜${preset.description}`}
                className={`py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                  active
                    ? 'border-surface-hairline bg-surface-dark text-primary-light'
                    : 'border-surface-hairline bg-black/[0.02] text-text-muted'
                }`}
              >
                {preset.label}
              </button>
            )
          })}
        </div>
        <p className="text-xs text-text-muted mb-2 leading-relaxed">
          {getSafetyPreset(settings.safetyProfile)?.description
            ?? '自定义：你手动调过下面的参数，点上方档位可恢复到推荐节奏。'}
        </p>
        <div className="space-y-2">
          <div>
            <label className="text-xs text-text-muted mb-1 block">
              每日沟通上限: {settings.dailyLimit} 次
            </label>
            <input
              type="range"
              min={10}
              max={10000}
              step={10}
              value={settings.dailyLimit}
              onChange={(e) => handleSave(rhythmPatch({ dailyLimit: parseInt(e.target.value) }))}
              className="w-full accent-primary"
            />
          </div>
          <div>
            <label className="text-xs text-text-muted mb-1 block">
              操作延迟范围: {settings.minDelay / 1000}s - {settings.maxDelay / 1000}s
            </label>
            <div className="flex gap-2">
              <select
                value={settings.minDelay}
                onChange={(e) => handleSave(rhythmPatch({ minDelay: parseInt(e.target.value) }))}
                className="input-field flex-1 text-xs"
              >
                {[1000, 2000, 3000, 5000].map((v) => (
                  <option key={v} value={v}>{v / 1000}秒</option>
                ))}
              </select>
              <span className="text-text-muted self-center">-</span>
              <select
                value={settings.maxDelay}
                onChange={(e) => handleSave(rhythmPatch({ maxDelay: parseInt(e.target.value) }))}
                className="input-field flex-1 text-xs"
              >
                {[3000, 5000, 8000, 10000, 15000].map((v) => (
                  <option key={v} value={v}>{v / 1000}秒</option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="text-xs text-text-muted mb-1 block">
              单次扫描数量: {settings.maxScanCount > 0 ? `${settings.maxScanCount} 个` : '不限制'}
            </label>
            <select
              value={settings.maxScanCount}
              onChange={(e) => handleSave(rhythmPatch({ maxScanCount: parseInt(e.target.value) }))}
              className="input-field w-full text-xs"
            >
              {[10, 20, 30, 50, 80, 100, 150, 200].map((v) => (
                <option key={v} value={v}>{v} 个</option>
              ))}
              <option value={0}>不限制</option>
            </select>
          </div>
          <div className="flex items-center justify-between pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.manualAutoPagination !== false}
                onChange={(e) => handleSave({ manualAutoPagination: e.target.checked })}
                className="w-4 h-4 rounded accent-primary"
              />
              <span className="text-xs text-text-secondary">半自动跑完自动翻页继续投</span>
            </label>
          </div>
          <div>
            <label className="text-xs text-text-muted mb-1 block">沟通模式</label>
            <div className="flex gap-2">
              <button
                onClick={() => handleSave(rhythmPatch({ applyMode: 'batch' }))}
                className={`flex-1 px-3 py-2 text-xs rounded-lg transition-colors ${
                  settings.applyMode === 'batch'
                    ? 'bg-surface-dark text-primary-light'
                    : 'bg-surface-darkest text-text-muted'
                }`}
              >
                一键批量沟通
              </button>
              <button
                onClick={() => handleSave(rhythmPatch({ applyMode: 'recommend' }))}
                className={`flex-1 px-3 py-2 text-xs rounded-lg transition-colors ${
                  settings.applyMode === 'recommend'
                    ? 'bg-surface-dark text-primary-light'
                    : 'bg-surface-darkest text-text-muted'
                }`}
              >
                AI推荐确认
              </button>
            </div>
          </div>
        </div>
      </Card>

      {/* Data Management */}
      <Card>
        <div className="flex items-center gap-2 mb-3">
          <Download className="w-4 h-4 text-info" />
          <span className="text-sm font-medium text-text-primary">数据管理</span>
        </div>
        <div className="space-y-2">
          <Button variant="secondary" size="sm" className="w-full" onClick={handleExport}>
            <Download className="w-3.5 h-3.5" />
            导出沟通记录 (Excel)
          </Button>
          <div className="flex items-center justify-between text-xs text-text-muted">
            <span>黑名单公司</span>
            <span>{blacklistCount} 家</span>
          </div>
        </div>
      </Card>

      {/* 配置顺序提示：必配 3 项 + 安全阀，其余后置 */}
      <div className="rounded-xl border border-surface-hairline bg-black/[0.02] p-3">
        <p className="text-xs font-medium text-text-primary">配置顺序</p>
        <p className="text-xs text-text-muted mt-1 leading-relaxed">
          必配：① 简历与求职信息 ② 大模型 API Key ③ 招聘平台登录 ④ 安全阀档位（已默认「保守」）。
          <br />
          可后置：AI 自主权限、通知推送、公司黑名单、数据导出——都在管理后台里，用到再开。
        </p>
      </div>

      {/* Safety Warning */}
      <div className="flex items-start gap-2 p-3 rounded-xl bg-warning/10 border border-warning/20">
        <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" />
        <p className="text-xs text-text-secondary">
          自动化投递功能仅用于提高效率，请合理使用。建议保持每天50次以内的沟通量，避免账号被限制。
        </p>
      </div>

      {/* 打开管理后台：完整功能入口 */}
      <Card>
        <div className="flex items-center gap-2 mb-2">
          <LayoutDashboard className="w-4 h-4 text-primary-light" />
          <span className="text-sm font-medium text-text-primary">管理后台</span>
        </div>
        <p className="text-xs text-text-muted mb-3 leading-relaxed">
          面试日历、投递记录、简历管理、黑名单、审计中心、导出中心、智能体等完整功能都在管理后台里，点击下方按钮直达。
        </p>
        <Button
          variant="secondary"
          size="sm"
          className="w-full"
          onClick={() => {
            void chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS' }).catch(() => {})
            showToast('正在打开管理后台…', 'info')
          }}
        >
          <ExternalLink className="w-3.5 h-3.5" />
          打开管理后台
        </Button>
      </Card>

      <Toast {...toast} onClose={() => setToast({ ...toast, visible: false })} />
    </div>
  )
}
