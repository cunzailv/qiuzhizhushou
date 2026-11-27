import React, { useState, useEffect } from 'react'
import { Card } from '../../components/ui/card'
import { Button } from '../../components/ui/button'
import { Badge } from '../../components/ui/badge'
import { Toast } from '../../components/ui/toast'
import { getAllApplications } from '../../shared/db/application-store'
import { exportApplications, downloadAndMergeJobs, buildDataPackage, downloadDataPackage } from '../../shared/export'
import { getScrapedJobs, aggregateSkillFrequencies, clearScrapedJobs, type ScrapedJob } from '../../shared/db/job-scrape-store'
import type { Application } from '../../shared/types/application'
import { APPLICATION_STATUS_LABELS } from '../../shared/types/application'
import { formatDateShort } from '../../shared/utils/date'
import { Download, FileSpreadsheet, FileText, Filter, Users, Database, Trash2, BarChart3 } from 'lucide-react'

export default function Export() {
  const [applications, setApplications] = useState<Application[]>([])
  const [scrapedJobs, setScrapedJobs] = useState<ScrapedJob[]>([])
  const [filterStatus, setFilterStatus] = useState<string>('all')
  const [format, setFormat] = useState<'csv' | 'xlsx'>('xlsx')
  const [toast, setToast] = useState<{ visible: boolean; message: string; type: 'success' | 'error' | 'warning' | 'info' }>({ visible: false, message: '', type: 'info' })

  useEffect(() => {
    loadData()
  }, [])

  async function loadData() {
    const [apps, scraped] = await Promise.all([getAllApplications(), getScrapedJobs()])
    setApplications(apps)
    setScrapedJobs(scraped)
  }

  const skillFreq = aggregateSkillFrequencies(scrapedJobs)

  function downloadCsv(fileName: string, headers: string[], rows: string[][]) {
    const esc = (v: string) => `"${String(v).replace(/"/g, '""')}"`
    const csv = [headers, ...rows].map((r) => r.map(esc).join(',')).join('\r\n')
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.click()
    URL.revokeObjectURL(url)
  }

  function handleExportScraped() {
    if (scrapedJobs.length === 0) {
      showToast('采集库为空，请先在概览页采集岗位', 'warning')
      return
    }
    const headers = ['采集时间', '岗位名称', '公司名称', '薪资', '工作地点', '经验', '学历', '技能(全部)', '必须技能', '加分技能', '职责', '硬性要求', '标签', '平台', '岗位链接', 'JD全文']
    const rows = scrapedJobs.map((j) => [
      formatDateShort(j.scrapedAt), j.title, j.companyName, j.salary, j.location,
      j.experience, j.education,
      (j.requirements?.skills || []).map((s) => s.skill).join('、'),
      (j.requirements?.skills || []).filter((s) => s.required).map((s) => s.skill).join('、'),
      (j.requirements?.niceToHave || []).join('、'),
      (j.requirements?.responsibilities || []).join('；'),
      (j.requirements?.hardRequirements || []).join('；'),
      (j.tags || []).join('、'), j.platform || '', j.url || '', j.jobDescription || '',
    ])
    downloadCsv(`岗位采集库_${new Date().toISOString().slice(0, 10)}.csv`, headers, rows)
    showToast(`已导出 ${scrapedJobs.length} 个岗位`, 'success')
  }

  function handleExportSkills() {
    if (skillFreq.length === 0) {
      showToast('暂无技能统计，请先采集岗位', 'warning')
      return
    }
    const rows = skillFreq.map((s) => [s.skill, String(s.count), String(s.requiredCount), `${Math.round(s.count / scrapedJobs.length * 100)}%`])
    downloadCsv(`技能需求统计_${new Date().toISOString().slice(0, 10)}.csv`, ['技能', '出现岗位数', '必须项岗位数', '占比'], rows)
    showToast(`已导出 ${skillFreq.length} 项技能统计`, 'success')
  }

  async function handleClearScraped() {
    if (scrapedJobs.length === 0) return
    if (!window.confirm(`确定清空采集库（${scrapedJobs.length} 个岗位）？此操作不可恢复。`)) return
    await clearScrapedJobs()
    setScrapedJobs([])
    showToast('采集库已清空', 'success')
  }

  const filtered = filterStatus === 'all'
    ? applications
    : applications.filter((a) => a.status === filterStatus)

  async function handleExportApps() {
    if (filtered.length === 0) {
      showToast('没有符合条件的记录', 'warning')
      return
    }
    exportApplications({ applications: filtered, format })
    showToast(`已导出 ${filtered.length} 条记录`, 'success')
  }

  async function handleExportDataPackage() {
    try {
      const pkg = await buildDataPackage()
      downloadDataPackage(pkg)
      showToast('全量数据包已导出，可留作备份或跨设备归档', 'success')
    } catch {
      showToast('导出失败，请重试', 'error')
    }
  }

  async function handleExportJobCards() {
    if (applications.length === 0) {
      showToast('没有沟通记录', 'warning')
      return
    }
    const jobs = applications.map((app) => ({
      id: app.jobId,
      title: app.jobTitle,
      companyName: app.companyName,
      companyLogo: app.companyLogo || '',
      salary: app.salary,
      location: app.location,
      experience: app.experience,
      education: app.education,
      tags: app.tags || [],
      jobDescription: app.jobDescription || '',
      bossName: app.bossName,
      bossTitle: app.bossTitle,
      bossOnline: false,
      publishedAt: app.appliedAt,
      url: resolveJobUrl(app),
    }))
    await downloadAndMergeJobs(jobs, `岗位信息汇总_${new Date().toISOString().slice(0, 10)}`)
    showToast('岗位信息导出成功', 'success')
  }

  // 平台岗位链接回退（按平台生成可读链接；未收录平台返回空）
  function resolveJobUrl(app: { platformId?: string; jobId?: string }): string {
    const jobId = app.jobId || ''
    const platformUrlMap: Array<{ id?: string; build: (id: string) => string }> = [
      { id: 'boss', build: (id) => `https://www.zhipin.com/job_detail/${id}.html` },
      { id: 'liepin', build: (id) => `https://www.liepin.com/a/${id}/` },
      { id: '51job', build: (id) => `https://jobs.51job.com/all/${id}.html` },
      { id: 'zhaopin', build: (id) => `https://www.zhaopin.com/jobs/${id}` },
      { id: 'maimai', build: (id) => `https://maimai.cn/job/${id}` },
    ]
    const rule = platformUrlMap.find((r) => r.id === app.platformId)
    return rule ? rule.build(jobId) : ''
  }

  function showToast(message: string, type: 'success' | 'error' | 'warning' | 'info') {
    setToast({ visible: true, message, type })
    setTimeout(() => setToast({ visible: false, message: '', type: 'info' }), 3000)
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-medium gradient-text">数据导出中心</h1>
        <p className="text-sm text-text-muted mt-1">导出沟通记录和岗位信息</p>
      </div>

      {/* Export Options */}
      <div className="grid grid-cols-2 gap-4">
        {/* Export Applications */}
        <Card className="p-6">
          <FileSpreadsheet className="w-10 h-10 text-primary-light mb-4" />
          <h3 className="text-lg font-medium text-text-primary mb-2">导出沟通记录</h3>
          <p className="text-sm text-text-secondary mb-4">
            导出包含状态、匹配分、公司等信息
          </p>

          {/* Filter */}
          <div className="space-y-3 mb-4">
            <label className="text-xs text-text-muted flex items-center gap-1">
              <Filter className="w-3 h-3" /> 按状态筛选
            </label>
            <div className="flex flex-wrap gap-1">
              <button
                onClick={() => setFilterStatus('all')}
                className={`px-2 py-1 text-xs rounded-lg transition-colors ${
                  filterStatus === 'all' ? 'bg-surface-dark text-primary-light' : 'bg-surface-dark text-text-muted'
                }`}
              >
                全部 ({applications.length})
              </button>
              {(Object.entries(APPLICATION_STATUS_LABELS) as [Application['status'], string][]).map(([status, label]) => (
                <button
                  key={status}
                  onClick={() => setFilterStatus(status)}
                  className={`px-2 py-1 text-xs rounded-lg transition-colors ${
                    filterStatus === status ? 'bg-surface-dark text-primary-light' : 'bg-surface-dark text-text-muted'
                  }`}
                >
                  {label} ({applications.filter((a) => a.status === status).length})
                </button>
              ))}
            </div>
          </div>

          {/* Format */}
          <div className="flex gap-2 mb-4">
            <button
              onClick={() => setFormat('xlsx')}
              className={`flex-1 px-3 py-2 text-xs rounded-lg ${
                format === 'xlsx' ? 'bg-surface-dark text-primary-light' : 'bg-surface-darkest text-text-muted'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5 inline mr-1" />
              Excel (.xlsx)
            </button>
            <button
              onClick={() => setFormat('csv')}
              className={`flex-1 px-3 py-2 text-xs rounded-lg ${
                format === 'csv' ? 'bg-surface-dark text-primary-light' : 'bg-surface-darkest text-text-muted'
              }`}
            >
              <FileText className="w-3.5 h-3.5 inline mr-1" />
              CSV
            </button>
          </div>

          <div className="text-xs text-text-muted mb-4">
            共 {filtered.length} 条记录
          </div>

          <Button className="w-full" onClick={handleExportApps}>
            <Download className="w-4 h-4" />
            导出沟通记录
          </Button>
        </Card>

        {/* Export Job Cards */}
        <Card className="p-6">
          <Users className="w-10 h-10 text-success mb-4" />
          <h3 className="text-lg font-medium text-text-primary mb-2">批量下载岗位信息</h3>
          <p className="text-sm text-text-secondary mb-4">
            合并所有沟通过的公司岗位信息到一个Excel文件
          </p>

          <div className="space-y-2 text-xs text-text-muted mb-4">
            <div className="flex justify-between">
              <span>包含公司</span>
              <span>{new Set(applications.map((a) => a.companyName)).size} 家</span>
            </div>
            <div className="flex justify-between">
              <span>包含岗位</span>
              <span>{applications.length} 个</span>
            </div>
            <div className="flex justify-between">
              <span>最近投递</span>
              <span>{formatDateShort(applications[0]?.appliedAt || '-')}</span>
            </div>
          </div>

          <Button className="w-full" variant="secondary" onClick={handleExportJobCards}>
            <Download className="w-4 h-4" />
            批量下载岗位信息
          </Button>
        </Card>
      </div>

      {/* 全量数据包（JSON 完整备份） */}
      <Card className="p-6">
        <div className="flex items-center gap-2 mb-2">
          <BarChart3 className="w-5 h-5 text-success" />
          <h3 className="text-lg font-medium text-text-primary">全量数据包（JSON 完整备份）</h3>
        </div>
        <p className="text-sm text-text-secondary mb-4">
          导出一个包含投递记录、AI 用量、匹配分析、黑名单、审计日志、简历、经验记忆等全量数据的 JSON 文件，
          可作为完整备份或跨设备留底。相比上面仅覆盖投递记录的 CSV/XLSX，这里包含所有数据表。
        </p>
        <Button className="w-full" variant="secondary" onClick={handleExportDataPackage}>
          <Download className="w-4 h-4" />
          导出全量数据包（JSON）
        </Button>
      </Card>

      {/* Preview Table */}
      {filtered.length > 0 && (
        <Card className="p-5">
          <h3 className="text-sm font-medium text-text-primary mb-3">
            预览 ({filtered.length} 条)
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-text-muted border-b border-surface-hairline">
                  <th className="text-left py-2 pr-4">岗位</th>
                  <th className="text-left py-2 pr-4">公司</th>
                  <th className="text-left py-2 pr-4">职位描述</th>
                  <th className="text-left py-2 pr-4">薪资</th>
                  <th className="text-left py-2 pr-4">状态</th>
                  <th className="text-left py-2 pr-4">匹配分</th>
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, 20).map((app) => (
                  <tr key={app.id} className="border-b border-surface-hairline">
                    <td className="py-2 pr-4 text-text-primary">{app.jobTitle}</td>
                    <td className="py-2 pr-4 text-text-secondary">{app.companyName}</td>
                    <td className="py-2 pr-4 text-text-secondary max-w-[220px] truncate" title={app.jobDescription || ''}>
                      {app.jobDescription
                        ? app.jobDescription.length > 40
                          ? `${app.jobDescription.slice(0, 40)}…`
                          : app.jobDescription
                        : '—'}
                    </td>
                    <td className="py-2 pr-4 text-text-secondary">{app.salary}</td>
                    <td className="py-2 pr-4">
                      <Badge>{APPLICATION_STATUS_LABELS[app.status]}</Badge>
                    </td>
                    <td className="py-2 pr-4 text-text-secondary">
                      {app.matchScore === null ? '未评分' : `${app.matchScore}分`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* 岗位采集库（只采集不投递） */}
      <Card className="p-6">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <Database className="w-5 h-5 text-primary-light" />
            <h3 className="text-lg font-medium text-text-primary">岗位采集库（只采集不投递）</h3>
            <Badge>{scrapedJobs.length} 个岗位</Badge>
          </div>
          {scrapedJobs.length > 0 && (
            <button onClick={handleClearScraped} className="flex items-center gap-1 px-2 py-1 text-xs rounded-lg text-text-muted hover:text-red-400 transition-colors">
              <Trash2 className="w-3.5 h-3.5" /> 清空
            </button>
          )}
        </div>
        <p className="text-sm text-text-secondary mb-4">
          在概览页点「只采集岗位」抓取的岗位（含 JD 技能）。这些岗位没有投递、不占每日额度，仅用于分析市场需求。
        </p>

        {scrapedJobs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-surface-hairline p-6 text-center text-sm text-text-muted">
            采集库为空。到插件概览页点「只采集岗位（不投递）」开始抓取。
          </div>
        ) : (
          <>
            {/* 技能需求 Top 榜 */}
            {skillFreq.length > 0 && (
              <div className="mb-5">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-sm font-medium text-text-secondary">技能需求 Top（出现于多少个岗位）</h4>
                  <button onClick={handleExportSkills} className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-lg bg-surface-dark text-text-muted hover:text-text-primary transition-colors">
                    <Download className="w-3.5 h-3.5" /> 导出技能统计
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {skillFreq.slice(0, 30).map((s) => (
                    <span key={s.skill} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-surface-dark text-xs">
                      <span className="text-text-primary">{s.skill}</span>
                      <span className="text-primary-light">{s.count}</span>
                      {s.requiredCount > 0 && <span className="text-text-muted" title="作为必须项的岗位数">必{s.requiredCount}</span>}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="flex gap-2 mb-4">
              <button onClick={handleExportScraped} className="flex items-center gap-1.5 px-3 py-2 text-xs rounded-lg bg-surface-dark text-primary-light hover:opacity-90 transition-opacity">
                <Download className="w-3.5 h-3.5" /> 导出全部岗位 CSV（含技能）
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-text-muted border-b border-surface-hairline">
                    <th className="text-left py-2 pr-4">岗位</th>
                    <th className="text-left py-2 pr-4">公司</th>
                    <th className="text-left py-2 pr-4">技能</th>
                    <th className="text-left py-2 pr-4">薪资</th>
                    <th className="text-left py-2 pr-4">地点</th>
                  </tr>
                </thead>
                <tbody>
                  {scrapedJobs.slice(0, 30).map((j) => (
                    <tr key={`${j.platform}:${j.id}`} className="border-b border-surface-hairline">
                      <td className="py-2 pr-4 text-text-primary">{j.title}</td>
                      <td className="py-2 pr-4 text-text-secondary">{j.companyName}</td>
                      <td className="py-2 pr-4 text-text-secondary max-w-[240px] truncate" title={(j.requirements?.skills || []).map((s) => s.skill).join('、')}>
                        {(j.requirements?.skills || []).map((s) => s.skill).join('、') || '—'}
                      </td>
                      <td className="py-2 pr-4 text-text-secondary">{j.salary}</td>
                      <td className="py-2 pr-4 text-text-secondary">{j.location}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {scrapedJobs.length > 30 && <p className="text-xs text-text-muted mt-2">表格只预览前 30 条（与采集数量无关）；导出 CSV 含全部 {scrapedJobs.length} 条。</p>}
            </div>
          </>
        )}
      </Card>

      <Toast {...toast} onClose={() => setToast({ ...toast, visible: false })} />
    </div>
  )
}
