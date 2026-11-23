/**
 * 面试答题助手页面（按公司隔离）。
 *
 * 面向「面试交流中快速组织回答 / 填在线收集表的开放题」场景：
 *  - 顶部选择「当前公司」：预置题库公司 + 用户自建公司，题目/录入/历史全部按公司隔离；
 *  - 预置问卷：只显示当前公司的问卷，展开逐题、看参考答案、AI 按真实简历重生成；
 *  - 自由录入：粘贴任意题目或 JD，归入当前公司，AI 生成/润色回答；
 *  - 历史记录：按公司分组折叠，每家公司互不混在一起。
 *
 * 设计原则：不编造经历（AI prompt 锁简历事实）、离线可用（预置参考答案兜底）、
 * 基本信息类（姓名/手机/薪资/到岗/简历）不代填，只提示由本人填写。
 */
import React, { useEffect, useMemo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Card, CardContent } from '../../components/ui/card'
import { Button } from '../../components/ui/button'
import { Badge } from '../../components/ui/badge'
import { Toast } from '../../components/ui/toast'
import { Disclosure } from '../../components/ui/disclosure'
import {
  BookOpen,
  Bot,
  Building2,
  ChevronDown,
  ClipboardCopy,
  Copy,
  FileText,
  Lightbulb,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  WandSparkles,
} from 'lucide-react'
import {
  PRESET_BANKS,
  type PresetBank,
  type PresetQuestion,
} from '../../shared/data/interview-presets'
import { generateInterviewAnswer } from '../../shared/ai/interview-answer'
import {
  companyIdFromName,
  deleteAnswersBySource,
  deleteInterviewAnswer,
  deleteInterviewCompany,
  getActiveCompanyId,
  groupAnswersBySource,
  paginate,
  listInterviewAnswers,
  listInterviewCompanies,
  saveInterviewAnswer,
  saveInterviewCompany,
  setActiveCompanyId,
  type AnswerGroup,
  type InterviewAnswerRecord,
  type InterviewCompany,
} from '../../shared/db/interview-answer-store'

type ToastState = { visible: boolean; message: string; type: 'success' | 'error' | 'warning' | 'info' }

const TYPE_LABEL: Record<string, string> = {
  text: '简答',
  choice: '选择',
  date: '日期',
  number: '数字',
  file: '上传',
  info: '基本信息',
}

/** 基本信息题不调用 AI（承诺性信息须本人填写），只给提示 */
function isInfoLike(q: PresetQuestion): boolean {
  return q.type === 'info' || q.type === 'date' || q.type === 'number' || q.type === 'file'
}

interface CompanyOption {
  id: string
  name: string
  bank?: PresetBank
  custom?: InterviewCompany
}

