/**
 * AI 策略评测集：把投递推决策里最容易回归的规则固化为 golden case。
 * 与 tests/ 下的代码回归测试不同，这里评的是「Agent 决策是否正确」。
 */
import type { Resume } from '../types/resume'
import { DEFAULT_CANDIDATE_PREFERENCES } from '../types/candidate-profile'
import type { JobCard } from '../types/job'
import { evaluateAlignmentGate } from './alignment-gate'
import { resolveMustAchieveMatchThreshold } from './must-achieve'
import { hasUnresolvedCareerConfig } from './job-filter'
import { auditResume } from './resume-agent'
import { ALIGNMENT_GATE_BLOCK_MARK } from './alignment-gate'
import { isRecyclableTask } from './queue-store'

export interface EvalCaseResult {
  id: string
  group: string
  name: string
  passed: boolean
  detail: string
}

export interface EvalReport {
  total: number
  passed: number
  failed: number
  results: EvalCaseResult[]
  runAt: string
}

interface EvalCase {
  id: string
  group: string
  name: string
  check: () => { passed: boolean; detail: string }
}

type GateJob = Pick<JobCard, 'title' | 'companyName' | 'salary' | 'jobDescription' | 'matchingText' | 'tags'>

function gateJob(over: Partial<GateJob> = {}): GateJob {
  return {
    title: 'PHP后端开发工程师',
    companyName: '某某科技',
    salary: '20-30K',
    jobDescription: '',
    matchingText: '',
    tags: [],
    ...over,
  }
}

function resumeData(over: Partial<Resume['structuredData']> = {}): Resume['structuredData'] {
  return {
    name: '张三',
    phone: '13800138000',
    email: 'zhang@example.com',
    city: '深圳',
    yearsOfExperience: 5,
    education: [{ school: 'XX大学', degree: '本科', major: '计算机', startDate: '2016-09', endDate: '2020-06' }],
    workExperience: [{ company: '某某科技', position: 'PHP后端开发工程师', startDate: '2020-07', endDate: '', description: '负责订单系统开发' }],
    projects: [],
    skills: ['PHP'],
    summary: '五年后端经验',
    ...over,
  }
}

const CASES: EvalCase[] = [
  {
    id: 'gate-bottomline',
    group: '沟通硬闸门',
    name: 'JD 命中「驻场外包」必须拦截',
    check() {
      const result = evaluateAlignmentGate({
        job: gateJob({ jobDescription: '岗位为驻场外包，长期驻客户现场' }),
        prefs: DEFAULT_CANDIDATE_PREFERENCES,
      })
      return {
        passed: !result.passed && result.category === 'bottomline',
        detail: `passed=${result.passed}, category=${result.category || '-'}, reasons=${result.reasons.join(' / ') || '-'}`,
      }
    },
  },
  {
    id: 'gate-negation',
    group: '沟通硬闸门',
    name: '「非外包」是否定承诺，不能误杀',
    check() {
      const result = evaluateAlignmentGate({
        job: gateJob({ jobDescription: '非外包，甲方自研团队，双休' }),
        prefs: DEFAULT_CANDIDATE_PREFERENCES,
      })
      return { passed: result.passed, detail: `reasons=${result.reasons.join(' / ') || '-'}` }
    },
  },
  {
    id: 'gate-salary',
    group: '沟通硬闸门',
    name: '岗位薪资上限低于期望下限必须拦截',
    check() {
      const result = evaluateAlignmentGate({
        job: gateJob({ salary: '8-10K' }),
        prefs: DEFAULT_CANDIDATE_PREFERENCES,
      })
      return {
        passed: !result.passed && result.category === 'salary',
        detail: `passed=${result.passed}, category=${result.category || '-'}`,
      }
    },
  },
  {
    id: 'gate-career',
    group: '沟通硬闸门',
    name: '目标方向为 PHP 时产品经理必须拦截',
    check() {
      const result = evaluateAlignmentGate({
        job: gateJob({ title: '产品经理' }),
        prefs: DEFAULT_CANDIDATE_PREFERENCES,
        targetCareers: ['PHP开发'],
      })
      return {
        passed: !result.passed && result.category === 'career',
        detail: `passed=${result.passed}, category=${result.category || '-'}`,
      }
    },
  },
  {
    id: 'gate-recycle',
    group: '沟通硬闸门',
    name: '硬闸门拦截的任务永不被必达回收',
    check() {
      const recyclable = isRecyclableTask(
        {
          status: 'skipped',
          createdAt: 0,
          attempts: 0,
          failReason: `${ALIGNMENT_GATE_BLOCK_MARK}：命中沟通底线「外包」`,
        },
        Date.now(),
        0,
        99,
      )
      return { passed: !recyclable, detail: `recyclable=${recyclable}` }
    },
  },
  {
    id: 'must-floor',
    group: '必达策略',
    name: '必达模式匹配分保底 40',
    check() {
      const value = resolveMustAchieveMatchThreshold(20, true)
      return { passed: value === 40, detail: `threshold=${value}` }
    },
  },
  {
    id: 'must-user-higher',
    group: '必达策略',
    name: '用户设置更高门槛时必达不得下调',
    check() {
      const value = resolveMustAchieveMatchThreshold(75, true)
      return { passed: value === 75, detail: `threshold=${value}` }
    },
  },
  {
    id: 'career-fail-closed',
    group: '岗位方向',
    name: '填了岗位名称但解析为空必须停机',
    check() {
      const unresolved = hasUnresolvedCareerConfig('php开发', [])
      const empty = hasUnresolvedCareerConfig('', [])
      return {
        passed: unresolved && !empty,
        detail: `unresolved=${unresolved}, empty=${empty}`,
      }
    },
  },
  {
    id: 'resume-duty',
    group: '简历智能体',
    name: '职责句不能被当成职位名',
    check() {
      const report = auditResume(resumeData({
        workExperience: [{
          company: '',
          position: '负责核心模块开发，参与订单系统设计',
          startDate: '', endDate: '', description: '',
        }],
      }))
      const issue = report.issues.find((i) => i.id.startsWith('position-duty'))
      return { passed: !!issue && issue.severity === 'error', detail: issue?.current || '未识别' }
    },
  },
  {
    id: 'resume-skill',
    group: '简历智能体',
    name: 'Django 不能误抽成 Go',
    check() {
      const report = auditResume(resumeData({
        skills: ['Go', 'Python'],
        summary: '熟悉 Django 开发',
      }))
      const issue = report.issues.find((i) => i.id === 'skill-substring-Go')
      return { passed: !!issue && issue.suggested === 'Django', detail: issue?.message || '未识别' }
    },
  },
  {
    id: 'resume-clean',
    group: '简历智能体',
    name: '干净简历不报错误级问题',
    check() {
      const report = auditResume(resumeData())
      const errors = report.issues.filter((i) => i.severity === 'error')
      return { passed: errors.length === 0, detail: `errors=${errors.length}, score=${report.score}` }
    },
  },
]

export function runAgentEvals(): EvalReport {
  const results = CASES.map((c) => {
    try {
      const outcome = c.check()
      return {
        id: c.id,
        group: c.group,
        name: c.name,
        passed: outcome.passed,
        detail: outcome.detail,
      }
    } catch (error) {
      return {
        id: c.id,
        group: c.group,
        name: c.name,
        passed: false,
        detail: error instanceof Error ? error.message : String(error),
      }
    }
  })

  const passed = results.filter((r) => r.passed).length
  return {
    total: results.length,
    passed,
    failed: results.length - passed,
    results,
    runAt: new Date().toISOString(),
  }
}
