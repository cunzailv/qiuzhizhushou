// M3 · 智能体目录 + 工作流存储
// 用户通过管家对话创建「自定义智能体」与「工作流」，统一落本地 Dexie。
import { db } from './index'
import type { CustomAgent, Workflow } from './index'

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 8)
}

// ─── 自定义智能体 ───

export async function listCustomAgents(): Promise<CustomAgent[]> {
  return db.customAgents.orderBy('createdAt').reverse().toArray()
}

export async function getCustomAgent(id: string): Promise<CustomAgent | undefined> {
  return db.customAgents.get(id)
}

export async function createCustomAgent(
  data: Pick<CustomAgent, 'name' | 'description' | 'systemPrompt' | 'allowedTools'>,
): Promise<CustomAgent> {
  const now = new Date().toISOString()
  const agent: CustomAgent = {
    id: generateId(),
    name: data.name.trim(),
    description: data.description.trim(),
    systemPrompt: data.systemPrompt,
    allowedTools: data.allowedTools ?? [],
    enabled: true,
    createdAt: now,
    updatedAt: now,
  }
  await db.customAgents.add(agent)
  return agent
}

export async function updateCustomAgent(
  id: string,
  patch: Partial<Pick<CustomAgent, 'name' | 'description' | 'systemPrompt' | 'allowedTools' | 'enabled'>>,
): Promise<void> {
  await db.customAgents.update(id, { ...patch, updatedAt: new Date().toISOString() })
}

export async function deleteCustomAgent(id: string): Promise<void> {
  await db.customAgents.delete(id)
}

// ─── 工作流 ───

export async function listWorkflows(): Promise<Workflow[]> {
  return db.workflows.orderBy('createdAt').reverse().toArray()
}

export async function getWorkflow(id: string): Promise<Workflow | undefined> {
  return db.workflows.get(id)
}

export async function createWorkflow(
  data: Pick<Workflow, 'name' | 'description' | 'steps'>,
): Promise<Workflow> {
  const now = new Date().toISOString()
  const wf: Workflow = {
    id: generateId(),
    name: data.name.trim(),
    description: data.description.trim(),
    steps: data.steps ?? [],
    enabled: true,
    createdAt: now,
    updatedAt: now,
  }
  await db.workflows.add(wf)
  return wf
}

export async function updateWorkflow(
  id: string,
  patch: Partial<Pick<Workflow, 'name' | 'description' | 'steps' | 'enabled' | 'lastRun'>>,
): Promise<void> {
  await db.workflows.update(id, { ...patch, updatedAt: new Date().toISOString() })
}

export async function deleteWorkflow(id: string): Promise<void> {
  await db.workflows.delete(id)
}
