import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
import { DEFAULT_CONFIG, type WorkbuddyConfigSection } from '../src/config.ts';
import { WorkbuddyWorld } from '../src/world.ts';

let dir: string;
let dbPath: string;
let projectsDir: string;
let cliHome: string;

function msg(role: 'user' | 'assistant', text: string, ts: number): string {
  return JSON.stringify({ type: 'message', role, timestamp: ts, content: [{ text }] });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wb-resume-'));
  dbPath = join(dir, 'workbuddy.db');
  projectsDir = join(dir, 'projects');
  cliHome = join(dir, 'cli-home');
  await mkdir(join(projectsDir, 'C-work'), { recursive: true });
  const { DatabaseSync } = require('node:sqlite') as unknown as {
    DatabaseSync: new (path: string) => { prepare(sql: string): { run(...a: unknown[]): unknown }; close(): void };
  };
  const db = new DatabaseSync(dbPath);
  db.prepare(`CREATE TABLE sessions (
    id TEXT PRIMARY KEY, cwd TEXT, title TEXT, custom_title TEXT, status TEXT,
    model TEXT, last_activity_at INTEGER, updated_at INTEGER, deleted_at INTEGER
  )`).run();
  const now = Date.now();
  db.prepare(`INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('desk-abc', 'C:/work', '整理待办', null, 'active', 'glm-5.4', now, now, null);
  db.prepare(`INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('desk-out', 'D:/private', '私密会话', null, 'active', 'hy', now, now, null);
  db.close();
  await writeFile(join(projectsDir, 'C-work', 'desk-abc.jsonl'),
    [msg('user', '把待办整理成表格', 1), msg('assistant', '好的', 2)].join('\n'));
});

afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function makeWorld() {
  const cfg: WorkbuddyConfigSection = {
    ...DEFAULT_CONFIG,
    defaultWorkspace: 'C:/work',
    allowedWorkspaces: 'C:/work',
  };
  const world = new WorkbuddyWorld({
    cfg,
    persist: vi.fn(),
    modelLister: async () => [],
    sessionCatalogPaths: { dbPath, projectsDir },
    sessionImportPaths: { projectsDir, cliHome },
  });
  // White-box inject a stub runner so the success path can be tested without
  // spawning the real CLI / installing hooks.
  const stub = {
    hasTask: vi.fn((id: string) => id === 'wb_known'),
    followup: vi.fn((id: string) => `原任务续接 ${id}`),
    followupExternal: vi.fn(() => '已把追加指示排入会话'),
  };
  (world as unknown as { runner: unknown }).runner = stub;
  return { world, stub };
}

function tool(world: WorkbuddyWorld, name: string) {
  const found = world.tools().find((item) => item.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

describe('workbuddy_followup session resolution', () => {
  it('uses the original task path when taskId is a known bridge task', async () => {
    const { world, stub } = makeWorld();
    const out = String(await tool(world, 'workbuddy_followup').handler({ taskId: 'wb_known', text: '继续' }, undefined));
    expect(out).toContain('原任务续接');
    expect(stub.followup).toHaveBeenCalledWith('wb_known', '继续');
    expect(stub.followupExternal).not.toHaveBeenCalled();
  });

  it('continues a desktop session by sessionId, importing its transcript first', async () => {
    const { world, stub } = makeWorld();
    const out = String(await tool(world, 'workbuddy_followup').handler({ sessionId: 'desk-abc', text: '再补一版' }, undefined));
    expect(out).toContain('已把追加指示排入会话');
    expect(stub.followupExternal).toHaveBeenCalledWith(
      'desk-abc', '再补一版', 'C:/work', 'glm-5.4', 'default',
    );
  });

  it('refuses to continue a session outside the allowlist', async () => {
    const { world, stub } = makeWorld();
    const out = String(await tool(world, 'workbuddy_followup').handler({ sessionId: 'desk-out', text: '继续' }, undefined));
    expect(out).toContain('续接失败');
    expect(out).toContain('白名单');
    expect(stub.followupExternal).not.toHaveBeenCalled();
  });

  it('falls back to the focused session when no target is given', async () => {
    const { world, stub } = makeWorld();
    await tool(world, 'workbuddy_switch').handler({ sessionId: 'desk-abc' }, undefined);
    const vars = await world.envPromptVars();
    expect(vars['workbuddy.focus']).toContain('desk-abc');
    await tool(world, 'workbuddy_followup').handler({ text: '继续' }, undefined);
    expect(stub.followupExternal).toHaveBeenCalled();
  });

  it('reports clearly when there is no target at all', async () => {
    const { world } = makeWorld();
    const out = String(await tool(world, 'workbuddy_followup').handler({ text: '继续' }, undefined));
    expect(out).toContain('没有指定会话');
  });
});

describe('workbuddy_switch', () => {
  it('sets focus for a valid session', async () => {
    const { world } = makeWorld();
    const out = String(await tool(world, 'workbuddy_switch').handler({ sessionId: 'desk-abc' }, undefined));
    expect(out).toContain('已切换到会话 desk-abc');
    expect(out).toContain('把待办整理成表格');
  });

  it('rejects an unknown session', async () => {
    const { world } = makeWorld();
    const out = String(await tool(world, 'workbuddy_switch').handler({ sessionId: 'nope' }, undefined));
    expect(out).toContain('切换失败');
  });
});
