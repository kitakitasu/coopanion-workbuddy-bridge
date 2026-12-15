import { execFile } from 'node:child_process';
import { access, readFile, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { WorkbuddyConfigSection } from './config.ts';
import { resolveSection } from './config.ts';

const run = promisify(execFile);

/** Dedicated CLI home: keeps the bridge's standalone login separate from the desktop app. */
export const CLI_HOME = join(homedir(), '.coopanion', 'workbuddy-bridge', 'cli-home');

/**
 * Standalone CLIs cannot decrypt the desktop app's protected auth file (AtRestEncryption
 * missing-key). Point the CLI at its own plain credential file instead; the login gateway
 * writes it and every task process reads it.
 */
export const AUTH_FILE = join(CLI_HOME, 'auth', 'workbuddy-bridge.info');

/** Env required for a standalone WorkBuddy CLI to launch and reuse its own login. */
export function bridgeEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '',
    CODEBUDDY_FORCE_LITE_WB_BUNDLE: '1',
    CODEBUDDY_CONFIG_DIR: CLI_HOME,
    CODEBUDDY_AUTH_FILE_PATH: AUTH_FILE,
    ...extra,
  } as Record<string, string>;
  // Inherited desktop flags would force memory-only credentials or the encrypted write policy.
  delete env.CODEBUDDY_CREDENTIALS_IN_MEMORY;
  delete env.WORKBUDDY_AT_REST_ENCRYPTION;
  for (const key of [
    'CODEBUDDY_SIDECAR_READY_SOCKET',
    'CODEBUDDY_SIDECAR_CREDENTIAL_BOOTSTRAP_SOCKET',
    'CODEBUDDY_SIDECAR_READY_TOKEN',
    'CODEBUDDY_SIDECAR_READY_SESSION_ID',
    'CODEBUDDY_RUNTIME_INSTANCE_ID',
  ]) delete env[key];
  return env;
}

export interface NodeResolution { command: string; display: string }
export interface CliResolution { command: string; args: string[]; display: string }
export interface TaskArgsOptions {
  task: string;
  sessionId: string;
  workspace: string;
  model?: string;
  agent?: string;
  /** Validated mode id from config or a tool call; 'bypassPermissions' maps to -y. */
  permissionMode?: string;
  followup?: boolean;
}

async function usable(command: string): Promise<boolean> {
  try {
    const { stdout } = await run(command, ['-p', 'process.versions.node'], { timeout: 5000, windowsHide: true });
    const major = Number(stdout.trim().split('.')[0]);
    return Number.isFinite(major) && major >= 18;
  } catch { return false; }
}

async function exists(file: string): Promise<boolean> {
  try { await access(file, constants.F_OK); return true; } catch { return false; }
}

/**
 * npm's extensionless Windows bin is a POSIX sh wrapper starting with `#!/bin/sh`
 * and a `basedir=$(dirname ...)` line. Running it with node throws a SyntaxError.
 * Detect it before we ever hand a file to node.
 */
async function isShellWrapper(file: string): Promise<boolean> {
  try {
    const head = (await readFile(file, 'utf8')).slice(0, 1024);
    return /^#!\s*\/bin\/(?:ba)?sh\b/m.test(head) || /basedir=\$\(dirname/.test(head);
  } catch { return false; }
}

/**
 * npm installers write launchers that delegate to a real JS entry under
 * `node_modules/<scope>/<pkg>/bin/<name>`:
 *   - <name>       POSIX sh wrapper (`#!/bin/sh`, `basedir=$(dirname ...)`)
 *   - <name>.cmd   Windows batch (`SET "_prog=..." ... "%_prog%" "%dp0%\node_modules\..." %*`)
 * Node cannot spawn a .cmd directly (EINVAL) and must not run a sh wrapper as JS.
 * Extract that inner entry so we can launch it with node, bypassing the launcher.
 */
