import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { WorkbuddyConfigSection } from './config.ts';
import { resolveSection } from './config.ts';
import { bridgeEnv, resolveWorkbuddy } from './cli.ts';

const run = promisify(execFile);

export interface ModelInfo {
  id: string;
  label: string;
}

/** Fallback list from WorkBuddy CLI --help. Runtime discovery keeps this fresh when possible. */
export const KNOWN_MODELS: readonly ModelInfo[] = [
  { id: 'hy4std', label: '混元标准' },
  { id: 'hy4flash-free', label: '混元闪速（免费）' },
  { id: 'hy4flash', label: '混元闪速' },
  { id: 'minimax-m4', label: 'MiniMax M4' },
  { id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash' },
  { id: 'glm-5.4', label: 'GLM 5.4' },
  { id: 'glm-5.3', label: 'GLM 5.3' },
  { id: 'glm-5.3-flash', label: 'GLM 5.3 Flash' },
  { id: 'glm-5.2', label: 'GLM 5.2' },
  { id: 'space-bunny', label: 'Space Bunny' },
  { id: 'minimax-m3.1-flash', label: 'MiniMax M3.1 Flash' },
  { id: 'kimi-k3.1-pro', label: 'Kimi K3.1 Pro' },
  { id: 'kimi-k3-1', label: 'Kimi K3-1' },
  { id: 'kimi-k2.8-preview', label: 'Kimi K2.8 Preview' },
  { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
  { id: 'step-5', label: 'Step 5' },
  { id: 'mimo-v2.6-pro', label: 'MiMo V2.6 Pro' },
];

/** Short names Coo may say instead of an exact CLI model id. */
const ALIASES: Record<string, string> = {
  hy4: 'hy4std',
  '混元': 'hy4std',
  '混元标准': 'hy4std',
  '闪速': 'hy4flash',
  '免费闪速': 'hy4flash-free',
  hy4free: 'hy4flash-free',
  glm54: 'glm-5.4',
  glm53: 'glm-5.3',
  glm52: 'glm-5.2',
  deepseek: 'deepseek-v4-pro',
  ds: 'deepseek-v4-pro',
  kimi: 'kimi-k3.1-pro',
  minimax: 'minimax-m4',
  step: 'step-5',
  mimo: 'mimo-v2.6-pro',
};

const RESET_WORDS = new Set(['default', 'auto', 'reset', 'none', '默认', '清除', '重置']);

/** 'GLM 5.4', 'glm-5.4' and 'glm5.4' all become 'glm54'. */
function canonical(value: string): string {
  return value.toLowerCase().replace(/[\s_.-]/g, '');
}

export type ModelChoice =
  | { ok: true; model: string; known: boolean }
  | { ok: false; reason: string };

/**
 * Accept an exact model id, a short alias, or 'default' to clear the override.
 * Unknown but well-formed ids are passed through so new CLI models work without a plugin update.
 */
export function resolveModelInput(input: unknown): ModelChoice {
  if (input === undefined || input === null) return { ok: true, model: '', known: true };
  if (typeof input !== 'string') return { ok: false, reason: '模型参数必须是字符串。' };
  const raw = input.trim();
  if (!raw) return { ok: true, model: '', known: true };
  const lower = raw.toLowerCase();
  if (RESET_WORDS.has(lower)) return { ok: true, model: '', known: true };

  const knownIds = new Set(KNOWN_MODELS.map((model) => model.id.toLowerCase()));
  if (knownIds.has(lower)) return { ok: true, model: lower, known: true };

  const canon = canonical(raw);
  const alias = ALIASES[lower] ?? ALIASES[canon];
  if (alias) return { ok: true, model: alias, known: true };

  const compactId = KNOWN_MODELS.find((model) => canonical(model.id) === canon);
  if (compactId) return { ok: true, model: compactId.id, known: true };

  if (/^[a-z0-9][a-z0-9._-]{1,63}$/.test(lower)) return { ok: true, model: lower, known: false };
  return { ok: false, reason: `无法识别模型 ${JSON.stringify(raw)}；先调用 workbuddy_models 查看可用 ID。` };
}

export function parseModelHelp(text: string): string[] {
  const match = text.match(/Currently supported:\s*\(([^)]+)\)/i);
  if (!match) return [];
  return [...new Set(match[1]
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item) => /^[a-z0-9][a-z0-9._-]*$/.test(item)))];
}

let cached: { key: string; at: number; ids: string[] } | null = null;
const CACHE_MS = 10 * 60_000;

export function clearModelCache(): void {
  cached = null;
}

/** Read model ids from the installed CLI's --help output; falls back to the built-in list on error. */
export async function discoverModels(cfg?: WorkbuddyConfigSection, timeoutMs = 8000): Promise<string[]> {
  const section = resolveSection(cfg);
  const key = `${section.cliCommand}|${section.nodeBinary}`;
  if (cached && cached.key === key && Date.now() - cached.at < CACHE_MS) return cached.ids;
  const cli = await resolveWorkbuddy(section);
  const { stdout, stderr } = await run(cli.command, [...cli.args, '--help'], {
    env: bridgeEnv(),
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 2_000_000,
  });
  const ids = parseModelHelp(`${stdout}\n${stderr}`);
  if (!ids.length) throw new Error('CLI 帮助里没有找到模型列表');
  cached = { key, at: Date.now(), ids };
  return ids;
}

export function formatModels(current: string, discovered: readonly string[] = []): string {
  const ids = [...new Set([...KNOWN_MODELS.map((model) => model.id), ...discovered])];
  const lines = ids.map((id) => {
    const info = KNOWN_MODELS.find((model) => model.id === id);
    const marker = id === current ? '*' : ' ';
    return `${marker} ${id}${info ? `  ${info.label}` : ''}`;
  });
  return [`当前模型：${current || 'WorkBuddy 默认'}`, '可用模型（* 为当前）：', ...lines].join('\n');
}
