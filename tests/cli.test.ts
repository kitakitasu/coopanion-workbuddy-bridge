import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AUTH_FILE, bridgeEnv, buildTaskArgs, CLI_HOME, resolveWorkbuddy,
} from '../src/cli.ts';
import { DEFAULT_CONFIG, resolveSection, resolveWorkspace } from '../src/config.ts';

const SH_WRAPPER = '#!/bin/sh\nbasedir=$(dirname "$(echo "$0" | sed -e \'s,\\\\,/,g\')")\nexec node "$basedir/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy" "$@"\n';
const CMD_WRAPPER = '@ECHO off\r\nSETLOCAL\r\n"%_prog%"  "%dp0%\\node_modules\\@tencent-ai\\codebuddy-code\\bin\\codebuddy" %*\r\n';

async function makeCliFixtures(dir: string): Promise<string> {
  const entry = join(dir, 'node_modules', '@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy');
  await mkdir(join(dir, 'node_modules', '@tencent-ai', 'codebuddy-code', 'bin'), { recursive: true });
  await writeFile(entry, 'console.log("cli entry")\n');
  return entry;
}

let cliDir: string;
let savedPath: string | undefined;

beforeEach(async () => {
  cliDir = await mkdtemp(join(tmpdir(), 'wb-cli-'));
  savedPath = process.env.PATH;
});

afterEach(async () => {
  if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
  await rm(cliDir, { recursive: true, force: true });
});

describe('buildTaskArgs', () => {
  it('starts a named session for a new task', () => {
    const args = buildTaskArgs({ task: 'fix the bug', sessionId: 'wb_abc', workspace: 'C:/work' });
    expect(args.slice(0, 5)).toEqual(['-p', '--output-format', 'json', '--session-id', 'wb_abc']);
    expect(args.at(-1)).toBe('fix the bug');
  });

  it('resumes a named session for a follow-up and adds optional flags', () => {
    const args = buildTaskArgs({
      task: 'continue', sessionId: 'wb_abc', workspace: 'C:/work',
      model: 'glm-5.1', agent: 'reviewer', permissionMode: 'acceptEdits', followup: true,
    });
    expect(args).toContain('--resume');
    expect(args).toContain('--model');
    expect(args).toContain('--agent');
    expect(args).toContain('--permission-mode');
    expect(args).not.toContain('--session-id');
  });

  it('uses -y for full access and omits permission flags for default', () => {
    const full = buildTaskArgs({
      task: 'go', sessionId: 'wb_abc', workspace: 'C:/work', permissionMode: 'bypassPermissions',
    });
    expect(full).toContain('-y');
    expect(full).not.toContain('--permission-mode');

    const def = buildTaskArgs({
      task: 'go', sessionId: 'wb_abc', workspace: 'C:/work', permissionMode: 'default',
    });
    expect(def).not.toContain('-y');
    expect(def).not.toContain('--permission-mode');
  });
});

describe('bridgeEnv', () => {
  it('uses a dedicated plain credential file and drops inherited desktop protection flags', () => {
    const saved = {
      mem: process.env.CODEBUDDY_CREDENTIALS_IN_MEMORY,
      policy: process.env.WORKBUDDY_AT_REST_ENCRYPTION,
      socket: process.env.CODEBUDDY_SIDECAR_CREDENTIAL_BOOTSTRAP_SOCKET,
    };
    try {
      process.env.CODEBUDDY_CREDENTIALS_IN_MEMORY = '1';
      process.env.WORKBUDDY_AT_REST_ENCRYPTION = 'fields';
      process.env.CODEBUDDY_SIDECAR_CREDENTIAL_BOOTSTRAP_SOCKET = '\\\\.\\pipe\\fake';
      const env = bridgeEnv();
      expect(env.CODEBUDDY_AUTH_FILE_PATH).toBe(AUTH_FILE);
      expect(env.CODEBUDDY_CONFIG_DIR).toBe(CLI_HOME);
      expect(env.CODEBUDDY_FORCE_LITE_WB_BUNDLE).toBe('1');
      expect(env.CODEBUDDY_CREDENTIALS_IN_MEMORY).toBeUndefined();
      expect(env.WORKBUDDY_AT_REST_ENCRYPTION).toBeUndefined();
      expect(env.CODEBUDDY_SIDECAR_CREDENTIAL_BOOTSTRAP_SOCKET).toBeUndefined();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        const name = key === 'mem' ? 'CODEBUDDY_CREDENTIALS_IN_MEMORY'
          : key === 'policy' ? 'WORKBUDDY_AT_REST_ENCRYPTION' : 'CODEBUDDY_SIDECAR_CREDENTIAL_BOOTSTRAP_SOCKET';
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    }
  });
});

