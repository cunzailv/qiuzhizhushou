/**
 * 智能求职助手 · 本地自更新逻辑
 *
 * 设计原则（非破坏性优先）：
 * - 只用 `git pull --ff-only`：本地有改动时干脆失败，绝不 reset --hard / checkout -- / 覆盖用户文件；
 * - npm install 失败只记警告，不阻断（依赖没变时本就不需要重装）；
 * - 构建产物写入 dist/，扩展自身无权覆盖已加载文件，最后仍需用户在 chrome://extensions 点「重新加载」；
 * - 本模块只返回结果数据，不直接写进程状态，便于单测与复用。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const GIT = process.platform === 'win32' ? 'git.exe' : 'git'

/** 读取项目当前版本：优先 dist/manifest.json（实际加载的产物），再 public/manifest.json */
export function getProjectVersion(projectDir) {
  for (const rel of ['dist/manifest.json', 'public/manifest.json', 'package.json']) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(projectDir, rel), 'utf8'))
      if (typeof raw.version === 'string') return { version: raw.version, source: rel }
    } catch { /* 文件不存在或非法，继续下一个 */ }
  }
  return { version: 'unknown', source: null }
}

/** 读取 git 状态（分支 / 短 commit / 是否有未提交改动），失败时返回安全默认值 */
export function getGitInfo(projectDir) {
  const out = { branch: null, commit: null, dirty: null, remote: null }
  const run = (args) => execFileSync(GIT, args, { cwd: projectDir, encoding: 'utf8', timeout: 8000 }).trim()
  try {
    out.branch = run(['rev-parse', '--abbrev-ref', 'HEAD']) || null
  } catch { /* ignore */ }
  try {
    out.commit = run(['rev-parse', '--short', 'HEAD']) || null
  } catch { /* ignore */ }
  try {
    const status = run(['status', '--porcelain'])
    out.dirty = status.length > 0
  } catch { /* ignore */ }
  try {
    out.remote = run(['remote', 'get-url', 'origin']) || null
  } catch { /* ignore */ }
  return out
}

function runStep(label, cmd, args, projectDir, timeoutMs) {
  const started = Date.now()
  try {
    const output = execFileSync(cmd, args, {
      cwd: projectDir,
      encoding: 'utf8',
      timeout: timeoutMs,
      env: { ...process.env, CI: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return {
      label, ok: true, skipped: false,
      durationMs: Date.now() - started,
      output: String(output || '').slice(-4000),
    }
  } catch (err) {
    const stdout = String(err?.stdout || '')
    const stderr = String(err?.stderr || '')
    return {
      label, ok: false, skipped: false,
      durationMs: Date.now() - started,
      output: (stdout + stderr).slice(-4000) || String(err?.message || err),
      error: String(err?.message || err),
    }
  }
}

/**
 * 执行自更新。返回结构化结果，不抛异常（网络失败等以 ok:false 表达）。
 * @param {string} projectDir 项目根目录
 * @param {{ skipInstall?: boolean, timeoutMs?: number, runner?: Function }} opts
 */
export function runUpdate(projectDir, opts = {}) {
  const timeoutMs = opts.timeoutMs || 240_000 // 单步最长 4 分钟
  const before = getProjectVersion(projectDir)
  const steps = []

  // 1) 拉取远端代码（只快进，本地有改动会安全失败）
  const pull = runStep('拉取远端代码 (git pull --ff-only)', GIT, ['pull', '--ff-only'], projectDir, timeoutMs)
  steps.push(pull)
  if (!pull.ok) {
    return {
      ok: false, phase: 'pull',
      error: '拉取失败：本地有未提交的改动或网络不通。项目不会强制覆盖你的文件。请手动处理后再试。',
      detail: pull.output, before, after: before, steps,
    }
  }

  // 2) 依赖同步（可跳过；失败只警告，不阻断构建）
  if (!opts.skipInstall) {
    const install = runStep('同步依赖 (npm install)', NPM, ['install', '--no-audit', '--no-fund'], projectDir, timeoutMs)
    steps.push(install)
    if (!install.ok) {
      steps.push({
        label: '依赖同步失败，尝试用现有依赖继续构建', ok: true, skipped: true,
        durationMs: 0, output: install.output,
      })
    }
  }

  // 3) 重新构建 dist/
  const build = runStep('构建扩展 (npm run build)', NPM, ['run', 'build'], projectDir, timeoutMs)
  steps.push(build)
  if (!build.ok) {
    return {
      ok: false, phase: 'build',
      error: '构建失败：代码已更新但 dist/ 未重建，请查看下方日志或手动运行 npm run build。',
      detail: build.output, before, after: before, steps,
    }
  }

  const after = getProjectVersion(projectDir)
  return {
    ok: true,
    phase: 'done',
    before,
    after,
    versionChanged: after.version !== before.version,
    needsReload: true,
    steps,
    hint: '代码与 dist/ 已更新。请到 chrome://extensions 找到「智能求职助手」点一次「重新加载」，再刷新招聘平台标签页。配置（简历/岗位名称/API Key）不会丢失。',
  }
}

/** 把结构化结果格式化成人类可读的多行报告（给 CLI / 通知用） */
export function formatUpdateReport(result) {
  const lines = []
  lines.push(result.ok ? '✓ 更新完成' : `✗ 更新失败（${result.phase}）`)
  lines.push(`  版本：${result.before.version} → ${result.after.version}`)
  for (const step of result.steps) {
    const mark = step.skipped ? '·' : step.ok ? '✓' : '✗'
    lines.push(`  ${mark} ${step.label} (${Math.round(step.durationMs / 1000)}s)`)
  }
  if (result.error) lines.push(`  ${result.error}`)
  if (result.ok) lines.push(`  ${result.hint}`)
  return lines.join('\n')
}
