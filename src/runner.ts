import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { WorldHost } from 'cortico/core/types.ts';
import { bridgeEnv, buildTaskArgs, resolveWorkbuddy } from './cli.ts';
import {
  reportFingerprint,
  type HookReport,
} from './receiver.ts';
import { isEmptySummary, parseCliOutput, readSessionAnswer } from './result.ts';
import {
  resolveSection,
  resolveWorkspace,
  TASK_PREFIX,
  type WorkbuddyConfigSection,
} from './config.ts';
import { formatTasks, TaskRegistry, type TaskRecord } from './tasks.ts';

interface Job {
  id: string;
  sessionId: string;
  text: string;
  workspace: string;
  model: string;
  permissionMode: string;
  followup: boolean;
}

export interface TaskRunnerOptions {
  cfg: WorkbuddyConfigSection | undefined;
  registry: TaskRegistry;
  host: WorldHost;
  onDone(record: TaskRecord, summary: string): void;
  onFailed(record: TaskRecord, error: string): void;
}

const cap = (value: string, limit = 20_000) => value.length > limit ? `${value.slice(0, limit)}…` : value;

/** Owns the task queue and the child processes; the hook receiver only calls report(). */
export class TaskRunner {
  private readonly cfg: ReturnType<typeof resolveSection>;
  private readonly queue: Job[] = [];
  private readonly children = new Map<string, ChildProcess>();
  private readonly running = new Set<string>();
  private readonly fingerprints = new Map<string, { hash: string; at: number }>();
  private stopped = false;

  constructor(private readonly options: TaskRunnerOptions) {
    this.cfg = resolveSection(options.cfg);
  }

  get registry(): TaskRegistry { return this.options.registry; }

  /** Change the persistent model selection for tasks queued from now on. */
  setModel(model: string): void {
    this.cfg.model = typeof model === 'string' ? model.trim() : '';
  }

  /** Change the persistent permission mode for tasks queued from now on. */
  setPermission(mode: string): void {
    this.cfg.permissionMode = (mode || 'default') as typeof this.cfg.permissionMode;
  }

  assign(
    task: string,
    workspace?: string,
    model?: string,
    permissionMode?: string,
  ): { ok: true; id: string; session: string; workspace: string; model: string; permissionMode: string } | { ok: false; reason: string } {
    const text = typeof task === 'string' ? task.trim() : '';
    if (!text) return { ok: false, reason: '任务内容为空。' };
    const place = resolveWorkspace(this.cfg, workspace);
    if (!place.ok) return { ok: false, reason: place.reason };
    const chosen = model !== undefined ? model.trim() : this.cfg.model;
    const mode = permissionMode !== undefined && permissionMode !== '' ? permissionMode : this.cfg.permissionMode;
    const id = `${TASK_PREFIX}${randomBytes(8).toString('hex')}`;
    const sessionId = id;
    this.options.registry.create(id, sessionId, text, place.path, chosen, mode);
    this.queue.push({ id, sessionId, text, workspace: place.path, model: chosen, permissionMode: mode, followup: false });
    this.pump();
    return { ok: true, id, session: sessionId, workspace: place.path, model: chosen, permissionMode: mode };
  }

  status(taskId?: string): string {
    const records = taskId
      ? [...this.options.registry.list(this.registry.list().length)].filter((record) => record.id === taskId || record.sessionId === taskId)
      : this.options.registry.list(20);
    return formatTasks(records);
  }

  hasTask(taskId: string): boolean {
    return !!this.options.registry.get(taskId);
  }

  /**
   * Queue a follow-up into a session this bridge did NOT create (e.g. a session the
   * human opened in the WorkBuddy desktop). The caller must have validated the session
   * and imported its transcript into CLI_HOME first. A fresh task id is minted for
   * callback matching while sessionId stays the external id used by --resume.
   */
  followupExternal(
    sessionId: string,
    text: string,
    workspace: string,
    model: string,
    permissionMode: string,
  ): string {
    const id = typeof sessionId === 'string' ? sessionId.trim() : '';
    const body = typeof text === 'string' ? text.trim() : '';
    const place = typeof workspace === 'string' ? workspace.trim() : '';
    if (!id) return '续接失败：缺少会话 ID。';
    if (!body) return '追加内容为空。';
    if (!place) return `续接失败：会话 ${id} 没有工作目录。`;
    const busy = this.options.registry.list(this.options.registry.list().length)
      .some((record) => record.sessionId === id && (record.status === 'queued' || record.status === 'running'));
    if (busy) return `会话 ${id} 正在运行任务，请等它结束后再追加。`;
    const taskId = `${TASK_PREFIX}${randomBytes(8).toString('hex')}`;
    this.options.registry.create(taskId, id, body, place, model, permissionMode);
    this.queue.push({
      id: taskId, sessionId: id, text: body, workspace: place,
      model, permissionMode, followup: true,
    });
    this.pump();
    return `已把追加指示排入会话 ${id}（任务 ${taskId}），目录 ${place}。CLI 会在原会话里继续，完成后自动收到通知。`;
  }

  followup(taskId: string, text: string): string {
    const record = this.options.registry.get(taskId);
    if (!record) return `找不到任务 ${taskId}。`;
    const body = typeof text === 'string' ? text.trim() : '';
    if (!body) return '追加内容为空。';
    if (this.children.has(record.id) || this.running.has(record.id)) return `任务 ${record.id} 正在运行，请等它结束后再追加。`;
    this.options.registry.patch(record.id, { status: 'queued', text: cap(`${record.text}\n[追加] ${body}`), finishedAt: undefined, error: undefined, reported: false });
    this.queue.push({
      id: record.id, sessionId: record.sessionId, text: body, workspace: record.workspace,
      model: record.model ?? this.cfg.model,
      permissionMode: record.permissionMode ?? this.cfg.permissionMode, followup: true,
    });
    this.pump();
    return `已把追加指示排入任务 ${record.id} 的会话 ${record.sessionId}。`;
  }