async function resolveCliEntry(launcher: string): Promise<string | null> {
  try {
    const text = (await readFile(launcher, 'utf8')).slice(0, 4096);
    // Match paths like node_modules/@tencent-ai/codebuddy-code/bin/codebuddy
    // with either slash direction, optionally quoted.
    const match = text.match(/node_modules[\\/](?:@[^\\/]+[\\/])?[^"'\s\\/]+[\\/](?:bin|dist|cli)[\\/][^"'\s\\/]+/i)
      ?? text.match(/node_modules[\\/][^\r\n"']+/i);
    if (!match) return null;
    const rel = match[0].replace(/[\\/]+/g, '/');
    const entry = resolve(dirname(launcher), rel);
    return await exists(entry) ? entry : null;
  } catch { return null; }
}

async function managedNodeDirs(): Promise<string[]> {
  const roots = [
    join(homedir(), '.workbuddy', 'binaries', 'node', 'versions'),
    join(process.env.LOCALAPPDATA ?? '', 'Programs', 'WorkBuddy', 'binaries', 'node', 'versions'),
  ].filter(Boolean);
  const found: string[] = [];
  for (const root of roots) {
    try {
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        found.push(join(root, entry.name, process.platform === 'win32' ? 'node.exe' : 'node'));
      }
    } catch { /* no managed runtime here */ }
  }
  return found.sort().reverse();
}

/** Find a standalone Node that can run the WorkBuddy CLI. Electron's own node cannot. */
export async function resolveNode(cfg?: WorkbuddyConfigSection): Promise<NodeResolution> {
  const section = resolveSection(cfg);
  const candidates: string[] = [];
  const push = (value: string | undefined) => { if (value && !candidates.includes(value)) candidates.push(value); };
  push(section.nodeBinary);
  push(process.env.COOPANION_HOOK_NODE);
  push(process.env.NODE_BINARY);
  push(process.env.npm_node_execpath);
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    push(join(dir, process.platform === 'win32' ? 'node.exe' : 'node'));
  }
  for (const dir of await managedNodeDirs()) push(dir);
  for (const candidate of candidates) {
    if (await usable(candidate)) return { command: candidate, display: candidate };
  }
  throw new Error('找不到可运行的独立 Node.js 18+。请在配置里填写 nodeBinary。');
}

/**
 * Windows npm installs BOTH an extensionless POSIX sh wrapper (`codebuddy`, starting
 * with `#!/bin/sh`) and a real `codebuddy.cmd`. Running the extensionless one through
 * node throws a SyntaxError on `basedir=$(dirname ...)`. Try native executable
 * suffixes first so the sh wrapper is never picked on Windows.
 */
function cliCandidates(name: string): string[] {
  return process.platform === 'win32'
    ? [`${name}.cmd`, `${name}.exe`, `${name}.bat`, name]
    : [name];
}

async function findOnPath(name: string): Promise<string | null> {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  // Candidate outermost: a .cmd in a later PATH dir must beat an extensionless sh
  // wrapper in an earlier dir, otherwise the broken wrapper is still returned.
  for (const candidate of cliCandidates(name)) {
    for (const dir of dirs) {
      const file = join(dir, candidate);
      if (await exists(file)) return file;
    }
  }
  return null;
}

function cliScriptCandidates(): string[] {
  const rows: string[] = [];
  const local = process.env.LOCALAPPDATA;
  if (local) {
    const versions = join(local, 'Programs', 'WorkBuddy', 'versions');
    rows.push(versions);
  }
  const configDir = process.env.WORKBUDDY_CONFIG_DIR || process.env.CODEBUDDY_CONFIG_DIR || join(homedir(), '.workbuddy');
  rows.push(join(configDir, 'cli'));
  return rows;
}

async function managedCliScripts(): Promise<string[]> {
  const scripts: string[] = [];
  for (const root of cliScriptCandidates()) {
    let dirs: string[] = [];
    try {
      dirs = (await readdir(root, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(root, entry.name))
        .sort().reverse();
    } catch { dirs = [root]; }
    for (const dir of dirs) {
      for (const suffix of [
        'resources/app.asar.unpacked/cli/bin/codebuddy',
        'resources/app.asar.unpacked/cli/bin/workbuddy',
        'resources/app.asar.unpacked/cli/bin/cbc',
        'bin/codebuddy',
        'bin/workbuddy',
        'bin/cbc',
      ]) {
        const file = join(dir, suffix);
        if (await exists(file)) scripts.push(file);
      }
    }
  }
  return scripts;
}

/** Resolve the CLI, preferring the config, then PATH, then the managed WorkBuddy installation. */
export async function resolveWorkbuddy(cfg?: WorkbuddyConfigSection): Promise<CliResolution> {
  const section = resolveSection(cfg);
  const custom = section.cliCommand;
  const names = isAbsolute(custom) || custom.includes('/') || custom.includes('\\')
    ? [resolve(custom)]
    : [...new Set([custom, 'workbuddy', 'codebuddy', 'cbc'])];
  for (const name of names) {
    const found = isAbsolute(name) || name.includes('/') || name.includes('\\') ? (await exists(name) ? name : null) : await findOnPath(name);
    if (!found) continue;
    const bare = found.toLowerCase();

    // A native executable can be spawned directly with no wrapper.
    if (bare.endsWith('.exe')) return { command: found, args: [], display: found };

    // npm launchers (.cmd batch / extensionless sh wrapper) point at a real JS entry.
    // Launch that entry with node instead of spawning the .cmd (EINVAL on Windows) or
    // feeding the sh wrapper to node (SyntaxError).
    const wrapped = bare.endsWith('.cmd') || bare.endsWith('.bat') || await isShellWrapper(found);
    if (wrapped) {
      const entry = await resolveCliEntry(found);
      if (entry) {
        const node = await resolveNode(cfg);
        return { command: node.command, args: [entry], display: `${found} -> ${entry}` };
      }
      // A .cmd with no extractable entry can still be run through cmd.exe.
      if (bare.endsWith('.cmd') || bare.endsWith('.bat')) {
        const comspec = process.env.ComSpec || 'cmd.exe';
        return { command: comspec, args: ['/d', '/s', '/c', `"${found}"`], display: found };
      }
      // A sh wrapper we cannot unwrap must not be handed to node.
      continue;
    }

    // Plain JS entry (no extension but real script): run via node as before.
    const node = await resolveNode(cfg);
    return { command: node.command, args: [found], display: found };
  }
  for (const script of await managedCliScripts()) {
    const node = await resolveNode(cfg);
    return { command: node.command, args: [script], display: script };
  }
  throw new Error(`找不到 WorkBuddy CLI（已尝试 ${names.join(', ')} 与受管安装目录）。请在配置里填写 cliCommand。`);
}

export function buildTaskArgs(options: TaskArgsOptions): string[] {
  const args = ['-p', '--output-format', 'json'];
  if (options.followup) args.push('--resume', options.sessionId);
  else args.push('--session-id', options.sessionId);
  if (options.model) args.push('--model', options.model);
  if (options.agent) args.push('--agent', options.agent);
  if (options.permissionMode === 'bypassPermissions') {
    // In headless (-p) mode --permission-mode alone does not bypass prompts; -y does.
    args.push('-y');
  } else if (options.permissionMode && options.permissionMode !== 'default') {
    args.push('--permission-mode', options.permissionMode);
  }
  args.push(options.task);
  return args;
}
