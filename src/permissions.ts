/**
 * WorkBuddy permission modes that the bridge can choose from.
 * These mirror the CLI's `--permission-mode` choices; bypassPermissions maps to `-y`
 * in headless mode so it actually takes effect (see cli.ts buildTaskArgs).
 */

export interface PermissionInfo {
  id: string;
  label: string;
  description: string;
}

export const PERMISSION_CHOICES: readonly PermissionInfo[] = [
  { id: 'default', label: '默认权限', description: '需要确认的操作会按 WorkBuddy 默认策略处理；无头任务里未授权的操作会被拒绝。' },
  { id: 'acceptEdits', label: '接受编辑', description: '自动接受文件编辑，其余敏感操作仍需确认。' },
  { id: 'dontAsk', label: '不再询问', description: '尽量不打断询问，按已授予的权限继续执行。' },
  { id: 'plan', label: '计划模式', description: '只做规划不执行改动。' },
  { id: 'bypassPermissions', label: '允许完全访问', description: '跳过权限确认，可自由读写文件与执行命令；仅在你配置的白名单目录里使用。' },
];

/** Reset words that clear a persisted override back to the CLI default. */
const RESET_WORDS = new Set(['default', 'auto', 'reset', 'none', '默认', '清除', '重置']);

/** Friendly names Coo may say for each mode. */
const ALIASES: Record<string, string> = {
  fullaccess: 'bypassPermissions',
  'full access': 'bypassPermissions',
  '完全访问': 'bypassPermissions',
  '完全': 'bypassPermissions',
  bypass: 'bypassPermissions',
  yolo: 'bypassPermissions',
  '跳过确认': 'bypassPermissions',
  accept: 'acceptEdits',
  '接受编辑': 'acceptEdits',
  edits: 'acceptEdits',
  dontask: 'dontAsk',
  '不再询问': 'dontAsk',
  plan: 'plan',
  '计划': 'plan',
};

const VALID_IDS = new Set(PERMISSION_CHOICES.map((mode) => mode.id));

export type PermissionChoice =
  | { ok: true; mode: string }
  | { ok: false; reason: string };

/**
 * Accept an exact mode id or a friendly alias. 'default'/reset words clear to ''.
 * Empty string means "use the CLI default" and is always valid.
 */
export function resolvePermissionInput(input: unknown): PermissionChoice {
  if (input === undefined || input === null) return { ok: true, mode: '' };
  if (typeof input !== 'string') return { ok: false, reason: '权限模式参数必须是字符串。' };
  const raw = input.trim();
  if (!raw) return { ok: true, mode: '' };
  const lower = raw.toLowerCase();
  if (RESET_WORDS.has(lower)) return { ok: true, mode: '' };

  // Exact id (case-insensitive on the canonical form).
  const exact = PERMISSION_CHOICES.find((mode) => mode.id.toLowerCase() === lower);
  if (exact) return { ok: true, mode: exact.id };

  const alias = ALIASES[raw] ?? ALIASES[lower] ?? ALIASES[raw.replace(/[\s_-]+/g, '')] ?? ALIASES[lower.replace(/[\s_-]+/g, '')];
  if (alias) return { ok: true, mode: alias };

  return { ok: false, reason: `无法识别权限模式 ${JSON.stringify(raw)}；先调用 workbuddy_permissions 查看可选模式。` };
}

export function isValidPermission(mode: string): boolean {
  return mode === '' || VALID_IDS.has(mode);
}

export function permissionLabel(mode: string): string {
  if (!mode) return 'WorkBuddy 默认';
  const info = PERMISSION_CHOICES.find((item) => item.id === mode);
  return info ? `${info.id}（${info.label}）` : mode;
}

export function formatPermissions(current: string): string {
  const lines = PERMISSION_CHOICES.map((mode) => {
    const marker = mode.id === current || (!current && mode.id === 'default') ? '*' : ' ';
    return `${marker} ${mode.id}  ${mode.label}：${mode.description}`;
  });
  return [
    `当前权限模式：${permissionLabel(current)}`,
    '可选模式（* 为当前）：',
    ...lines,
    '',
    '提示：bypassPermissions（允许完全访问）在无头任务里会用 -y 跳过权限确认，请只在白名单目录里使用。',
  ].join('\n');
}
