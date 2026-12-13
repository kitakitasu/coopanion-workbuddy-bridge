import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { bridgeEnv, CLI_HOME, resolveNode, resolveWorkbuddy } from './cli.ts';
import { HOOK_DIR, HOOK_RUNNER, type WorkbuddyConfigSection } from './config.ts';
import { LAUNCHERS, runtimeCommand } from '../hook-runtime.ts';

const exec = promisify(execFile);
const WINDOWS = process.platform === 'win32';

export interface CommandHook {
  type?: string;
  command?: string;
  args?: string[];
  commandWindows?: string;
  async?: boolean;
  timeout?: number;
}
export interface HookEntry { hooks?: CommandHook[] }
export interface HookStatus { installed: boolean; detail: string; runner: string }

export interface HookManagerOptions {
  dir?: string;
  settingsPath?: string;
  cfg?: WorkbuddyConfigSection;
  env?: NodeJS.ProcessEnv;
}

async function exists(file: string): Promise<boolean> {
  try { await access(file); return true; } catch { return false; }
}

async function readJson(file: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected a JSON object');
    return value as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

async function writeAtomic(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temp, text, { mode: 0o600 });
    await rename(temp, file);
  } finally { await rm(temp, { force: true }); }
}

export function hookTexts(hook: CommandHook | undefined): string[] {
  if (!hook) return [];
  const commands = [hook.command, hook.commandWindows, hook.args?.join(' ')].filter((value): value is string => Boolean(value));
  return commands.flatMap((command) => {
    const encoded = command.match(/-EncodedCommand\s+([A-Za-z0-9+/=]+)/);
    return encoded ? [command, Buffer.from(encoded[1], 'base64').toString('utf16le')] : [command];
  });
}

export function hookMatchesRunner(hook: CommandHook | undefined): boolean {
  return hookTexts(hook).some((text) => text.includes(HOOK_RUNNER));
}

export function entriesOf(settings: Record<string, unknown>, event: string): HookEntry[] {
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return [];
  const entries = (hooks as Record<string, unknown>)[event];
  if (!Array.isArray(entries)) return [];
  return entries.filter((entry): entry is HookEntry => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry));
}

/** Replace only our own hook, preserving every other hook the user or another plugin installed. */
export function mergeHookEntries(entries: HookEntry[], hook: CommandHook): HookEntry[] {
  let replaced = false;
  const next: HookEntry[] = [];
  for (const entry of entries) {
    const hooks = Array.isArray(entry.hooks) ? entry.hooks : [];
    if (hooks.some(hookMatchesRunner)) {
      replaced = true;
      next.push({ ...entry, hooks: [...hooks.filter((item) => !hookMatchesRunner(item)), { ...hook }] });
    } else {
      next.push(entry);
    }
  }
  if (!replaced) next.push({ hooks: [{ ...hook }] });
  return next;
}

export function withoutOurHook(entries: HookEntry[]): HookEntry[] {
  return entries
    .map((entry) => ({ ...entry, hooks: (Array.isArray(entry.hooks) ? entry.hooks : []).filter((item) => !hookMatchesRunner(item)) }))
    .filter((entry) => entry.hooks && entry.hooks.length > 0);
}

