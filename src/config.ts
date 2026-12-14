import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ConfigGroup } from 'cortico/core/config-schema.ts';
import type { WorldSection } from 'cortico/world.ts';

export const BRIDGE_ID = 'workbuddy-bridge';
export const HOOK_DIR = join(homedir(), '.coopanion', 'workbuddy-bridge');
export const HOOK_RUNNER = 'coopanion-workbuddy-hook.mjs';
export const ENDPOINT_PATH = '/v1/workbuddy/report';
export const TASK_MAX = 20_000;
export const TASK_PREFIX = 'wb_';
export const MAX_RECORDS = 100;
export const TYPES = {
  completed: `${BRIDGE_ID}.completed`,
  error: `${BRIDGE_ID}.error`,
} as const;

export type PermissionMode = 'default' | 'acceptEdits' | 'dontAsk' | 'plan' | 'auto' | 'bypassPermissions';
export type NotifyLevel = 'results' | 'errors' | 'all';
export type SessionScope = 'allowed' | 'all';

export interface WorkbuddyConfigSection extends WorldSection {
  cliCommand?: string;
  nodeBinary?: string;
  defaultWorkspace?: string;
  allowedWorkspaces?: string;
  maxParallel?: number;
  timeoutMs?: number;
  permissionMode?: PermissionMode;
  model?: string;
  agent?: string;
  notifyLevel?: NotifyLevel;
  dedupeWindowMs?: number;
  sessionScope?: SessionScope;
}

export const PERMISSION_MODES: PermissionMode[] = ['default', 'acceptEdits', 'dontAsk', 'plan', 'auto', 'bypassPermissions'];
export const NOTIFY_LEVELS: NotifyLevel[] = ['results', 'errors', 'all'];
export const SESSION_SCOPES: SessionScope[] = ['allowed', 'all'];

export const DEFAULT_CONFIG: WorkbuddyConfigSection = {
  cliCommand: 'workbuddy',
  nodeBinary: '',
  defaultWorkspace: '',
  allowedWorkspaces: '',
  maxParallel: 2,
  timeoutMs: 600_000,
  permissionMode: 'default',
  model: '',
  agent: '',
  notifyLevel: 'results',
  dedupeWindowMs: 10_000,
  sessionScope: 'allowed',
};

export function resolveSection(value: WorkbuddyConfigSection | undefined): Required<WorkbuddyConfigSection> {
  const cfg = { ...DEFAULT_CONFIG, ...(value ?? {}) };
  const parallel = Number(cfg.maxParallel);
  const timeout = Number(cfg.timeoutMs);
  const dedupe = Number(cfg.dedupeWindowMs);
  return {
    cliCommand: typeof cfg.cliCommand === 'string' && cfg.cliCommand.trim() ? cfg.cliCommand.trim() : 'workbuddy',
    nodeBinary: typeof cfg.nodeBinary === 'string' ? cfg.nodeBinary.trim() : '',
    defaultWorkspace: typeof cfg.defaultWorkspace === 'string' ? cfg.defaultWorkspace.trim() : '',
    allowedWorkspaces: typeof cfg.allowedWorkspaces === 'string' ? cfg.allowedWorkspaces : '',
    maxParallel: Number.isInteger(parallel) && parallel >= 1 && parallel <= 8 ? parallel : 2,
    timeoutMs: Number.isFinite(timeout) && timeout >= 30_000 ? timeout : 600_000,
    permissionMode: PERMISSION_MODES.includes(cfg.permissionMode as PermissionMode) ? cfg.permissionMode as PermissionMode : 'default',
    model: typeof cfg.model === 'string' ? cfg.model.trim() : '',
    agent: typeof cfg.agent === 'string' ? cfg.agent.trim() : '',
    notifyLevel: NOTIFY_LEVELS.includes(cfg.notifyLevel as NotifyLevel) ? cfg.notifyLevel as NotifyLevel : 'results',
    dedupeWindowMs: Number.isFinite(dedupe) && dedupe >= 0 ? dedupe : 10_000,
    sessionScope: SESSION_SCOPES.includes(cfg.sessionScope as SessionScope) ? cfg.sessionScope as SessionScope : 'allowed',
  };
}

export function normalizePath(value: string): string {
  const trimmed = value.trim().replace(/^~([/\\])/, (_, slash: string) => `${homedir()}${slash}`);
  return trimmed.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
}

