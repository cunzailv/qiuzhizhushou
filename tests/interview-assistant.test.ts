// 面试答题助手回归：存储纯函数 / AI prompt 组装 / 真实题库完整性
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildAnswerId,
  companyIdFromName,
  groupAnswersBySource,
  paginate,
  questionFingerprint,
  upsertAnswerRecord,
  upsertCompany,
  type InterviewAnswerRecord,
} from '../src/shared/db/interview-answer-store'
import {
  buildAnswerUserMessage,
  buildResumeFacts,
} from '../src/shared/ai/interview-answer'
import { TONGCHENG_Preset, getPresetBank } from '../src/shared/data/interview-presets'

function rec(no: string, at: number, answer = 'ans'): InterviewAnswerRecord {
  return {
    id: `id-${no}`,
    questionNo: no,
    question: `题 ${no}`,
    questionType: 'text',
    source: '同成和光',
    answer,
    origin: 'ai',
    updatedAt: at,
  }
}

describe('面试答题存储纯函数', () => {
  it('buildAnswerId 按来源+题号生成稳定 id，非法字符被清理', () => {
    expect(buildAnswerId('q3', '同成和光', 100)).toBe('同成和光-q3-100')
    expect(buildAnswerId('free_1', '自由录入', 200)).toBe('自由录入-free_1-200')
    expect(buildAnswerId('q!3', 'A B', 300)).not.toContain('!')
  })

  it('questionFingerprint 对同题稳定、对不同题不同', () => {
    expect(questionFingerprint('有100瓶酒，其中1瓶有毒')).toBe(questionFingerprint('有100瓶酒，其中1瓶有毒'))
    expect(questionFingerprint('有100瓶酒')).not.toBe(questionFingerprint('期望月薪'))
  })

  it('upsertAnswerRecord 同来源+题号覆盖、按时间倒序、裁剪到 200 条', () => {
    const list = [rec('q3', 100, 'old'), rec('q4', 200)]
    const next = upsertAnswerRecord(list, rec('q3', 300, 'new'))
    expect(next[0].answer).toBe('new')
    expect(next.find((r) => r.questionNo === 'q3')?.answer).toBe('new')
    expect(next.find((r) => r.questionNo === 'q4')?.answer).toBe('ans')
    expect(next[0].updatedAt).toBeGreaterThanOrEqual(next[1].updatedAt)

    const many = Array.from({ length: 250 }, (_, i) => rec(`q${i}`, i))
    expect(upsertAnswerRecord(many, rec('new', 999)).length).toBe(200)
  })
})

describe('按公司隔离', () => {
  function recOf(source: string, no: string, at: number): InterviewAnswerRecord {
    return { ...rec(no, at), source, id: `${source}-${no}-${at}` }
  }

  it('companyIdFromName 去首尾空白、压缩中间空白、限长', () => {
    expect(companyIdFromName('  雷特科技  ')).toBe('雷特科技')
    expect(companyIdFromName('同 成 和 光')).toBe('同 成 和 光')
    expect(companyIdFromName('').length).toBe(0)
  })

  it('upsertCompany 同名幂等、不同名追加', () => {
    const first = upsertCompany([], '雷特科技')
    expect(first.length).toBe(1)
    expect(first[0].id).toBe('雷特科技')
    expect(upsertCompany(first, '雷特科技').length).toBe(1)
    const second = upsertCompany(first, '同成和光', 'tongcheng')
    expect(second.length).toBe(2)
    expect(second[1].presetBankId).toBe('tongcheng')
  })

  it('groupAnswersBySource 按公司分组，组内按时间倒序，未分类排最后', () => {
    const list = [
      recOf('同成和光', 'q3', 100),
      recOf('雷特科技', 'q1', 300),
      recOf('同成和光', 'q5', 200),
      { ...recOf('', 'free', 50), source: '' },
    ]
    const groups = groupAnswersBySource(list)
    expect(groups.map((g) => g.source)).toEqual(['雷特科技', '同成和光', '未分类'])
    expect(groups[1].answers.map((a) => a.questionNo)).toEqual(['q5', 'q3'])
    expect(groups[2].answers.length).toBe(1)
  })

  it('不同公司同题号各归各组，互不覆盖', () => {
    const groups = groupAnswersBySource([
      recOf('同成和光', 'q3', 100),
      recOf('雷特科技', 'q3', 110),
    ])
    expect(groups.length).toBe(2)
    expect(groups[0].answers[0].source).toBe('雷特科技')
    expect(groups[1].answers[0].source).toBe('同成和光')
  })
})

