import { describe, expect, it } from 'vitest';
import { AUTH_FILE, bridgeEnv, buildTaskArgs, CLI_HOME } from '../src/cli.ts';
import { DEFAULT_CONFIG, resolveSection, resolveWorkspace } from '../src/config.ts';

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
