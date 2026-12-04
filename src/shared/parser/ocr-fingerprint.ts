/**
 * 扫描件 OCR 缓存指纹（纯函数，零浏览器依赖，便于 node 环境单测）。
 */
export const OCR_CACHE_PREFIX = 'resume_ocr:v1:'
export const OCR_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 天

/** 生成文件指纹：同一文件（名/大小/修改时间/页数）重复上传命中同一缓存键 */
export function makeOcrFingerprint(
  fileName: string,
  size: number,
  lastModified: number,
  maxPages: number,
): string {
  const raw = `${fileName}|${size}|${lastModified}|${maxPages}`
  let hash = 5381 // djb2 变体，零依赖
  for (let i = 0; i < raw.length; i++) hash = ((hash << 5) + hash + raw.charCodeAt(i)) >>> 0
  return `${OCR_CACHE_PREFIX}${hash.toString(36)}`
}

export interface OcrCacheEntry {
  text: string
  pages: number
  createdAt: number
  version: number
}