describe('历史列表分页', () => {
  it('paginate 按页切片并返回页码元数据', () => {
    const list = Array.from({ length: 12 }, (_, i) => i)
    const p1 = paginate(list, 1, 5)
    expect(p1.items).toEqual([0, 1, 2, 3, 4])
    expect(p1).toMatchObject({ page: 1, totalPages: 3, total: 12, pageSize: 5 })
    const p3 = paginate(list, 3, 5)
    expect(p3.items).toEqual([10, 11])
    expect(p3.page).toBe(3)
  })

  it('页码越界被夹回合法范围，空列表返回单页', () => {
    expect(paginate([1, 2, 3], 99, 2).page).toBe(2)
    expect(paginate([1, 2, 3], 0, 2).page).toBe(1)
    const empty = paginate([], 3, 5)
    expect(empty).toMatchObject({ items: [], page: 1, totalPages: 1, total: 0 })
  })

  it('pageSize=0 表示全部显示，不分页', () => {
    const all = paginate([1, 2, 3, 4], 2, 0)
    expect(all.items).toEqual([1, 2, 3, 4])
    expect(all.totalPages).toBe(1)
    expect(all.page).toBe(1)
  })

  it('公司分组与记录都能各自分页', () => {
    const groups = groupAnswersBySource([
      { ...rec('q1', 300), source: 'A' },
      { ...rec('q2', 200), source: 'B' },
      { ...rec('q3', 100), source: 'C' },
    ])
    const page1 = paginate(groups, 1, 2)
    expect(page1.items.map((g) => g.source)).toEqual(['A', 'B'])
    expect(paginate(groups, 2, 2).items.map((g) => g.source)).toEqual(['C'])
  })
})

describe('答题 AI prompt 组装', () => {
  const fakeResume = {
    id: 'r1',
    name: '测试候选人',
    fileName: 'cv.pdf',
    fileType: 'pdf' as const,
    rawText: 'PHP 后端开发 5 年',
    structuredData: {
      name: '测试候选人',
      phone: '',
      email: '',
      city: '',
      yearsOfExperience: 5,
      education: [],
      workExperience: [
        { company: '某公司', position: 'PHP 后端', startDate: '2024-01', endDate: '2025-03', description: 'ERP 订单库存报表' },
      ],
      projects: [{ name: 'ERP二期', role: '后端负责人', startDate: '', endDate: '', description: '独立设计库存事务', technologies: ['PHP', 'MySQL'] }],
      skills: ['PHP', 'Redis', 'MySQL'],
      summary: '后端开发',
    },
    aiAnalysis: null,
    isDefault: true,
    createdAt: '',
    updatedAt: '',
  }

  it('buildResumeFacts 抽取真实字段，未读到简历时给出不编造提示', () => {
    const facts = buildResumeFacts(fakeResume as never)
    expect(facts).toContain('测试候选人')
    expect(facts).toContain('5 年')
    expect(facts).toContain('PHP')
    expect(facts).toContain('ERP二期')
    expect(buildResumeFacts(null)).toContain('不要编造')
  })

  it('buildAnswerUserMessage 包含题目/场景/简历，润色模式带上草稿', () => {
    const gen = buildAnswerUserMessage(
      { question: '你独立设计过数据模型吗？', company: '同成和光', jobTitle: '技术专家' },
      'RESUME_FACTS',
    )
    expect(gen).toContain('RESUME_FACTS')
    expect(gen).toContain('同成和光')
    expect(gen).toContain('技术专家')
    expect(gen).toContain('你独立设计过数据模型吗？')

    const polish = buildAnswerUserMessage(
      { question: '题目', mode: 'polish', draft: '我的草稿原文' },
      'F',
    )
    expect(polish).toContain('我的草稿原文')
    expect(polish).toContain('润色')
  })
})