export class HookManager {
  readonly dir: string;
  readonly runner: string;
  readonly settingsPath: string;
  private readonly cfg?: WorkbuddyConfigSection;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: HookManagerOptions = {}) {
    this.env = options.env ?? process.env;
    this.dir = options.dir ?? this.env.COOPANION_WORKBUDDY_BRIDGE_HOME ?? HOOK_DIR;
    this.runner = join(this.dir, HOOK_RUNNER);
    // The CLI is always launched with CODEBUDDY_CONFIG_DIR=CLI_HOME, so its Stop/StopFailure
    // hooks are read from CLI_HOME/settings.json -- not from the desktop app's settings.json.
    const configDir = this.env.WORKBUDDY_CONFIG_DIR || this.env.CODEBUDDY_CONFIG_DIR || CLI_HOME;
    this.settingsPath = options.settingsPath ?? join(configDir, 'settings.json');
    this.cfg = options.cfg;
  }

  async status(): Promise<HookStatus> {
    let installed = false;
    if (await exists(this.runner)) {
      try {
        const settings = await readJson(this.settingsPath);
        const ours = (event: string) => entriesOf(settings, event).some((entry) => entry.hooks?.some(hookMatchesRunner));
        installed = ours('Stop') && ours('StopFailure');
      } catch { /* unreadable settings means not installed */ }
    }
    return { installed, detail: this.settingsPath, runner: this.runner };
  }

  async writeEndpoint(url: string, token: string): Promise<void> {
    await writeAtomic(join(this.dir, 'endpoint.json'), JSON.stringify({ url, token }, null, 2) + '\n');
  }

  async removeEndpoint(): Promise<void> {
    await rm(join(this.dir, 'endpoint.json'), { force: true });
  }

  async install(): Promise<HookStatus> {
    await writeAtomic(this.runner, await readFile(new URL('../hook.mjs', import.meta.url), 'utf8'));
    for (const name of LAUNCHERS) {
      await writeAtomic(join(this.dir, name), await readFile(new URL(`../${name}`, import.meta.url), 'utf8'));
    }
    const hint = await resolveNode(this.cfg).then((node) => node.command).catch(() => '');
    const command = runtimeCommand(this.runner, 'workbuddy', hint, WINDOWS);
    const hook: CommandHook = { type: 'command', command, async: false, timeout: 5 };
    const settings = await readJson(this.settingsPath);
    const hooks = (settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks))
      ? settings.hooks as Record<string, unknown> : {};
    for (const event of ['Stop', 'StopFailure']) {
      hooks[event] = mergeHookEntries(entriesOf(settings, event), hook);
    }
    await writeAtomic(this.settingsPath, JSON.stringify({ ...settings, hooks }, null, 2) + '\n');
    const status = await this.status();
    if (!status.installed) throw new Error('WorkBuddy hook 未能注册到 settings.json');
    return status;
  }

  /** Remove our hook from the desktop app's settings.json (older installs put it there by mistake). */
  async removeLegacyDesktopHooks(): Promise<boolean> {
    const desktop = join(homedir(), '.workbuddy', 'settings.json');
    if (desktop.toLowerCase() === this.settingsPath.toLowerCase()) return false;
    const settings = await readJson(desktop);
    const hooks = (settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks))
      ? settings.hooks as Record<string, unknown> : {};
    let changed = false;
    for (const event of ['Stop', 'StopFailure']) {
      const before = entriesOf(settings, event);
      const after = withoutOurHook(before);
      if (JSON.stringify(after) !== JSON.stringify(before)) { hooks[event] = after; changed = true; }
    }
    if (changed) await writeAtomic(desktop, JSON.stringify({ ...settings, hooks }, null, 2) + '\n');
    return changed;
  }

  async uninstall(): Promise<void> {
    const settings = await readJson(this.settingsPath);
    const hooks = (settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks))
      ? settings.hooks as Record<string, unknown> : {};
    for (const event of ['Stop', 'StopFailure']) {
      hooks[event] = withoutOurHook(entriesOf(settings, event));
    }
    await writeAtomic(this.settingsPath, JSON.stringify({ ...settings, hooks }, null, 2) + '\n');
    await this.removeEndpoint();
    for (const name of [HOOK_RUNNER, ...LAUNCHERS]) await rm(join(this.dir, name), { force: true });
  }

  /** Run a minimal WorkBuddy task so the installed native hook can report back. */
  async test(marker: string): Promise<string> {
    const cli = await resolveWorkbuddy(this.cfg);
    const prompt = `This is a completion-hook delivery test. Do not use tools, read files or change anything. Reply with exactly: ${marker}`;
    const args = ['-p', '--tools', '', prompt];
    try {
      const { stdout } = await exec(cli.command, [...cli.args, ...args], {
        timeout: 120_000, cwd: tmpdir(), windowsHide: true,
        env: bridgeEnv(),
      });
      return stdout.trim().slice(-2000);
    } catch (error) {
      const failure = error as Error & { stdout?: string; stderr?: string };
      throw new Error([failure.message, failure.stdout, failure.stderr].filter(Boolean).join('\n').slice(-2000));
    }
  }

  /** The module URL installed into WorkBuddy settings, kept for diagnostics. */
  moduleUrl(): string {
    return pathToFileURL(this.runner).href;
  }

  static packageDir(): string {
    return fileURLToPath(new URL('..', import.meta.url));
  }
}