describe.skipIf(process.platform !== 'win32')('resolveWorkbuddy npm-launcher handling (Windows)', () => {
  it('unwraps a .cmd launcher and runs its real node_modules entry', async () => {
    const entry = await makeCliFixtures(cliDir);
    await writeFile(join(cliDir, 'codebuddy.cmd'), CMD_WRAPPER, 'utf8');
    process.env.PATH = cliDir;
    const resolved = await resolveWorkbuddy({ ...DEFAULT_CONFIG, cliCommand: 'codebuddy' });
    expect(resolved.args).toContain(entry);
    expect(resolved.display).toContain('->');
  });

  it('unwraps an extensionless sh wrapper and runs its real node_modules entry', async () => {
    const entry = await makeCliFixtures(cliDir);
    await writeFile(join(cliDir, 'codebuddy'), SH_WRAPPER, 'utf8');
    process.env.PATH = cliDir;
    const resolved = await resolveWorkbuddy({ ...DEFAULT_CONFIG, cliCommand: 'codebuddy' });
    expect(resolved.args).toContain(entry);
  });

  it('prefers a .cmd launcher over an earlier-dir sh wrapper', async () => {
    const entry = await makeCliFixtures(cliDir);
    const shDir = join(cliDir, 'sh-first');
    const cmdDir = cliDir;
    await mkdir(shDir, { recursive: true });
    await writeFile(join(shDir, 'codebuddy'), SH_WRAPPER, 'utf8');
    await writeFile(join(cmdDir, 'codebuddy.cmd'), CMD_WRAPPER, 'utf8');
    process.env.PATH = `${shDir};${cmdDir}`;
    const resolved = await resolveWorkbuddy({ ...DEFAULT_CONFIG, cliCommand: 'codebuddy' });
    expect(resolved.args).toContain(entry);
  });

  it('falls back to cmd.exe when a .cmd has no extractable node entry', async () => {
    await writeFile(join(cliDir, 'codebuddy.cmd'), '@echo off\r\ncodebuddy "$@"\r\n', 'utf8');
    process.env.PATH = cliDir;
    const resolved = await resolveWorkbuddy({ ...DEFAULT_CONFIG, cliCommand: 'codebuddy' });
    expect(resolved.command.toLowerCase()).toMatch(/cmd\.exe|comspec/i);
    expect(resolved.args.some((a) => a.includes('codebuddy.cmd'))).toBe(true);
  });

  it('never hands a sh wrapper with no extractable entry to node', async () => {
    const sh = join(cliDir, 'codebuddy');
    await writeFile(sh, SH_WRAPPER.replace(/node_modules[^\s"]+/, 'node_modules/only-shim'), 'utf8');
    process.env.PATH = cliDir;
    const outcome = await resolveWorkbuddy({ ...DEFAULT_CONFIG, cliCommand: 'codebuddy' }).catch(() => null);
    if (outcome) {
      expect(outcome.command).not.toBe(sh);
      expect(outcome.args).not.toContain(sh);
    }
  });
});

describe('resolveWorkspace', () => {
  it('keeps only allowlisted paths', () => {
    const cfg = resolveSection({ ...DEFAULT_CONFIG, defaultWorkspace: 'C:/work/app', allowedWorkspaces: 'C:/work/app\nD:/other' });
    expect(resolveWorkspace(cfg, 'D:/other')).toEqual({ ok: true, path: 'D:/other' });
    expect(resolveWorkspace(cfg, 'C:/Windows').ok).toBe(false);
  });

  it('rejects when nothing is configured', () => {
    const cfg = resolveSection(DEFAULT_CONFIG);
    expect(resolveWorkspace(cfg).ok).toBe(false);
  });
});
