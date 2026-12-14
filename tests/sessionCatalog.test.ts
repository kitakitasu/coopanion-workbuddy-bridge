import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
import {
  cleanTitle,
  findSessionFile,
  formatHistory,
  formatSessions,
  getSession,
  listSessions,
  readHistory,
  userMessageText,
} from '../src/sessionCatalog.ts';

interface Ctx {
  dir: string;
  dbPath: string;
  projectsDir: string;
}

let ctx: Ctx;

function message(role: 'user' | 'assistant', text: string, ts: number): string {
  return JSON.stringify({
    type: 'message', role, timestamp: ts,
    content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
  });
}

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wb-catalog-'));
  const dbPath = join(dir, 'workbuddy.db');
  const projectsDir = join(dir, 'projects');
  await mkdir(join(projectsDir, 'C-work'), { recursive: true });
  await mkdir(join(projectsDir, 'D-other'), { recursive: true });
  const { DatabaseSync } = require('node:sqlite') as unknown as {
    DatabaseSync: new (path: string) => { prepare(sql: string): { run(...a: unknown[]): unknown }; close(): void };
  };
  const db = new DatabaseSync(dbPath);
  db.prepare(`CREATE TABLE sessions (
    id TEXT PRIMARY KEY, cwd TEXT, title TEXT, custom_title TEXT, status TEXT,
    model TEXT, last_activity_at INTEGER, updated_at INTEGER, deleted_at INTEGER
  )`).run();
  const now = Date.now();
  // In-allowlist bridge session with a topic from the first user message.
  db.prepare(`INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('wb_aaa', 'C:/work', '最后的助手回复开头', null, 'completed', 'glm', now, now, null);
  // In-allowlist desktop session with a custom title.
  db.prepare(`INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('desk-1', 'C:/work/sub', '脏标题', '插件开发会话', 'active', 'hy', now - 1000, now - 1000, null);
  // Out-of-allowlist session.
  db.prepare(`INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('desk-out', 'D:/other', '私密会话', null, 'active', 'hy', now - 2000, now - 2000, null);
  // Deleted session.
  db.prepare(`INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('wb_deleted', 'C:/work', '已删除', null, 'active', 'hy', now, now, now);
  db.close();

  await writeFile(join(projectsDir, 'C-work', 'wb_aaa.jsonl'),
    [message('user', '帮我给插件加一个新功能', 1), message('assistant', '好的', 2),
      message('user', '第二点需求', 3), message('assistant', '收到', 4)].join('\n'));
  await writeFile(join(projectsDir, 'C-work', 'desk-1.jsonl'),
    [message('user', '我们照之前那样提需求', 10), message('assistant', '明白', 11)].join('\n'));
  await writeFile(join(projectsDir, 'D-other', 'desk-out.jsonl'),
    [message('user', '不要在白名单里显示', 20), message('assistant', 'ok', 21)].join('\n'));

  ctx = { dir, dbPath, projectsDir };
});

afterEach(async () => {
  await rm(ctx.dir, { recursive: true, force: true });
});

describe('cleanTitle', () => {
  it('strips markdown and newlines from dirty titles', () => {
    expect(cleanTitle('## 1. 日志文件\n\n| 文件 | 大小 |')).toBe('1. 日志文件');
    expect(cleanTitle('`代码` **标题** 结束')).toBe('代码 标题 结束');
    expect(cleanTitle(null)).toBe('');
  });
});

describe('userMessageText', () => {
  it('extracts the real user_query and drops injected reminders', () => {
    const raw = '<system-reminder data-role="user-context">some context</system-reminder>\n\n<user_query>帮我加个功能</user_query>';
    expect(userMessageText(raw)).toBe('帮我加个功能');
  });

  it('falls back to plain text without wrappers', () => {
    expect(userMessageText('普通需求')).toBe('普通需求');
  });
});

describe('findSessionFile', () => {
  it('finds a transcript by session id regardless of slug', async () => {
    const found = await findSessionFile('desk-1', ctx.projectsDir);
    expect(found).toContain('desk-1.jsonl');
    expect(await findSessionFile('missing', ctx.projectsDir)).toBeNull();
  });
});

