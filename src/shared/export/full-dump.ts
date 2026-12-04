// 全量数据包导出：把扩展本地 IndexedDB 里的核心表打包成单个 JSON，
// 用作完整备份 / 归档 / 跨设备留底（区别于仅覆盖投递记录的 CSV/XLSX 导出）。
// 不依赖任何服务端，全部数据留在本地。

import { saveAs } from 'file-saver'
import { db } from '../db/index'

export interface DataPackage {
  app: string
  version: number
  exportedAt: string
  tables: Record<string, unknown[]>
}

/** 需要打包的表名（与 Dexie schema 对齐） */
const TABLE_NAMES = [
  'applications',
  'aiUsage',
  'blacklist',
  'matchAnalyses',
  'auditLogs',
  'resumes',
  'experiences',
  'errors',
  'careerProfiles',
  'agentSkills',
  'interviewEvents',
  'followUps',
  'companyMemories',
  'decisionLogs',
  'applyRuns',
] as const

/** 读取全部核心表，返回可 JSON 序列化的数据包 */
export async function buildDataPackage(): Promise<DataPackage> {
  const tables: Record<string, unknown[]> = {}

  for (const name of TABLE_NAMES) {
    try {
      const rows = (await db.table(name).toArray()) as unknown[]
      if (name === 'resumes') {
        // fileData 是 ArrayBuffer，JSON 无法序列化，且管理后台不需要原文；
        // 剥离后只保留简历元数据与结构化解析结果。
        tables[name] = rows.map((r) => {
          const rec = r as Record<string, unknown>
          // 下划线前缀是解构丢弃的 lint 约定：只剥离、不使用
          const { fileData: _fileData, ...rest } = rec
          return rest
        })
      } else {
        tables[name] = rows
      }
    } catch {
      tables[name] = []
    }
  }

  return {
    app: 'qiuzhizhushou',
    version: 1,
    exportedAt: new Date().toISOString(),
    tables,
  }
}

/** 下载数据包为 JSON 文件 */
export function downloadDataPackage(pkg: DataPackage): void {
  const fileName = `求职数据包_${new Date().toISOString().slice(0, 10)}.json`
  const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json;charset=utf-8' })
  saveAs(blob, fileName)
}
