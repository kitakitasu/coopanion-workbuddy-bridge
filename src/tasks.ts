import { MAX_RECORDS, TASK_MAX } from './config.ts';

export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface TaskRecord {
  id: string;
  sessionId: string;
  text: string;
  workspace: string;
  /** Model id chosen when the task was queued; '' means WorkBuddy's own default. */
  model?: string;
  /** Permission mode chosen when the task was queued; '' means the CLI default. */
  permissionMode?: string;
  status: TaskStatus;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  summary?: string;
  error?: string;
  reported?: boolean;
}

export class TaskRegistry {
  private readonly records = new Map<string, TaskRecord>();

  create(id: string, sessionId: string, text: string, workspace: string, model?: string, permissionMode?: string): TaskRecord {
    const record: TaskRecord = {
      id, sessionId, text: text.slice(0, TASK_MAX), workspace, model, permissionMode, status: 'queued', createdAt: Date.now(),
    };
    this.records.set(id, record);
    this.prune();
    return record;
  }

  get(id: string): TaskRecord | undefined {
    return this.records.get(id.trim());
  }

  list(limit = 20): TaskRecord[] {
    return [...this.records.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  }

  patch(id: string, patch: Partial<TaskRecord>): TaskRecord | undefined {
    const record = this.records.get(id);
    if (!record) return undefined;
    Object.assign(record, patch);
    return record;
  }

  active(): number {
    let count = 0;
    for (const record of this.records.values()) {
      if (record.status === 'queued' || record.status === 'running') count++;
    }
    return count;
  }

  clear(): void {
    this.records.clear();
  }

  private prune(): void {
    if (this.records.size <= MAX_RECORDS) return;
    const finished = this.list(MAX_RECORDS).filter((record) =>
      record.status === 'done' || record.status === 'failed' || record.status === 'cancelled');
    for (const record of finished.slice(20)) this.records.delete(record.id);
  }
}

export function formatTasks(records: TaskRecord[]): string {
  if (records.length === 0) return '当前没有 WorkBuddy 任务。';
  return records.map((record) => {
    const parts = [`- ${record.id}`, record.status, `会话 ${record.sessionId}`, `目录 ${record.workspace}`];
    if (record.model) parts.push(`模型 ${record.model}`);
    if (record.permissionMode && record.permissionMode !== 'default') parts.push(`权限 ${record.permissionMode}`);
    if (record.summary) parts.push(`结论 ${record.summary.slice(0, 160)}`);
    if (record.error) parts.push(`错误 ${record.error.slice(0, 160)}`);
    return parts.join('  ');
  }).join('\n');
}
