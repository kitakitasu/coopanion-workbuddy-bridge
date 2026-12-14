import type { Language } from 'cortico/core/language.ts';
import type { WorldContext, WorldDefinition, WorldDescribe } from 'cortico/world.ts';
import { BRIDGE_ID, DEFAULT_CONFIG, workbuddyConfigGroups } from './config.ts';
import { bridgeText } from './i18n/index.ts';
import { WorkbuddyWorld, type WorkbuddyWorldOptions } from './world.ts';
import type { WorkbuddyConfigSection } from './config.ts';

export interface BridgeAssembly {
  language?(): Language;
}

/** Market-facing self-description; keep in sync with WorkbuddyWorld.tools() and describe.json. */
const DESCRIBE: WorldDescribe = {
  tools: [
    {
      name: 'workbuddy_assign',
      description: 'Assign one concrete task to a WorkBuddy agent. WorkBuddy runs it headlessly in an allowed workspace; a completion or error event arrives later. Call it once per user request, then wait for that event instead of re-sending the task. Optional model and permissionMode apply to this task only.',
      tags: ['speak'],
      parameters: {
        type: 'object',
        properties: {
          task: { type: 'string', maxLength: 20_000 },
          workspace: { type: 'string' },
          model: { type: 'string', description: 'Optional model id for this task only.' },
          permissionMode: { type: 'string', description: 'Optional permission mode for this task only, e.g. default or bypassPermissions.' },
        },
        required: ['task'],
      },
      summary: { zh: '把一项任务交给 WorkBuddy agent 执行。', en: 'Assign a task to a WorkBuddy agent.' },
    },
    {
      name: 'workbuddy_status',
      description: 'Check the state of WorkBuddy tasks without re-assigning them.',
      tags: ['speak'],
      parameters: { type: 'object', properties: { taskId: { type: 'string' } }, required: [] },
      summary: { zh: '查看 WorkBuddy 任务状态。', en: 'Check WorkBuddy task status.' },
    },
    {
      name: 'workbuddy_sessions',
      description: 'List WorkBuddy sessions with id, readable name, workspace, status and update time (metadata only). Call this first to decide which session a task belongs to; read history only if the name is not enough.',
      tags: ['speak'],
      parameters: {
        type: 'object',
        properties: {
          cwd: { type: 'string', description: 'Optional workspace path to narrow the list.' },
          limit: { type: 'number', description: 'Max sessions (default 20, max 50).' },
        },
        required: [],
      },
      summary: { zh: '列出 WorkBuddy 会话的名称、ID 与目录。', en: 'List WorkBuddy sessions with names, ids and workspaces.' },
    },
    {
      name: 'workbuddy_history',
      description: 'Read a WorkBuddy session\'s conversation a few messages at a time. Default returns the 2 most recent messages; use fromStart=true to see the original request, or before=<index> to page earlier. Call workbuddy_sessions first to find the session id.',
      tags: ['speak'],
      parameters: {
        type: 'object',
        properties: {
          sessionId: { type: 'string' },
          limit: { type: 'number', description: 'Messages to return (default 2, max 20).' },
          before: { type: 'number', description: 'Return messages before this index, paging toward earlier ones.' },
          fromStart: { type: 'boolean', description: 'Read from the beginning instead of the end.' },
        },
        required: ['sessionId'],
      },
      summary: { zh: '按需读取某个 WorkBuddy 会话的对话历史。', en: 'Read a WorkBuddy session\'s history on demand.' },
    },
    {
      name: 'workbuddy_followup',
      description: "Continue an existing WorkBuddy session: pass taskId for a task you assigned, or sessionId for any session from workbuddy_sessions (including one the human opened). Omit both to use the session set by workbuddy_switch. For a sessionId the transcript is imported first so CLI --resume continues it in place.",
      tags: ['speak'],
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'Task id from workbuddy_assign; takes priority.' },
          sessionId: { type: 'string', description: 'Session id from workbuddy_sessions.' },
          text: { type: 'string', maxLength: 20_000 },
        },
        required: ['text'],
      },
      summary: { zh: '向 WorkBuddy 会话追加指示（可按任务 ID 或会话 ID）。', en: 'Add a follow-up by task id or session id.' },
    },
    {
      name: 'workbuddy_switch',
      description: 'Set the WorkBuddy session the pet is focused on, by a session id from workbuddy_sessions. Records focus only, starts no CLI. A later workbuddy_followup with no target continues this session.',
      tags: ['speak'],
      parameters: {
        type: 'object',
        properties: { sessionId: { type: 'string' } },
        required: ['sessionId'],
      },
      summary: { zh: '切换桌宠当前关注的 WorkBuddy 会话。', en: 'Switch the focused WorkBuddy session.' },
    },
    {
      name: 'workbuddy_cancel',
      description: 'Cancel a running WorkBuddy task by task id.',
      tags: ['speak'],
      parameters: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] },
      summary: { zh: '取消正在运行的 WorkBuddy 任务。', en: 'Cancel a running WorkBuddy task.' },
    },
    {
      name: 'workbuddy_models',
      description: 'List the WorkBuddy models available on this machine and show the current selection. Call before workbuddy_set_model when unsure of the model id.',
      tags: ['speak'],
      parameters: { type: 'object', properties: {}, required: [] },
      summary: { zh: '查看 WorkBuddy 可用模型与当前模型。', en: 'List available WorkBuddy models and the current one.' },
    },
    {
      name: 'workbuddy_set_model',
      description: "Switch the WorkBuddy model for future tasks. Pass a model id from workbuddy_models, or 'default' to clear the override. The choice is saved across restarts.",
      tags: ['speak'],
      parameters: {
        type: 'object',
        properties: { model: { type: 'string', description: "Model id or 'default'." } },
        required: ['model'],
      },
      summary: { zh: '切换 WorkBuddy 任务使用的模型。', en: 'Switch the model used by WorkBuddy tasks.' },
    },
    {
      name: 'workbuddy_permissions',
      description: 'List available WorkBuddy permission modes and the current one, including bypassPermissions (full access). Call before workbuddy_set_permission when unsure of the mode id.',
      tags: ['speak'],
      parameters: { type: 'object', properties: {}, required: [] },
      summary: { zh: '查看 WorkBuddy 权限模式与当前选择。', en: 'List available WorkBuddy permission modes and the current one.' },
    },
    {
      name: 'workbuddy_set_permission',
      description: "Switch the WorkBuddy permission mode for future tasks. Pass a mode id from workbuddy_permissions (e.g. bypassPermissions for full access), or 'default' to restore normal permissions. The choice is saved across restarts.",
      tags: ['speak'],
      parameters: {
        type: 'object',
        properties: { mode: { type: 'string', description: "Mode id or 'default'." } },
        required: ['mode'],
      },
      summary: { zh: '切换 WorkBuddy 任务的权限模式。', en: 'Switch the permission mode used by WorkBuddy tasks.' },
    },
  ],
  events: [
    {
      type: `${BRIDGE_ID}.completed`,
      description: { zh: 'WorkBuddy 完成任务并发回结论，请用 pet_say 简要告知用户。', en: 'A WorkBuddy task finished; briefly notify the user with pet_say.' },
      trigger: 'flush',
    },
    {
      type: `${BRIDGE_ID}.error`,
      description: { zh: 'WorkBuddy 任务失败，请用 pet_say 简述原因。', en: 'A WorkBuddy task failed; briefly report the cause with pet_say.' },
      trigger: 'flush',
    },
  ],
};

export function workbuddyDefinition(assembly: BridgeAssembly = {}): WorldDefinition<WorkbuddyConfigSection> {
  return {
    id: BRIDGE_ID,
    get label() { return bridgeText(assembly.language?.()).label; },
    defaults: () => ({ ...DEFAULT_CONFIG }),
    describe: DESCRIBE,
    preflight: (ctx: WorldContext<WorkbuddyConfigSection>) => {
      if (typeof ctx.cfg.cliCommand === 'string' && !ctx.cfg.cliCommand.trim()) {
        throw new Error('WorkBuddy 命令不能为空');
      }
      const parallel = Number(ctx.cfg.maxParallel ?? 2);
      if (!Number.isInteger(parallel) || parallel < 1 || parallel > 8) throw new Error('并发任务数必须在 1–8 之间');
    },
    create: (ctx) => new WorkbuddyWorld({
      cfg: ctx.cfg,
      language: () => assembly.language?.() ?? 'zh',
      persist: (patch) => ctx.persist(patch),
    } satisfies WorkbuddyWorldOptions),
  };
}

export const WORKBUDDY_BRIDGE = workbuddyDefinition();

export { workbuddyConfigGroups };
export default WORKBUDDY_BRIDGE;
