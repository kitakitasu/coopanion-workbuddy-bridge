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

function msg(role: 'user' | 'assistant', text: string, ts: number): string {
  return JSON.stringify({ type: 'message', role, timestamp: ts, content: [{ text }] });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wb-world-sessions-'));
  dbPath = join(dir, 'workbuddy.db');
  projectsDir = join(dir, 'projects');
  await mkdir(join(projectsDir, 'C-work'), { recursive: true });
  const { DatabaseSync } = require('node:sqlite') as unknown as {
    DatabaseSync: new (path: string) => { prepare(sql: string): { run(...a: unknown[]): unknown }; close(): void };
  };
  const db = new DatabaseSync(dbPath);
  db.prepare(`CREATE TABLE sessions (
    id TEXT PRIMARY KEY, cwd TEXT, title TEXT, custom_title TEXT, status TEXT,
    model TEXT, last_activity_at INTEGER, updated_at INTEGER, deleted_at INTEGER
  )`).run();
  db.prepare(`INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('wb_1', 'C:/work', '脏助手回复', null, 'completed', 'glm', 1000, 1000, null);
  db.close();
  await writeFile(join(projectsDir, 'C-work', 'wb_1.jsonl'),
    [msg('user', '最初的需求怎么写', 1), msg('assistant', '好的', 2)].join('\n'));
});

afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function makeWorld(scope: 'allowed' | 'all' = 'allowed') {
  const cfg: WorkbuddyConfigSection = {
    ...DEFAULT_CONFIG,
    defaultWorkspace: 'C:/work',
    allowedWorkspaces: 'C:/work',
    sessionScope: scope,
  };
  return new WorkbuddyWorld({
    cfg,
    persist: vi.fn(),
    modelLister: async () => [],
    sessionCatalogPaths: { dbPath, projectsDir },
  });
}

function tool(world: WorkbuddyWorld, name: string) {
  const found = world.tools().find((item) => item.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

describe('WorkbuddyWorld session tools', () => {
  it('registers both sessions and history tools', () => {
    const names = makeWorld().tools().map((t) => t.name);
    expect(names).toContain('workbuddy_sessions');
    expect(names).toContain('workbuddy_history');
  });

  it('workbuddy_sessions returns the readable topic from the transcript', async () => {
    const output = String(await tool(makeWorld(), 'workbuddy_sessions').handler({}, undefined));
    expect(output).toContain('wb_1');
    expect(output).toContain('最初的需求怎么写');
    expect(output).not.toContain('脏助手回复');
  });

  it('workbuddy_sessions honours scope=all through env prompt variable', async () => {
    const world = makeWorld('all');
    const vars = await world.envPromptVars();
    expect(vars['workbuddy.sessionScope']).toBe('all');
  });

  it('workbuddy_history reads the newest messages with fromStart option', async () => {
    const history = tool(makeWorld(), 'workbuddy_history');
    const recent = String(await history.handler({ sessionId: 'wb_1' }, undefined));
    expect(recent).toContain('[用户]');
    const fromStart = String(await history.handler({ sessionId: 'wb_1', fromStart: true }, undefined));
    expect(fromStart).toContain('最初的需求怎么写');
  });

  it('workbuddy_history rejects an unknown session', async () => {
    const output = String(await tool(makeWorld(), 'workbuddy_history').handler({ sessionId: 'missing' }, undefined));
    expect(output).toContain('读取对话历史失败');
  });
});
