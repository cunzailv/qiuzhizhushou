import React, { useEffect, useMemo, useState } from 'react'
import { Card } from '../../components/ui/card'
import { Button } from '../../components/ui/button'
import { Toast } from '../../components/ui/toast'
import {
  listCustomAgents, createCustomAgent, deleteCustomAgent,
  listWorkflows, createWorkflow, deleteWorkflow,
} from '../../shared/db/agent-directory-store'
import type { CustomAgent, Workflow } from '../../shared/db'
import { BUILTIN_AGENTS, invokeBuiltinAgent } from '../../shared/agent/butler/agent-directory'
import { TOOL_DEFINITIONS } from '../../shared/bridge/tools'
import { BUTLER_EXEC_TOOL_MSG } from '../../shared/bridge/types'
import type { BridgeResult } from '../../shared/bridge/types'
import {
  Bot, Play, Plus, Trash2, X, Workflow as WorkflowIcon,
  ChevronDown, ChevronUp, Loader2, ListChecks, UserRoundCog,
} from 'lucide-react'

const RISK_META: Record<string, { label: string; cls: string }> = {
  read: { label: '只读', cls: 'bg-success/10 text-success' },
  write: { label: '写入', cls: 'bg-info/10 text-info' },
  dangerous: { label: '危险', cls: 'bg-danger/10 text-danger' },
}

interface ToastState {
  visible: boolean
  message: string
  type: 'success' | 'error' | 'warning' | 'info'
}

interface AgentFormState {
  name: string
  description: string
  systemPrompt: string
  allowedTools: string[]
}

interface WorkflowStepDraft {
  label: string
  tool: string
  args: string
}

interface WorkflowFormState {
  name: string
  description: string
  steps: WorkflowStepDraft[]
}

function parseArgsJson(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim()
  if (!trimmed) return {}
  try {
    const v = JSON.parse(trimmed)
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
    return null
  } catch {
    return null
  }
}