export function parseWorkspaces(raw: string | undefined): string[] {
  if (typeof raw !== 'string') return [];
  const rows = raw.split(/[\n,]/).map((item) => item.trim()).filter(Boolean);
  return [...new Set(rows)];
}

export type WorkspaceChoice = { ok: true; path: string } | { ok: false; reason: string };

/** Only paths in the configured allowlist may be used as a task workspace. */
export function resolveWorkspace(cfg: Required<WorkbuddyConfigSection>, requested?: string): WorkspaceChoice {
  const allowed = parseWorkspaces(cfg.allowedWorkspaces);
  if (cfg.defaultWorkspace) allowed.push(cfg.defaultWorkspace);
  const wanted = (typeof requested === 'string' && requested.trim() ? requested.trim() : cfg.defaultWorkspace).trim();
  if (!wanted) return { ok: false, reason: '没有配置工作目录：请在 Worlds.workbuddy-bridge 里设置 defaultWorkspace 或 allowedWorkspaces。' };
  if (allowed.length === 0) return { ok: false, reason: '没有允许的工作目录：请先设置 allowedWorkspaces。' };
  const key = normalizePath(wanted);
  if (!allowed.some((item) => normalizePath(item) === key)) {
    return { ok: false, reason: `工作目录不在白名单中：${wanted}。允许的路径：${allowed.join(' / ')}` };
  }
  return { ok: true, path: wanted };
}

const CFG_PATH = `worlds.${BRIDGE_ID}`;

export function workbuddyConfigGroups(): ConfigGroup[] {
  return [{
    id: `world:${BRIDGE_ID}`,
    owner: `world:${BRIDGE_ID}`,
    schema: {
      type: 'object',
      title: 'WorkBuddy 任务桥',
      description: '桌宠可把任务交给 WorkBuddy CLI；完成结论由原生 hook 送回。',
      properties: {
        [`${CFG_PATH}.cliCommand`]: { type: 'string', title: 'WorkBuddy 命令', description: '默认 workbuddy；本机若只有 codebuddy / cbc，会自动尝试。也可填绝对路径。', 'x-hot': true },
        [`${CFG_PATH}.nodeBinary`]: { type: 'string', title: '独立 Node 路径', description: '留空则自动发现 Node 22+；Electron 内嵌 Node 不能用于启动 CLI。' },
        [`${CFG_PATH}.defaultWorkspace`]: { type: 'string', title: '默认工作目录', description: '未指定 workspace 时任务在该目录执行。', 'x-path': { kind: 'directory' } },
        [`${CFG_PATH}.allowedWorkspaces`]: { type: 'string', title: '允许的工作目录', description: '一行一个路径；桌宠只能在这些目录里执行任务。' },
        [`${CFG_PATH}.maxParallel`]: { type: 'number', title: '并发任务数', description: '1–8，默认 2。', minimum: 1, maximum: 8, multipleOf: 1, 'x-hot': true },
        [`${CFG_PATH}.timeoutMs`]: { type: 'number', title: '单任务超时（毫秒）', description: '默认 600000，最小 30000。', minimum: 30_000, multipleOf: 1000 },
        [`${CFG_PATH}.permissionMode`]: { type: 'string', title: '权限模式', description: '可选 default / acceptEdits / dontAsk / plan / auto / bypassPermissions（完全访问，用 -y 跳过确认）；留空或非法值按 default 处理。桌宠也可用 workbuddy_permissions / workbuddy_set_permission 切换。' },
        [`${CFG_PATH}.model`]: { type: 'string', title: '指定模型', description: '留空使用 WorkBuddy 默认模型；可由桌宠通过 workbuddy_models / workbuddy_set_model 修改。' },
        [`${CFG_PATH}.agent`]: { type: 'string', title: '指定 agent', description: '留空使用 WorkBuddy 默认主 agent。' },
        [`${CFG_PATH}.notifyLevel`]: { type: 'string', title: '通知级别', description: 'results=结果与错误；errors=只报错误；all=全部；留空或非法值按 results 处理。' },
        [`${CFG_PATH}.dedupeWindowMs`]: { type: 'number', title: '去重窗口（毫秒）', description: '同一会话同一摘要在该窗口内只播报一次。', minimum: 0, multipleOf: 1000 },
        [`${CFG_PATH}.sessionScope`]: { type: 'string', title: '会话可见范围', description: 'allowed=桌宠只能看到白名单目录内的会话（默认，较安全）；all=可看到本机全部 WorkBuddy 会话。tab 可通过 workbuddy_sessions / workbuddy_history 查看列表与对话。' },
      },
    },
  }];
}