describe('同成和光真实题库完整性', () => {
  it('包含 10 道题，题号唯一且字段完整', () => {
    expect(TONGCHENG_Preset.questions.length).toBe(10)
    const nos = TONGCHENG_Preset.questions.map((q) => q.no)
    expect(new Set(nos).size).toBe(10)
    for (const q of TONGCHENG_Preset.questions) {
      expect(q.title.length).toBeGreaterThan(0)
      expect(q.referenceAnswer.length).toBeGreaterThan(0)
      expect(typeof q.required).toBe('boolean')
      expect(['text', 'choice', 'date', 'number', 'file', 'info']).toContain(q.type)
    }
  })

  it('选择题有选项；基本信息题不调用 AI 的类型都齐全', () => {
    const choices = TONGCHENG_Preset.questions.filter((q) => q.type === 'choice')
    expect(choices.length).toBeGreaterThan(0)
    for (const q of choices) expect(q.options && q.options.length >= 2).toBe(true)

    const infoLike = TONGCHENG_Preset.questions.filter((q) =>
      ['info', 'date', 'number', 'file'].includes(q.type),
    )
    expect(infoLike.map((q) => q.no)).toEqual(['q1', 'q2', 'q8', 'q9', 'q10'])
  })

  it('毒酒题（q3）与主观题都带可离线使用的参考答案', () => {
    const q3 = TONGCHENG_Preset.questions.find((q) => q.no === 'q3')!
    expect(q3.referenceAnswer).toContain('三进制')
    expect(q3.referenceAnswer.length).toBeGreaterThan(100)
    const q7 = TONGCHENG_Preset.questions.find((q) => q.no === 'q7')!
    expect(q7.hints).toContain('为什么')
  })

  it('getPresetBank 可按 id 找到预置问卷', () => {
    expect(getPresetBank('tongcheng-tech-expert')?.label).toContain('同成和光')
    expect(getPresetBank('nope')).toBeUndefined()
  })
})

describe('面试答题 tab 导航契约', () => {
  const appSrc = readFileSync(join(process.cwd(), 'src/popup/App.tsx'), 'utf-8')
  const pageSrc = readFileSync(join(process.cwd(), 'src/popup/pages/Interview.tsx'), 'utf-8')

  it('App.tsx 注册了懒加载、TABS 入口与条件渲染三处接线', () => {
    expect(appSrc).toContain("lazy(() => import('./pages/Interview'))")
    expect(appSrc).toContain("id: 'interview'")
    expect(appSrc).toContain("label: '面试答题'")
    expect(appSrc).toContain("activeTab === 'interview' && <Interview />")
  })

  it('页面默认导出并复用 AI 生成与本地存储，基本信息不代填', () => {
    expect(pageSrc).toContain('export default function Interview')
    expect(pageSrc).toContain('generateInterviewAnswer')
    expect(pageSrc).toContain('saveInterviewAnswer')
    expect(pageSrc).toContain('isInfoLike')
    expect(pageSrc).toContain('navigator.clipboard.writeText')
  })

  it('页面按公司隔离：公司选择器、当前公司状态、分组历史、录入归属都在位', () => {
    expect(pageSrc).toContain('当前公司')
    expect(pageSrc).toContain('handleSelectCompany')
    expect(pageSrc).toContain('handleAddCompany')
    expect(pageSrc).toContain('companyOptions')
    expect(pageSrc).toContain('groupAnswersBySource')
    expect(pageSrc).toContain('activeSource')
    expect(pageSrc).toContain('deleteAnswersBySource')
    // 题目草稿与保存都带公司前缀的 key，避免跨公司串题
    expect(pageSrc).toContain('keyOf(activeSource')
  })

  it('题目支持多题独立展开/收起与一键全部展开收起', () => {
    expect(pageSrc).toContain('const [openNos, setOpenNos] = useState<string[]>([])')
    expect(pageSrc).toContain('openNos.includes(q.no)')
    expect(pageSrc).toContain('全部展开')
    expect(pageSrc).toContain('全部收起')
    expect(pageSrc).toContain('prev.includes(q.no)')
    expect(pageSrc).toContain('ChevronDown')
  })

  it('历史区提供全部显示 / 按公司分组 / 分页三种呈现', () => {
    expect(pageSrc).toContain("useState<'flat' | 'company'>('company')")
    expect(pageSrc).toContain('全部显示')
    expect(pageSrc).toContain('按公司分组')
    expect(pageSrc).toContain('paginate(answers')
    expect(pageSrc).toContain('paginate(groups')
    expect(pageSrc).toContain('上一页')
    expect(pageSrc).toContain('下一页')
    expect(pageSrc).toContain('每页')
  })
})