function formatTime(iso: string): string {
  if (!iso) return '-'
  const d = new Date(iso)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export default function AgentDirectoryPanel() {
  const [toast, setToast] = useState<ToastState>({ visible: false, message: '', type: 'info' })

  // 内置智能体
  const [builtinResults, setBuiltinResults] = useState<Record<string, string>>({})
  const [openBuiltin, setOpenBuiltin] = useState<string | null>(null)
  const [runningBuiltin, setRunningBuiltin] = useState<string | null>(null)

  // 自定义智能体
  const [customAgents, setCustomAgents] = useState<CustomAgent[]>([])
  const [showAgentForm, setShowAgentForm] = useState(false)
  const [agentForm, setAgentForm] = useState<AgentFormState>({ name: '', description: '', systemPrompt: '', allowedTools: [] })
  const [showToolPicker, setShowToolPicker] = useState(false)

  // 工作流
  const [workflows, setWorkflows] = useState<Workflow[]>([])
  const [showWorkflowForm, setShowWorkflowForm] = useState(false)
  const [wfForm, setWfForm] = useState<WorkflowFormState>({ name: '', description: '', steps: [] })
  const [runningWorkflow, setRunningWorkflow] = useState<string | null>(null)
  const [wfRunResults, setWfRunResults] = useState<Record<string, string>>({})

  const toolsByRisk = useMemo(() => {
    const groups: Record<string, typeof TOOL_DEFINITIONS> = { read: [], write: [], dangerous: [] }
    for (const tool of TOOL_DEFINITIONS) {
      groups[tool.risk]?.push(tool)
    }
    return groups
  }, [])

  function showToast(message: string, type: ToastState['type'] = 'success') {
    setToast({ visible: true, message, type })
    setTimeout(() => setToast((t) => ({ ...t, visible: false })), 3000)
  }

  async function reload() {
    const [agents, wfs] = await Promise.all([listCustomAgents(), listWorkflows()])
    setCustomAgents(agents)
    setWorkflows(wfs)
  }

  useEffect(() => {
    void reload()
  }, [])

  // ··· 内置智能体：运行 ···
  async function runBuiltin(agentId: string) {
    setRunningBuiltin(agentId)
    try {
      const res = await invokeBuiltinAgent(agentId)
      const text = res.ok ? res.text : `执行失败：${res.error || '未知错误'}`
      setBuiltinResults((prev) => ({ ...prev, [agentId]: text }))
      setOpenBuiltin(agentId)
    } catch (err) {
      setBuiltinResults((prev) => ({ ...prev, [agentId]: `执行异常：${String((err as { message?: string })?.message || err)}` }))
      setOpenBuiltin(agentId)
    } finally {
      setRunningBuiltin(null)
    }
  }

  // ··· 自定义智能体：CRUD ···
  function toggleTool(name: string) {
    setAgentForm((f) => ({
      ...f,
      allowedTools: f.allowedTools.includes(name)
        ? f.allowedTools.filter((t) => t !== name)
        : [...f.allowedTools, name],
    }))
  }

  async function submitAgent() {
    if (!agentForm.name.trim() || !agentForm.systemPrompt.trim()) {
      showToast('请填写智能体名称与系统提示词', 'warning')
      return
    }
    await createCustomAgent({
      name: agentForm.name.trim(),
      description: agentForm.description.trim(),
      systemPrompt: agentForm.systemPrompt.trim(),
      allowedTools: agentForm.allowedTools,
    })
    setShowAgentForm(false)
    setAgentForm({ name: '', description: '', systemPrompt: '', allowedTools: [] })
    setShowToolPicker(false)
    await reload()
    showToast('自定义智能体已创建')
  }

  async function removeAgent(id: string) {
    await deleteCustomAgent(id)
    await reload()
    showToast('已删除', 'info')
  }

  // ··· 工作流：CRUD + 运行 ···
  function updateStep(idx: number, patch: Partial<WorkflowStepDraft>) {
    setWfForm((f) => ({
      ...f,
      steps: f.steps.map((s, i) => (i === idx ? { ...s, ...patch } : s)),
    }))
  }

  function addStep() {
    const firstTool = TOOL_DEFINITIONS[0]?.name ?? ''
    setWfForm((f) => ({ ...f, steps: [...f.steps, { label: '', tool: firstTool, args: '{}' }] }))
  }

  function removeStep(idx: number) {
    setWfForm((f) => ({ ...f, steps: f.steps.filter((_, i) => i !== idx) }))
  }

  async function submitWorkflow() {
    if (!wfForm.name.trim() || wfForm.steps.length === 0) {
      showToast('请填写工作流名称并至少添加一个步骤', 'warning')
      return
    }
    const steps = wfForm.steps.map((s) => {
      const args = parseArgsJson(s.args)
      return { label: s.label.trim(), tool: s.tool, args: args ?? {} }
    })
    const badArgs = steps.some((s, i) => !parseArgsJson(wfForm.steps[i].args))
    if (badArgs) {
      showToast('存在步骤的参数不是合法 JSON，请检查', 'warning')
      return
    }
    await createWorkflow({ name: wfForm.name.trim(), description: wfForm.description.trim(), steps })
    setShowWorkflowForm(false)
    setWfForm({ name: '', description: '', steps: [] })
    await reload()
    showToast('工作流已创建')
  }

  async function removeWorkflow(id: string) {
    await deleteWorkflow(id)
    await reload()
    showToast('已删除', 'info')
  }

  async function runWorkflow(id: string) {
    setRunningWorkflow(id)
    try {
      const res = (await chrome.runtime.sendMessage({
        type: BUTLER_EXEC_TOOL_MSG,
        payload: { tool: 'run_workflow', args: { id } },
      })) as BridgeResult
      let text: string
      if (!res?.ok) {
        text = `执行失败：${res?.error || '未知错误'}`
      } else {
        const d = res.data as { workflow: string; total: number; ok: number; results: Array<{ label: string; tool: string; ok: boolean; error?: string }> } | undefined
        const lines = d?.results.map((r) => `  ${r.ok ? '✓' : '✗'} ${r.label || r.tool}${r.error ? `（${r.error}）` : ''}`).join('\n')
        text = `工作流【${d?.workflow ?? ''}】执行完成：${d?.ok ?? 0}/${d?.total ?? 0} 步成功\n${lines}`
      }
      setWfRunResults((prev) => ({ ...prev, [id]: text }))
    } catch (err) {
      setWfRunResults((prev) => ({ ...prev, [id]: `执行异常：${String((err as { message?: string })?.message || err)}` }))
    } finally {
      setRunningWorkflow(null)
      await reload()
    }
  }

  return (
    <div className="space-y-6">
      {/* ··· 内置智能体目录 ··· */}
      <Card>
        <div className="flex items-center gap-2 mb-1">
          <Bot className="w-5 h-5 text-primary-light" />
          <span className="font-medium text-text-primary">内置智能体目录</span>
          <span className="text-xs text-text-muted">共 {BUILTIN_AGENTS.length} 个 · 只读分析，不产生真实投递</span>
        </div>
        <p className="text-xs text-text-muted mb-4">这些是扩展自带的专家智能体，点击「运行」即可获得分析结果；也可以直接在管家对话里说「复盘一下」「该跟进谁」触发。</p>
        <div className="space-y-2.5">
          {BUILTIN_AGENTS.map((agent) => {
            const open = openBuiltin === agent.id
            const running = runningBuiltin === agent.id
            return (
              <div key={agent.id} className="rounded-xl border border-surface-hairline bg-surface-darkest overflow-hidden">
                <div className="flex items-center gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-text-primary">{agent.name}</span>
                    </div>
                    <p className="text-xs text-text-muted mt-0.5 leading-relaxed">{agent.capability}</p>
                  </div>
                  <button
                    onClick={() => setOpenBuiltin(open ? null : agent.id)}
                    className="p-1.5 text-text-muted hover:text-text-primary rounded-lg hover:bg-surface-dark transition-colors"
                    title={open ? '收起' : '展开'}
                  >
                    {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                  <Button size="sm" variant="secondary" onClick={() => runBuiltin(agent.id)} disabled={running}>
                    {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                    运行
                  </Button>
                </div>
                {open && (
                  <div className="border-t border-surface-hairline px-3 py-2.5">
                    {builtinResults[agent.id] ? (
                      <pre className="text-xs text-text-primary leading-relaxed whitespace-pre-wrap font-sans">{builtinResults[agent.id]}</pre>
                    ) : (
                      <p className="text-xs text-text-muted">点击右上角「运行」查看结果。</p>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </Card>

      {/* ··· 自定义智能体 ··· */}
      <Card>
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            <UserRoundCog className="w-5 h-5 text-primary-light" />
            <span className="font-medium text-text-primary">自定义智能体</span>
            <span className="text-xs text-text-muted">{customAgents.length} 个</span>
          </div>
          <Button size="sm" variant="secondary" onClick={() => setShowAgentForm((v) => !v)}>
            {showAgentForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            {showAgentForm ? '收起' : '新建智能体'}
          </Button>
        </div>
        <p className="text-xs text-text-muted mb-4">创建你自己的专属智能体：定义角色与系统提示词，并可授权它调用扩展内工具（留空 = 仅只读分析）。</p>

        {showAgentForm && (
          <div className="mb-4 p-3 rounded-xl border border-surface-hairline bg-surface-darkest space-y-2">
            <input
              type="text"
              value={agentForm.name}
              onChange={(e) => setAgentForm((f) => ({ ...f, name: e.target.value }))}
              className="input-field text-xs"
              placeholder="名称，如「薪酬谈判专家」"
            />
            <input
              type="text"
              value={agentForm.description}
              onChange={(e) => setAgentForm((f) => ({ ...f, description: e.target.value }))}
              className="input-field text-xs"
              placeholder="一句话用途，如「帮我分析 offer 并给出谈薪话术」"
            />
            <textarea
              value={agentForm.systemPrompt}
              onChange={(e) => setAgentForm((f) => ({ ...f, systemPrompt: e.target.value }))}
              rows={4}
              className="input-field text-xs leading-relaxed resize-y font-mono"
              placeholder={'系统提示词，定义角色、专长与行为边界。例如：\n你是资深 HR 与薪酬谈判顾问，擅长…'}
            />
            <div>
              <button
                onClick={() => setShowToolPicker((v) => !v)}
                className="flex items-center gap-1 text-xs text-text-muted hover:text-primary-light transition-colors"
                type="button"
              >
                {showToolPicker ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                授权工具（已选 {agentForm.allowedTools.length} 个，留空 = 仅只读）
              </button>
              {showToolPicker && (
                <div className="mt-2 space-y-3 max-h-72 overflow-y-auto pr-1">
                  {(['read', 'write', 'dangerous'] as const).map((risk) => (
                    <div key={risk}>
                      <div className="flex items-center gap-1.5 mb-1">
                        <span className={`px-1.5 py-0.5 rounded text-xs font-medium ${RISK_META[risk].cls}`}>{RISK_META[risk].label}</span>
                        <span className="text-xs text-text-muted">{toolsByRisk[risk].length} 个</span>
                      </div>
                      <div className="grid grid-cols-1 gap-1">
                        {toolsByRisk[risk].map((tool) => (
                          <label key={tool.name} className="flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-surface-dark cursor-pointer">
                            <input
                              type="checkbox"
                              checked={agentForm.allowedTools.includes(tool.name)}
                              onChange={() => toggleTool(tool.name)}
                              className="w-3.5 h-3.5 rounded accent-primary shrink-0"
                            />
                            <span className="text-xs text-text-primary font-mono">{tool.name}</span>
                            <span className="text-xs text-text-muted truncate flex-1">{tool.description}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="flex gap-2 pt-1">
              <Button size="sm" onClick={submitAgent}>保存智能体</Button>
              <Button size="sm" variant="ghost" onClick={() => { setShowAgentForm(false); setAgentForm({ name: '', description: '', systemPrompt: '', allowedTools: [] }); setShowToolPicker(false) }}>取消</Button>
            </div>
          </div>
        )}

        {customAgents.length === 0 ? (
          <p className="text-xs text-text-muted">暂无自定义智能体，点右上角「新建智能体」创建。</p>
        ) : (
          <div className="space-y-2">
            {customAgents.map((agent) => (
              <div key={agent.id} className="flex items-start gap-3 rounded-xl border border-surface-hairline bg-surface-darkest px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-text-primary">{agent.name}</span>
                    <span className="text-xs text-text-muted">{agent.allowedTools.length > 0 ? `${agent.allowedTools.length} 个授权工具` : '仅只读'}</span>
                  </div>
                  {agent.description && <p className="text-xs text-text-muted mt-0.5">{agent.description}</p>}
                  <p className="text-xs text-text-muted/60 mt-1 line-clamp-2">{agent.systemPrompt}</p>
                </div>
                <button
                  onClick={() => removeAgent(agent.id)}
                  className="p-1.5 text-text-muted hover:text-red-400 hover:bg-danger/10 rounded-lg transition-colors shrink-0"
                  title="删除智能体"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* ··· 工作流 ··· */}
      <Card>
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            <WorkflowIcon className="w-5 h-5 text-primary-light" />
            <span className="font-medium text-text-primary">工作流</span>
            <span className="text-xs text-text-muted">{workflows.length} 个</span>
          </div>
          <Button size="sm" variant="secondary" onClick={() => setShowWorkflowForm((v) => !v)}>
            {showWorkflowForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
            {showWorkflowForm ? '收起' : '新建工作流'}
          </Button>
        </div>
        <p className="text-xs text-text-muted mb-4">把多个工具串成固定流程一键执行；危险步骤仍会被安全护栏拦截，需要你确认。</p>

        {showWorkflowForm && (
          <div className="mb-4 p-3 rounded-xl border border-surface-hairline bg-surface-darkest space-y-2">
            <input
              type="text"
              value={wfForm.name}
              onChange={(e) => setWfForm((f) => ({ ...f, name: e.target.value }))}
              className="input-field text-xs"
              placeholder="名称，如「每日收尾：导出报表 + 生成日报」"
            />
            <input
              type="text"
              value={wfForm.description}
              onChange={(e) => setWfForm((f) => ({ ...f, description: e.target.value }))}
              className="input-field text-xs"
              placeholder="用途说明（可选）"
            />
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium text-text-secondary">步骤（按顺序串行执行）</span>
                <button onClick={addStep} className="flex items-center gap-1 text-xs text-primary-light hover:underline" type="button">
                  <Plus className="w-3 h-3" /> 添加步骤
                </button>
              </div>
              {wfForm.steps.length === 0 ? (
                <p className="text-xs text-text-muted">暂无步骤，点击「添加步骤」。</p>
              ) : (
                <div className="space-y-2">
                  {wfForm.steps.map((step, idx) => (
                    <div key={idx} className="rounded-lg border border-surface-hairline bg-black/[0.03] p-2 space-y-1.5">
                      <div className="flex items-center gap-2">
                        <span className="w-5 h-5 rounded-md bg-surface-dark text-text-muted text-xs flex items-center justify-center shrink-0">{idx + 1}</span>
                        <input
                          type="text"
                          value={step.label}
                          onChange={(e) => updateStep(idx, { label: e.target.value })}
                          className="input-field text-xs flex-1"
                          placeholder="步骤说明，如「导出今日投递 CSV」"
                        />
                        <button onClick={() => removeStep(idx)} className="p-1 text-text-muted hover:text-red-400 rounded transition-colors shrink-0" type="button" title="删除步骤">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <select
                        value={step.tool}
                        onChange={(e) => updateStep(idx, { tool: e.target.value })}
                        className="input-field text-xs w-full"
                      >
                        {(['read', 'write', 'dangerous'] as const).map((risk) => (
                          <optgroup key={risk} label={`${RISK_META[risk].label}工具`}>
                            {toolsByRisk[risk].map((tool) => (
                              <option key={tool.name} value={tool.name}>{tool.name}</option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                      <textarea
                        value={step.args}
                        onChange={(e) => updateStep(idx, { args: e.target.value })}
                        rows={2}
                        className="input-field text-xs leading-relaxed resize-y font-mono"
                        placeholder={'工具入参（JSON），如 {"limit": 50}'}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="flex gap-2 pt-1">
              <Button size="sm" onClick={submitWorkflow}>保存工作流</Button>
              <Button size="sm" variant="ghost" onClick={() => { setShowWorkflowForm(false); setWfForm({ name: '', description: '', steps: [] }) }}>取消</Button>
            </div>
          </div>
        )}

        {workflows.length === 0 ? (
          <p className="text-xs text-text-muted">暂无工作流，点右上角「新建工作流」创建。</p>
        ) : (
          <div className="space-y-2">
            {workflows.map((wf) => {
              const runResult = wfRunResults[wf.id]
              return (
                <div key={wf.id} className="rounded-xl border border-surface-hairline bg-surface-darkest overflow-hidden">
                  <div className="flex items-center gap-3 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-text-primary">{wf.name}</span>
                        <span className="inline-flex items-center gap-1 text-xs text-text-muted">
                          <ListChecks className="w-3 h-3" /> {wf.steps.length} 步
                        </span>
                        {wf.lastRun && (
                          <span className={`text-xs ${wf.lastRun.ok ? 'text-success' : 'text-warning'}`}>
                            上次：{formatTime(wf.lastRun.at)}（{wf.lastRun.summary}）
                          </span>
                        )}
                      </div>
                      {wf.description && <p className="text-xs text-text-muted mt-0.5">{wf.description}</p>}
                      <p className="text-xs text-text-muted/70 mt-1 font-mono truncate">
                        {wf.steps.map((s) => s.tool).join(' → ')}
                      </p>
                    </div>
                    <Button size="sm" variant="secondary" onClick={() => runWorkflow(wf.id)} disabled={runningWorkflow === wf.id}>
                      {runningWorkflow === wf.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                      运行
                    </Button>
                    <button
                      onClick={() => removeWorkflow(wf.id)}
                      className="p-1.5 text-text-muted hover:text-red-400 hover:bg-danger/10 rounded-lg transition-colors shrink-0"
                      title="删除工作流"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {runResult && (
                    <div className="border-t border-surface-hairline px-3 py-2.5">
                      <pre className="text-xs text-text-primary leading-relaxed whitespace-pre-wrap font-sans">{runResult}</pre>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </Card>

      <Toast {...toast} onClose={() => setToast((t) => ({ ...t, visible: false }))} />
    </div>
  )
}