  cancel(taskId: string): string {
    const record = this.options.registry.get(taskId);
    if (!record) return `找不到任务 ${taskId}。`;
    if (record.status !== 'queued' && record.status !== 'running') return `任务 ${taskId} 已经是 ${record.status}，无需取消。`;
    this.options.registry.patch(record.id, { status: 'cancelled', finishedAt: Date.now(), reported: true });
    const queued = this.queue.findIndex((job) => job.id === record.id);
    if (queued >= 0) this.queue.splice(queued, 1);
    const child = this.children.get(record.id);
    if (child) child.kill();
    this.running.delete(record.id);
    this.pump();
    return `已请求取消任务 ${taskId}；已完成的改动不会回滚。`;
  }

  async report(report: HookReport): Promise<{ matched: boolean }> {
    const record = this.options.registry.get(report.sessionId) ?? this.options.registry.get(report.taskId ?? '');
    if (!record) return { matched: false };
    const fingerprint = reportFingerprint(report);
    const previous = this.fingerprints.get(record.id);
    const now = Date.now();
    if (previous && previous.hash === fingerprint && now - previous.at < this.cfg.dedupeWindowMs) {
      return { matched: false };
    }
    this.fingerprints.set(record.id, { hash: fingerprint, at: now });
    // A Stop hook may fire without last_assistant_message; recover the answer from the CLI session file.
    const summary = isEmptySummary(report.summary)
      ? (await readSessionAnswer(record.workspace, record.sessionId)) || report.summary
      : report.summary;
    if (report.kind === 'error') {
      const reason = report.errorCode ? `${report.errorCode}: ${summary}` : summary;
      this.options.registry.patch(record.id, { status: 'failed', error: cap(reason), finishedAt: now, reported: true });
      this.options.onFailed(record, cap(reason));
    } else {
      this.options.registry.patch(record.id, { status: 'done', summary: cap(summary), finishedAt: now, reported: true });
      this.options.onDone(record, cap(summary));
    }
    return { matched: true };
  }

  stopAll(): void {
    this.stopped = true;
    this.queue.length = 0;
    for (const child of this.children.values()) child.kill();
    this.children.clear();
    this.running.clear();
  }

  private pump(): void {
    if (this.stopped) return;
    while (this.running.size < this.cfg.maxParallel && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.running.add(job.id);
      void this.start(job);
    }
  }

  private async start(job: Job): Promise<void> {
    const record = this.options.registry.patch(job.id, {
      status: 'running', startedAt: Date.now(), finishedAt: undefined, reported: false,
    });
    if (!record) { this.running.delete(job.id); this.pump(); return; }
    let cli;
    try {
      cli = await resolveWorkbuddy(this.cfg);
    } catch (error) {
      this.finishFailed(record, error instanceof Error ? error.message : String(error));
      return;
    }
    if (this.stopped) return;
    const args = [...cli.args, ...buildTaskArgs({
      task: job.text,
      sessionId: job.sessionId,
      workspace: job.workspace,
      model: job.model || undefined,
      agent: this.cfg.agent,
      permissionMode: job.permissionMode,
      followup: job.followup,
    })];
    const child = spawn(cli.command, args, {
      cwd: job.workspace,
      env: bridgeEnv({ COOPANION_WORKBUDDY_TASK: job.id }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.children.set(job.id, child);
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => { stdout = cap(stdout + chunk.toString(), 200_000); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr = cap(stderr + chunk.toString(), 200_000); });
    const timer = setTimeout(() => {
      this.options.host.log.warn(`WorkBuddy task ${job.id} timed out after ${this.cfg.timeoutMs}ms`);
      child.kill();
    }, this.cfg.timeoutMs);
    timer.unref?.();
    child.on('close', (code) => {
      clearTimeout(timer);
      this.children.delete(job.id);
      this.running.delete(job.id);
      void this.onClose(job, code, stdout, stderr);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      this.finishFailed(record, error.message);
      this.running.delete(job.id);
      this.children.delete(job.id);
      this.pump();
    });
  }

  /** Fallback when no hook report arrived: parse the CLI's own final answer. */
  private async onClose(job: Job, code: number | null, stdout: string, stderr: string): Promise<void> {
    const current = this.options.registry.get(job.id);
    if (!current || current.reported || this.stopped) { this.pump(); return; }
    if (code === 0) {
      const outcome = parseCliOutput(stdout);
      const answer = outcome.text || await readSessionAnswer(job.workspace, job.sessionId);
      if (outcome.authRequired || outcome.isError) {
        const reason = outcome.authRequired
          ? `WorkBuddy CLI 尚未登录或任务报错：${answer || '请先在面板点击「登录 CLI」'}`
          : answer || stderr.trim() || 'WorkBuddy 任务报错';
        this.finishFailed(current, cap(reason));
        return;
      }
      const summary = cap(answer || 'WorkBuddy 完成任务，但没有给出文字结论。');
      this.options.registry.patch(job.id, { status: 'done', summary, finishedAt: Date.now(), reported: true });
      this.options.onDone(current, summary);
    } else {
      this.finishFailed(current, cap(stderr.trim() || `WorkBuddy 退出码 ${code ?? 'unknown'}`));
    }
    this.pump();
  }

  private finishFailed(record: TaskRecord, reason: string): void {
    this.options.registry.patch(record.id, { status: 'failed', error: cap(reason), finishedAt: Date.now(), reported: true });
    this.options.onFailed(record, cap(reason));
    this.running.delete(record.id);
    this.pump();
  }
}