describe('listSessions', () => {
  it('defaults to allowed scope: excludes out-of-allowlist and deleted sessions', async () => {
    const result = await listSessions({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, allowed: ['C:/work'] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.total).toBe(2);
    expect(result.sessions.map((s) => s.id)).not.toContain('desk-out');
    expect(result.sessions.map((s) => s.id)).not.toContain('wb_deleted');
  });

  it('derives a readable name from the first user message, not the dirty title', async () => {
    const result = await listSessions({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, allowed: ['C:/work'] });
    if (!result.ok) throw new Error(result.reason);
    const wb = result.sessions.find((s) => s.id === 'wb_aaa');
    expect(wb?.name).toContain('帮我给插件加一个新功能');
    expect(wb?.name).not.toContain('最后的助手回复');
    expect(wb?.source).toBe('bridge');
    expect(wb?.messageCount).toBe(4);
  });

  it('shows all sessions including out-of-allowlist when scope=all', async () => {
    const result = await listSessions({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, allowed: ['C:/work'], scope: 'all' });
    if (!result.ok) throw new Error(result.reason);
    expect(result.sessions.map((s) => s.id)).toContain('desk-out');
  });

  it('formats metadata without message bodies', () => {
    const text = formatSessions({
      ok: true, scope: 'allowed', total: 1,
      sessions: [{ id: 'wb_aaa', name: '主题', cwd: 'C:/work', status: 'done', model: 'glm', updatedAt: 0, source: 'bridge', topic: '主题', messageCount: 4 }],
    });
    expect(text).toContain('wb_aaa');
    expect(text).toContain('主题');
    expect(text).not.toContain('最后的助手回复');
    expect(text).toContain('workbuddy_history');
  });
});

describe('getSession', () => {
  it('returns a single session detail with cwd/model and transcript flag', async () => {
    const result = await getSession({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, allowed: ['C:/work'], sessionId: 'wb_aaa' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.session.id).toBe('wb_aaa');
    expect(result.session.cwd).toBe('C:/work');
    expect(result.session.model).toBe('glm');
    expect(result.session.hasTranscript).toBe(true);
    expect(result.session.name).toContain('帮我给插件加一个新功能');
  });

  it('does not require a permission_mode column in older schemas', async () => {
    const result = await getSession({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, allowed: [], sessionId: 'wb_aaa' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.session.permissionMode).toBe('');
  });

  it('refuses an unknown or deleted session', async () => {
    expect((await getSession({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, sessionId: 'nope' })).ok).toBe(false);
    expect((await getSession({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, sessionId: 'wb_deleted' })).ok).toBe(false);
  });

  it('enforces the allowlist on the session cwd', async () => {
    const result = await getSession({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, allowed: ['C:/work'], sessionId: 'desk-out' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('白名单');
  });
});

describe('readHistory', () => {
  it('returns only the 2 most recent messages by default', async () => {
    const result = await readHistory({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, allowed: ['C:/work'], sessionId: 'wb_aaa' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.messages.map((m) => m.index)).toEqual([2, 3]);
    expect(result.total).toBe(4);
    expect(result.hasEarlier).toBe(true);
  });

  it('reads from the start with fromStart to see the original request', async () => {
    const result = await readHistory({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, allowed: ['C:/work'], sessionId: 'wb_aaa', fromStart: true });
    if (!result.ok) throw new Error(result.reason);
    expect(result.messages.map((m) => m.index)).toEqual([0, 1]);
    expect(result.messages[0].text).toContain('帮我给插件加一个新功能');
    expect(result.hasEarlier).toBe(false);
  });

  it('pages toward earlier messages with before', async () => {
    const result = await readHistory({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, allowed: ['C:/work'], sessionId: 'wb_aaa', before: 2, limit: 2 });
    if (!result.ok) throw new Error(result.reason);
    expect(result.messages.map((m) => m.index)).toEqual([0, 1]);
  });

  it('refuses a session outside the allowlist', async () => {
    const result = await readHistory({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, allowed: ['C:/work'], sessionId: 'desk-out' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('白名单');
  });

  it('formats history with role labels and paging hints', () => {
    const text = formatHistory({
      ok: true, sessionId: 'wb_aaa', name: '主题', total: 4, start: 2, end: 3, hasEarlier: true,
      messages: [{ index: 2, role: 'user', text: '第二点需求', ts: 3 }, { index: 3, role: 'assistant', text: '收到', ts: 4 }],
    });
    expect(text).toContain('[用户] 第二点需求');
    expect(text).toContain('[WorkBuddy] 收到');
    expect(text).toContain('fromStart=true');
    expect(text).toContain('before=2');
  });

  it('reports a missing session gracefully', async () => {
    const result = await readHistory({ dbPath: ctx.dbPath, projectsDir: ctx.projectsDir, allowed: ['C:/work'], sessionId: 'nope' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('找不到');
  });
});