export default function Interview() {
  const [answers, setAnswers] = useState<InterviewAnswerRecord[]>([])
  const [companies, setCompanies] = useState<InterviewCompany[]>([])
  const [activeId, setActiveId] = useState('')
  const [newCompany, setNewCompany] = useState('')
  /** 已展开的题号集合：支持多题同时展开、各自收缩 */
  const [openNos, setOpenNos] = useState<string[]>([])
  const [draftByKey, setDraftByKey] = useState<Record<string, string>>({})
  const [busyKey, setBusyKey] = useState<string>('')
  const [freeQuestion, setFreeQuestion] = useState('')
  const [freeAnswer, setFreeAnswer] = useState('')
  const [freeDraft, setFreeDraft] = useState('')
  const [freeMode, setFreeMode] = useState<'generate' | 'polish'>('generate')
  const [freeBusy, setFreeBusy] = useState(false)
  // 历史列表呈现：flat=全部平铺 / company=按公司二级分组
  const [historyView, setHistoryView] = useState<'flat' | 'company'>('company')
  const [pageSize, setPageSize] = useState(5)
  const [page, setPage] = useState(1)
  const [toast, setToast] = useState<ToastState>({ visible: false, message: '', type: 'info' })

  useEffect(() => {
    Promise.all([
      listInterviewAnswers(),
      listInterviewCompanies(),
      getActiveCompanyId(),
    ])
      .then(([a, c, active]) => {
        setAnswers(a)
        setCompanies(c)
        setActiveId(active || '')
      })
      .catch(() => {})
  }, [])

  const showToast = (message: string, type: ToastState['type']) =>
    setToast({ visible: true, message, type })

  const groups = useMemo(() => groupAnswersBySource(answers), [answers])
  const countBySource = useMemo(() => {
    const map = new Map<string, number>()
    for (const g of groups) map.set(g.source, g.answers.length)
    return map
  }, [groups])

  // 历史分页：flat 按记录分页，company 按公司分组分页；pageSize=0 表示全部显示
  const flatPage = useMemo(() => paginate(answers, page, pageSize), [answers, page, pageSize])
  const companyPage = useMemo(() => paginate(groups, page, pageSize), [groups, page, pageSize])
  const activePage = historyView === 'flat' ? flatPage : companyPage

  // 切换视图 / 每页条数后当前页可能越界，夹回合法范围（paginate 已夹，这里同步 state 供显示）
  useEffect(() => {
    setPage((p) => (p === activePage.page ? p : activePage.page))
  }, [activePage.page])

  // 公司候选 = 预置题库公司 + 自建公司 + 历史里出现过的来源（都不隐藏）
  const companyOptions = useMemo(() => {
    const map = new Map<string, CompanyOption>()
    for (const b of PRESET_BANKS) {
      map.set(b.source, { id: b.source, name: b.company || b.source, bank: b })
    }
    for (const c of companies) {
      if (!map.has(c.id)) map.set(c.id, { id: c.id, name: c.name, custom: c })
      else if (c.presetBankId && map.get(c.id)?.bank?.id === c.presetBankId) {
        const cur = map.get(c.id)!
        map.set(c.id, { ...cur, custom: c })
      }
    }
    for (const g of groups) {
      if (!map.has(g.source)) map.set(g.source, { id: g.source, name: g.source })
    }
    return Array.from(map.values())
  }, [companies, groups])

  // 确保当前公司始终有效（异步加载完成后再校正一次）
  useEffect(() => {
    if (companyOptions.length === 0) return
    if (!companyOptions.some((c) => c.id === activeId)) {
      const first = companyOptions[0].id
      setActiveId(first)
      void setActiveCompanyId(first)
    }
  }, [companyOptions, activeId])

  const active = companyOptions.find((c) => c.id === activeId) || companyOptions[0]
  const activeSource = active?.id || ''
  const bank = active?.bank

  const keyOf = (source: string, no: string) => `${source}::${no}`

  const getSaved = (no: string, source: string) =>
    answers.find((a) => a.questionNo === no && a.source === source)

  const currentAnswer = (q: PresetQuestion) =>
    draftByKey[keyOf(activeSource, q.no)] ?? getSaved(q.no, activeSource)?.answer ?? q.referenceAnswer

  const handleSelectCompany = (id: string) => {
    setActiveId(id)
    setOpenNos([])
    setFreeAnswer('')
    void setActiveCompanyId(id)
  }

  const handleAddCompany = async () => {
    const name = companyIdFromName(newCompany)
    if (!name) {
      showToast('请输入公司名称', 'warning')
      return
    }
    if (companyOptions.some((c) => c.id === name)) {
      showToast('该公司已存在，直接点选即可', 'warning')
      return
    }
    const next = await saveInterviewCompany(name)
    setCompanies(next)
    setNewCompany('')
    setActiveId(name)
    setOpenNos([])
    void setActiveCompanyId(name)
    showToast(`已新增公司「${name}」`, 'success')
  }

  const handleDeleteCompany = async (option: CompanyOption) => {
    if (!option.custom) return
    const removedAnswers = await deleteAnswersBySource(option.id)
    setAnswers(removedAnswers)
    const next = await deleteInterviewCompany(option.id)
    setCompanies(next)
    if (activeId === option.id) {
      const fallback = companyOptions.find((c) => c.id !== option.id)
      const nextId = fallback?.id || ''
      setActiveId(nextId)
      void setActiveCompanyId(nextId)
    }
    setOpenNos([])
    showToast(`已删除「${option.name}」及其答题记录`, 'success')
  }

  /** 为预置题生成/润色回答 */
  const handleGenerate = async (q: PresetQuestion, mode: 'generate' | 'polish') => {
    if (isInfoLike(q)) {
      showToast('这类基本信息请本人填写，AI 不代填', 'warning')
      return
    }
    if (!bank) return
    const k = keyOf(activeSource, q.no)
    setBusyKey(k)
    try {
      const draft =
        mode === 'polish' ? draftByKey[k] || getSaved(q.no, activeSource)?.answer || '' : undefined
      const result = await generateInterviewAnswer({
        question: q.title,
        hints: q.hints,
        company: bank.company,
        jobTitle: bank.jobTitle,
        mode,
        draft,
      })
      if (result.answer) {
        setDraftByKey((prev) => ({ ...prev, [k]: result.answer }))
        setAnswers(
          await saveInterviewAnswer({
            questionNo: q.no,
            question: q.title,
            questionType: q.type === 'choice' ? 'choice' : 'text',
            source: activeSource,
            answer: result.answer,
            origin: 'ai',
          }),
        )
        showToast('回答已生成并保存到当前公司', 'success')
      } else {
        showToast(`AI 未配置或调用失败（${result.error || '未知'}），已保留预置参考答案`, 'warning')
      }
    } catch (err) {
      showToast(`生成失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setBusyKey('')
    }
  }

  /** 保存预置题当前文本为手填答案 */
  const handleSavePreset = async (q: PresetQuestion) => {
    const k = keyOf(activeSource, q.no)
    const text = draftByKey[k] ?? getSaved(q.no, activeSource)?.answer ?? ''
    if (!text.trim()) {
      showToast('回答为空，无需保存', 'warning')
      return
    }
    setAnswers(
      await saveInterviewAnswer({
        questionNo: q.no,
        question: q.title,
        questionType: q.type === 'choice' ? 'choice' : 'text',
        source: activeSource,
        answer: text,
        origin: 'manual',
      }),
    )
    showToast('已保存到当前公司', 'success')
  }

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      showToast('已复制，可直接粘贴到收集表', 'success')
    } catch {
      showToast('复制失败，请手动选中文本复制', 'error')
    }
  }

  const handleFreeGenerate = async () => {
    if (!freeQuestion.trim()) {
      showToast('请先粘贴题目或 JD 内容', 'warning')
      return
    }
    if (freeMode === 'polish' && !freeDraft.trim()) {
      showToast('润色模式需要先填入草稿', 'warning')
      return
    }
    setFreeBusy(true)
    try {
      const result = await generateInterviewAnswer({
        question: freeQuestion.trim(),
        company: active?.name,
        mode: freeMode,
        draft: freeDraft,
      })
      if (result.answer) {
        setFreeAnswer(result.answer)
        setAnswers(
          await saveInterviewAnswer({
            questionNo: `free_${Date.now()}`,
            question: freeQuestion.trim().slice(0, 120),
            questionType: 'text',
            source: activeSource,
            answer: result.answer,
            origin: 'ai',
          }),
        )
        showToast('回答已生成并保存到当前公司', 'success')
      } else {
        showToast(`AI 未配置或调用失败（${result.error || '未知'}）`, 'warning')
      }
    } catch (err) {
      showToast(`生成失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setFreeBusy(false)
    }
  }

  const handleDelete = async (id: string) => {
    const next = await deleteInterviewAnswer(id)
    setAnswers(next)
    showToast('已删除该条记录', 'success')
  }

  return (
    <div className="p-4 space-y-4 text-text-primary">
      <div className="flex items-start gap-2">
        <div className="p-1.5 rounded-lg bg-accent/10 text-accent mt-0.5">
          <BookOpen className="w-4 h-4" />
        </div>
        <div className="flex-1">
          <h2 className="text-lg font-medium gradient-text">面试答题助手</h2>
          <p className="text-xs text-text-muted mt-1 leading-relaxed">
            先选公司，再答题 —— 问卷、录入与历史按公司隔离，互不混在一起。AI 只依据你的真实简历作答，不编造经历。
          </p>
        </div>
      </div>

      {/* ===== 公司选择 ===== */}
      <Card>
        <div className="flex items-center gap-2 mb-2.5">
          <Building2 className="w-4 h-4 text-accent" />
          <h3 className="text-sm font-medium">当前公司</h3>
          <Badge variant="default">{companyOptions.length} 家</Badge>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {companyOptions.map((c) => {
            const selected = c.id === activeSource
            return (
              <span
                key={c.id}
                className={`inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-lg text-xs border transition-colors ${
                  selected
                    ? 'bg-accent/10 text-accent border-accent/40'
                    : 'border-surface-hairline text-text-secondary hover:bg-surface-dark'
                }`}
              >
                <button type="button" onClick={() => handleSelectCompany(c.id)} className="flex items-center gap-1">
                  {c.name}
                  {c.bank && <Badge variant="info">题库</Badge>}
                  {(countBySource.get(c.id) || 0) > 0 && (
                    <span className="text-[10px] text-text-muted">·{countBySource.get(c.id)}</span>
                  )}
                </button>
                {c.custom && (
                  <button
                    type="button"
                    title="删除该公司及其答题记录"
                    onClick={() => handleDeleteCompany(c)}
                    className="p-0.5 rounded hover:bg-danger/10 text-text-muted hover:text-danger"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </span>
            )
          })}
        </div>
        <div className="flex gap-2 mt-3">
          <input
            className="input-field flex-1 text-sm"
            placeholder="新增公司（如：雷特科技）"
            value={newCompany}
            onChange={(e) => setNewCompany(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleAddCompany()
            }}
          />
          <Button size="sm" onClick={() => void handleAddCompany()}>
            <Plus className="w-3.5 h-3.5" />
            新增公司
          </Button>
        </div>
        <p className="text-[11px] text-text-muted mt-2">
          自建公司没有预置问卷，可直接在下方「自由录入」粘贴题目；记录只归到当前公司。
        </p>
      </Card>

      {/* ===== 当前公司的预置问卷 ===== */}
      {bank ? (
        <>
          <Card>
            <div className="flex items-start gap-2">
              <div className="flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-medium">{bank.label}</h3>
                  <Badge variant="info">共 {bank.questions.length} 题</Badge>
                  <Badge variant="success">真实案例</Badge>
                </div>
                <p className="text-xs text-text-muted mt-1.5 leading-relaxed">{bank.companyBrief}</p>
                <p className="text-xs text-text-secondary mt-1.5 leading-relaxed">
                  <span className="font-medium">HR 说明：</span>{bank.hrNote}
                </p>
                <div className="flex gap-3 mt-2">
                  <a href={bank.formUrl} target="_blank" rel="noreferrer" className="text-xs text-accent hover:underline">
                    打开收集表 ↗
                  </a>
                  <a href={bank.introUrl} target="_blank" rel="noreferrer" className="text-xs text-accent hover:underline">
                    公司简介 ↗
                  </a>
                </div>
              </div>
            </div>
          </Card>

          {/* 展开 / 收起控制条 */}
          <div className="flex items-center justify-between gap-2 px-0.5">
            <span className="text-[11px] text-text-muted">
              已展开 {openNos.length} / {bank.questions.length} 题
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className="px-2 py-1 rounded-lg text-[11px] border border-surface-hairline text-text-secondary hover:bg-surface-dark transition-colors"
                onClick={() => setOpenNos(bank.questions.map((q) => q.no))}
              >
                全部展开
              </button>
              <button
                type="button"
                className="px-2 py-1 rounded-lg text-[11px] border border-surface-hairline text-text-secondary hover:bg-surface-dark transition-colors"
                onClick={() => setOpenNos([])}
                disabled={openNos.length === 0}
              >
                全部收起
              </button>
            </div>
          </div>

          <div className="space-y-2">
            {bank.questions.map((q) => {
              const k = keyOf(activeSource, q.no)
              const isOpen = openNos.includes(q.no)
              const answer = currentAnswer(q)
              const busy = busyKey === k
              const saved = getSaved(q.no, activeSource)
              const infoLike = isInfoLike(q)
              return (
                <div key={q.no} className="border border-surface-hairline rounded-xl bg-surface-darkest overflow-hidden">
                  <button
                    className="w-full flex items-start gap-2.5 px-3.5 py-3 text-left hover:bg-surface-dark transition-colors"
                    onClick={() =>
                      setOpenNos((prev) =>
                        prev.includes(q.no) ? prev.filter((n) => n !== q.no) : [...prev, q.no],
                      )
                    }
                  >
                    <span className="shrink-0 w-6 h-6 rounded-md bg-surface-medium text-text-secondary flex items-center justify-center text-xs font-medium">
                      {q.no.replace('q', '')}
                    </span>
                    <span className="flex-1 text-sm leading-snug line-clamp-2">{q.title}</span>
                    <span className="shrink-0 flex items-center gap-1 mt-0.5">
                      <Badge variant={q.required ? 'danger' : 'default'}>{TYPE_LABEL[q.type] || '题目'}</Badge>
                      {saved && <Badge variant="success">已存</Badge>}
                      <ChevronDown
                        className={`w-3.5 h-3.5 text-text-muted transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
                      />
                    </span>
                  </button>

                  {isOpen && (
                    <div className="px-3.5 pb-3.5 space-y-3 border-t border-surface-hairline pt-3">
                      {q.hints && (
                        <p className="text-xs text-text-muted whitespace-pre-line leading-relaxed">{q.hints}</p>
                      )}

                      {q.options?.length ? (
                        <div className="flex flex-wrap gap-2">
                          {q.options.map((opt) => (
                            <span key={opt} className="text-xs px-2.5 py-1 rounded-lg border border-surface-hairline text-text-secondary">
                              ○ {opt}
                            </span>
                          ))}
                        </div>
                      ) : null}

                      {infoLike ? (
                        <div className="flex items-start gap-2 rounded-lg bg-warning/10 border border-warning/20 p-3">
                          <Lightbulb className="w-4 h-4 text-warning shrink-0 mt-0.5" />
                          <p className="text-xs text-text-secondary leading-relaxed">{q.referenceAnswer}</p>
                        </div>
                      ) : (
                        <>
                          <div className="rounded-lg bg-surface-dark border border-surface-hairline p-3">
                            <div className="flex items-center gap-1.5 mb-2">
                              <span className="text-[11px] font-medium text-text-muted uppercase tracking-wide">
                                {saved?.origin === 'ai' ? 'AI 生成回答' : '参考答案 / 草稿'}
                              </span>
                              {saved?.origin === 'ai' && <Badge variant="info">AI</Badge>}
                            </div>
                            <div className="text-sm leading-relaxed prose prose-sm prose-neutral max-w-none [&>p]:my-1.5 [&>ul]:my-1.5 [&>ol]:my-1.5">
                              <ReactMarkdown remarkPlugins={[remarkGfm]}>{answer}</ReactMarkdown>
                            </div>
                          </div>

                          <textarea
                            className="input-field w-full min-h-[88px] text-sm"
                            placeholder="可在此直接修改回答，或作为润色草稿…"
                            value={draftByKey[k] ?? saved?.answer ?? ''}
                            onChange={(e) => setDraftByKey((prev) => ({ ...prev, [k]: e.target.value }))}
                          />

                          <div className="flex flex-wrap items-center gap-2">
                            <Button size="sm" loading={busy} onClick={() => handleGenerate(q, 'generate')} disabled={busy}>
                              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                              AI 生成回答
                            </Button>
                            <Button size="sm" variant="secondary" disabled={busy} onClick={() => handleGenerate(q, 'polish')}>
                              <WandSparkles className="w-3.5 h-3.5" />
                              润色草稿
                            </Button>
                            <Button size="sm" variant="secondary" onClick={() => handleCopy(answer)}>
                              <Copy className="w-3.5 h-3.5" />
                              复制
                            </Button>
                            <Button size="sm" variant="secondary" onClick={() => handleSavePreset(q)}>
                              <Save className="w-3.5 h-3.5" />
                              保存
                            </Button>
                            {(draftByKey[k] || saved) && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setDraftByKey((prev) => {
                                    const next = { ...prev }
                                    delete next[k]
                                    return next
                                  })
                                  showToast('已恢复为参考答案', 'info')
                                }}
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                还原
                              </Button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </>
      ) : (
        <Card>
          <div className="flex items-start gap-2">
            <Lightbulb className="w-4 h-4 text-warning shrink-0 mt-0.5" />
            <p className="text-xs text-text-secondary leading-relaxed">
              「{active?.name || '当前公司'}」没有预置问卷。可直接在下方「自由录入」粘贴该公司面试题或 JD，AI 会按你的真实简历生成回答，并只归档到这家公司。
            </p>
          </div>
        </Card>
      )}

      {/* ===== 自由录入（归属当前公司） ===== */}
      <Card>
        <div className="flex items-center gap-2 mb-3">
          <FileText className="w-4 h-4 text-accent" />
          <h3 className="text-sm font-medium">自由录入</h3>
          <Badge variant="default">归入 · {active?.name || '未选择公司'}</Badge>
        </div>
        <CardContent className="space-y-3">
          <textarea
            className="input-field w-full min-h-[80px] text-sm"
            placeholder="粘贴面试题、HR 消息或岗位 JD 片段…"
            value={freeQuestion}
            onChange={(e) => setFreeQuestion(e.target.value)}
          />
          <div className="flex gap-2">
            <button
              className={`px-2.5 py-1 rounded-lg text-xs border transition-colors ${
                freeMode === 'generate'
                  ? 'bg-accent/10 text-accent border-accent/30'
                  : 'border-surface-hairline text-text-muted'
              }`}
              onClick={() => setFreeMode('generate')}
            >
              从零生成
            </button>
            <button
              className={`px-2.5 py-1 rounded-lg text-xs border transition-colors ${
                freeMode === 'polish'
                  ? 'bg-accent/10 text-accent border-accent/30'
                  : 'border-surface-hairline text-text-muted'
              }`}
              onClick={() => setFreeMode('polish')}
            >
              润色草稿
            </button>
          </div>
          {freeMode === 'polish' && (
            <textarea
              className="input-field w-full min-h-[72px] text-sm"
              placeholder="粘贴你已写好的草稿，AI 在此基础上润色…"
              value={freeDraft}
              onChange={(e) => setFreeDraft(e.target.value)}
            />
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" loading={freeBusy} onClick={() => void handleFreeGenerate()} disabled={freeBusy}>
              {freeBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bot className="w-3.5 h-3.5" />}
              生成回答
            </Button>
            {freeAnswer && (
              <Button size="sm" variant="secondary" onClick={() => handleCopy(freeAnswer)}>
                <ClipboardCopy className="w-3.5 h-3.5" />
                复制回答
              </Button>
            )}
          </div>
          {freeAnswer && (
            <div className="rounded-lg bg-surface-dark border border-surface-hairline p-3 text-sm leading-relaxed prose prose-sm prose-neutral max-w-none [&>p]:my-1.5 [&>ul]:my-1.5 [&>ol]:my-1.5">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{freeAnswer}</ReactMarkdown>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ===== 历史记录：全部平铺 / 按公司二级 / 分页 ===== */}
      <Disclosure
        label="历史回答"
        hint={`${answers.length} 条 · ${groups.length} 家公司`}
        defaultOpen={false}
      >
        <div className="space-y-3">
          {/* 呈现控制：视图切换 + 每页条数 */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-surface-hairline pb-2.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className={`px-2 py-1 rounded-lg text-[11px] border transition-colors ${
                  historyView === 'flat'
                    ? 'bg-accent/10 text-accent border-accent/40'
                    : 'border-surface-hairline text-text-muted hover:bg-surface-dark'
                }`}
                onClick={() => { setHistoryView('flat'); setPage(1) }}
              >
                全部显示
              </button>
              <button
                type="button"
                className={`px-2 py-1 rounded-lg text-[11px] border transition-colors ${
                  historyView === 'company'
                    ? 'bg-accent/10 text-accent border-accent/40'
                    : 'border-surface-hairline text-text-muted hover:bg-surface-dark'
                }`}
                onClick={() => { setHistoryView('company'); setPage(1) }}
              >
                按公司分组
              </button>
            </div>
            <div className="flex items-center gap-1">
              <span className="text-[11px] text-text-muted mr-0.5">每页</span>
              {[0, 5, 10, 20].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={`px-1.5 py-0.5 rounded text-[11px] border transition-colors ${
                    pageSize === n
                      ? 'bg-accent/10 text-accent border-accent/40'
                      : 'border-surface-hairline text-text-muted hover:bg-surface-dark'
                  }`}
                  onClick={() => { setPageSize(n); setPage(1) }}
                >
                  {n === 0 ? '全部' : n}
                </button>
              ))}
            </div>
          </div>

          {activePage.total === 0 ? (
            <p className="text-xs text-text-muted py-2">还没有保存的回答。生成或手动保存后会归档在这里。</p>
          ) : (
            <>
              {/* 单条记录卡片（两种视图共用） */}
              {(() => {
                const renderAnswer = (a: InterviewAnswerRecord) => (
                  <div key={a.id} className="border border-surface-hairline rounded-lg p-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium truncate">{a.question}</p>
                        <div className="flex gap-1.5 mt-1 flex-wrap">
                          {historyView === 'flat' && (
                            <Badge variant="default">{a.source || '未分类'}</Badge>
                          )}
                          <Badge variant={a.origin === 'ai' ? 'info' : 'default'}>
                            {a.origin === 'ai' ? 'AI' : a.origin === 'preset' ? '参考' : '手填'}
                          </Badge>
                          <span className="text-[11px] text-text-muted">{new Date(a.updatedAt).toLocaleString('zh-CN')}</span>
                        </div>
                      </div>
                      <div className="flex gap-1 shrink-0">
                        <button className="p-1 rounded hover:bg-surface-dark text-text-muted" title="复制" onClick={() => handleCopy(a.answer)}>
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        <button className="p-1 rounded hover:bg-surface-dark text-danger" title="删除" onClick={() => void handleDelete(a.id)}>
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-text-secondary mt-2 line-clamp-3 whitespace-pre-line">{a.answer}</p>
                  </div>
                )

                return historyView === 'flat' ? (
                  <div className="space-y-2">
                    {(flatPage.items as InterviewAnswerRecord[]).map(renderAnswer)}
                  </div>
                ) : (
                  <div className="space-y-2">
                    {(companyPage.items as AnswerGroup[]).map((g) => (
                      <Disclosure
                        key={g.source}
                        label={g.source}
                        hint={`${g.answers.length} 条${g.source === activeSource ? ' · 当前' : ''}`}
                        defaultOpen={g.source === activeSource}
                        className={g.source === activeSource ? 'border-accent/40' : ''}
                      >
                        <div className="space-y-2">{g.answers.map(renderAnswer)}</div>
                      </Disclosure>
                    ))}
                  </div>
                )
              })()}

              {/* 分页翻页控件 */}
              {activePage.totalPages > 1 && (
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-text-muted">
                    第 {activePage.page} / {activePage.totalPages} 页 · 共 {activePage.total} {
                      historyView === 'flat' ? '条' : '家公司'
                    }
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      className="px-2 py-1 rounded-lg text-[11px] border border-surface-hairline text-text-secondary disabled:opacity-40 hover:bg-surface-dark"
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      disabled={activePage.page <= 1}
                    >
                      上一页
                    </button>
                    <button
                      type="button"
                      className="px-2 py-1 rounded-lg text-[11px] border border-surface-hairline text-text-secondary disabled:opacity-40 hover:bg-surface-dark"
                      onClick={() => setPage((p) => Math.min(activePage.totalPages, p + 1))}
                      disabled={activePage.page >= activePage.totalPages}
                    >
                      下一页
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </Disclosure>

      <Toast
        visible={toast.visible}
        message={toast.message}
        type={toast.type}
        onClose={() => setToast((t) => ({ ...t, visible: false }))}
      />
    </div>
  )
}
