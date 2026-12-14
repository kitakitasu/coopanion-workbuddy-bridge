import { open, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { DESKTOP_DB, DESKTOP_PROJECTS } from './sessions.ts';

const require = createRequire(import.meta.url);

/**
 * Read-only catalog of WorkBuddy desktop sessions.
 *
 * The desktop app stores session metadata in ~/.workbuddy/workbuddy.db (table `sessions`)
 * and the transcript in ~/.workbuddy/projects/<slug>/<sessionId>.jsonl. This module never
 * writes to either source. It backs two separate tools:
 *   - listSessions(): metadata only, so the pet can decide which session it needs.
 *   - readHistory(): the actual messages of one session, paged on demand.
 *
 * Privacy: listing defaults to `scope: 'allowed'`, i.e. only sessions whose cwd is in the
 * caller-supplied allowlist. Callers must opt into `scope: 'all'` to see every session.
 */

export const DEFAULT_LIST_LIMIT = 20;
export const MAX_LIST_LIMIT = 50;
export const DEFAULT_HISTORY_LIMIT = 2;
export const MAX_HISTORY_LIMIT = 20;
export const TOPIC_CHARS = 100;
export const MESSAGE_CHARS = 2000;

export interface CatalogOptions {
  dbPath?: string;
  projectsDir?: string;
  /** Allowed workspace paths (raw). Sessions outside these are hidden in 'allowed' scope. */
  allowed?: string[];
}

export type SessionScope = 'allowed' | 'all';

export interface SessionRow {
  id: string;
  /** Human-readable name: custom title > first user message > cleaned db title. */
  name: string;
  cwd: string;
  status: string;
  model: string;
  updatedAt: number;
  source: 'bridge' | 'desktop';
  /** First user message, truncated; lets the pet recognise a session without reading history. */
  topic: string;
  messageCount: number;
}

export interface SessionList {
  ok: true;
  scope: SessionScope;
  total: number;
  sessions: SessionRow[];
  note?: string;
}

export interface CatalogFailure {
  ok: false;
  reason: string;
}

export interface HistoryMessage {
  index: number;
  role: 'user' | 'assistant';
  text: string;
  ts: number;
}

export interface SessionHistory {
  ok: true;
  sessionId: string;
  name: string;
  total: number;
  start: number;
  end: number;
  hasEarlier: boolean;
  messages: HistoryMessage[];
  note?: string;
}

interface DbSession {
  id: string;
  cwd: string;
  title: string | null;
  custom_title: string | null;
  status: string;
  model: string | null;
  last_activity_at: number | null;
  updated_at: number;
  deleted_at: number | null;
}

interface SyncDb {
  prepare(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown };
  close(): void;
}

function openDb(dbPath: string): SyncDb {
  // createRequire keeps this working under Vitest, which rewrites dynamic node: imports.
  const sqlite = require('node:sqlite') as unknown as { DatabaseSync: new (path: string) => SyncDb };
  return new sqlite.DatabaseSync(dbPath);
}

function normalizePath(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function isAllowed(cwd: string, allowed: string[]): boolean {
  const key = normalizePath(cwd);
  if (!key) return false;
  return allowed.some((item) => {
    const base = normalizePath(item);
    return !!base && (key === base || key.startsWith(`${base}/`));
  });
}

/** Strip markdown noise and newlines from a dirty title, then truncate. */
export function cleanTitle(raw: unknown, maxChars = TOPIC_CHARS): string {
  if (typeof raw !== 'string') return '';
  const firstLine = raw.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? '';
  const cleaned = firstLine
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/```/g, '')
    .replace(/[`*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

/**
 * WorkBuddy wraps user turns in <system-reminder>...</system-reminder> and
 * <user_query>...</user_query> tags. Prefer the real user_query content and drop
 * injected reminders so session topics/history show what the human actually wrote.
 */
export function userMessageText(raw: string): string {
  let text = raw;
  const query = text.match(/<user_query>([\s\S]*?)<\/user_query>/i);
  if (query && query[1].trim()) return query[1].trim();
  text = text.replace(/<system-reminder[\s\S]*?<\/system-reminder>/gi, '').trim();
  return text;
}

function messageText(row: Record<string, unknown>, role: 'user' | 'assistant'): string {
  const content = row.content;
  let text: string;
  if (Array.isArray(content)) {
    text = content
      .map((part) => {
        const p = part as { text?: unknown; type?: unknown };
        return typeof p?.text === 'string' ? p.text : '';
      })
      .join('');
  } else {
    text = typeof content === 'string' ? content : '';
  }
  return role === 'user' ? userMessageText(text) : text;
}

function parseMessageLine(line: string): { role: 'user' | 'assistant'; text: string; ts: number } | null {
  let row: Record<string, unknown>;
  try { row = JSON.parse(line) as Record<string, unknown>; } catch { return null; }
  if (row.type !== 'message') return null;
  const role = row.role === 'user' ? 'user' : row.role === 'assistant' ? 'assistant' : null;
  if (!role) return null;
  const text = messageText(row, role).trim();
  if (!text) return null;
  return { role, text, ts: typeof row.timestamp === 'number' ? row.timestamp : 0 };
}

/** Cheap peek at the first user message without reading the whole transcript. */
async function peekFirstUser(file: string): Promise<string> {
  let handle;
  try {
    handle = await open(file, 'r');
    const buf = Buffer.alloc(24 * 1024);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      const msg = parseMessageLine(line);
      if (msg?.role === 'user') return cleanTitle(msg.text, TOPIC_CHARS);
    }
    return '';
  } catch {
    return '';
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** Locate a transcript by session id; the cwd-derived slug is unreliable across app versions. */
export async function findSessionFile(sessionId: string, projectsDir = DESKTOP_PROJECTS): Promise<string | null> {
  const target = `${sessionId}.jsonl`;
  try {
    const entries = await readdir(projectsDir, { recursive: true, withFileTypes: false }) as unknown as string[];
    for (const entry of entries) {
      if (basename(String(entry)) === target) return join(projectsDir, String(entry));
    }
  } catch { /* directory may not exist yet */ }
  return null;
}

/** Count only real user/assistant messages in a transcript. */
async function countMessages(file: string): Promise<number> {
  let handle;
  try {
    handle = await open(file, 'r');
    const stat = await handle.stat();
    const buf = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    let n = 0;
    for (const line of buf.subarray(0, bytesRead).toString('utf8').split(/\r?\n/)) {
      if (parseMessageLine(line)) n += 1;
    }
    return n;
  } catch {
    return 0;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export async function listSessions(options: CatalogOptions & {
  cwd?: string;
  scope?: SessionScope;
  limit?: number;
} = {}): Promise<SessionList | CatalogFailure> {
  const dbPath = options.dbPath ?? DESKTOP_DB;
  const projectsDir = options.projectsDir ?? DESKTOP_PROJECTS;
  const scope: SessionScope = options.scope === 'all' ? 'all' : 'allowed';
  const allowed = options.allowed ?? [];
  const rawLimit = Number(options.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1
    ? Math.min(Math.floor(rawLimit), MAX_LIST_LIMIT)
    : DEFAULT_LIST_LIMIT;
  const wanted = options.cwd?.trim() ? normalizePath(options.cwd) : '';

  let db: SyncDb | undefined;
  try {
    db = openDb(dbPath);
    const rows = db.prepare(`
      SELECT id, cwd, title, custom_title, status, model, last_activity_at, updated_at, deleted_at
      FROM sessions
      WHERE deleted_at IS NULL
      ORDER BY COALESCE(last_activity_at, updated_at) DESC
    `).all() as DbSession[];
    db.close();
    db = undefined;

    let matched = rows.filter((row) => {
      if (typeof row.id !== 'string' || !row.id) return false;
      if (scope === 'allowed' && !isAllowed(String(row.cwd ?? ''), allowed)) return false;
      if (wanted && normalizePath(String(row.cwd ?? '')) !== wanted) return false;
      return true;
    });

    const total = matched.length;
    matched = matched.slice(0, limit);

    const sessions: SessionRow[] = [];
    for (const row of matched) {
      const file = await findSessionFile(row.id, projectsDir);
      const topic = file ? await peekFirstUser(file) : '';
      const fallback = cleanTitle(row.custom_title) || cleanTitle(row.title);
      sessions.push({
        id: row.id,
        name: topic || fallback || '(无标题会话)',
        cwd: String(row.cwd ?? ''),
        status: String(row.status ?? ''),
        model: String(row.model ?? ''),
        updatedAt: Number(row.last_activity_at ?? row.updated_at ?? 0),
        source: row.id.startsWith('wb_') ? 'bridge' : 'desktop',
        topic,
        messageCount: file ? await countMessages(file) : 0,
      });
    }

    const note = scope === 'allowed' && allowed.length === 0
      ? '当前未配置工作目录白名单，allowed 范围可能为空；可设置 allowedWorkspaces 或改用 scope=all。'
      : undefined;
    return { ok: true, scope, total, sessions, ...(note ? { note } : {}) };
  } catch (error) {
    try { db?.close(); } catch { /* ignore */ }
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Full metadata for one session, used to validate and configure an external-session resume. */
export interface SessionDetail {
  id: string;
  name: string;
  cwd: string;
  status: string;
  model: string;
  /** Raw desktop permission_mode value (may be a desktop-only id such as fullAccess). */
  permissionMode: string;
  updatedAt: number;
  source: 'bridge' | 'desktop';
  /** Whether a transcript was found on disk (a session without one cannot be resumed). */
  hasTranscript: boolean;
  topic: string;
}

/**
 * Look up one session by id. Unlike listSessions() this is not capped by a list limit,
 * so a pet can resolve a specific id it got from a share/handoff. The cwd allowlist is
 * still enforced when one is configured.
 */
export async function getSession(options: CatalogOptions & {
  sessionId: string;
}): Promise<{ ok: true; session: SessionDetail } | CatalogFailure> {
  const sessionId = options.sessionId.trim();
  if (!sessionId) return { ok: false, reason: '缺少 sessionId。' };
  const dbPath = options.dbPath ?? DESKTOP_DB;
  const projectsDir = options.projectsDir ?? DESKTOP_PROJECTS;
  const allowed = options.allowed ?? [];

  let db: SyncDb | undefined;
  try {
    db = openDb(dbPath);
    const row = db.prepare(`
      SELECT id, cwd, title, custom_title, status, model, last_activity_at, updated_at, deleted_at
      FROM sessions WHERE id = ? AND deleted_at IS NULL
    `).get(sessionId) as DbSession | undefined;
    let permissionMode = '';
    try {
      const extra = db.prepare('SELECT permission_mode FROM sessions WHERE id = ?')
        .get(sessionId) as { permission_mode?: string | null } | undefined;
      permissionMode = String(extra?.permission_mode ?? '');
    } catch { /* older desktop schema has no permission_mode column */ }
    db.close();
    db = undefined;

    if (!row || typeof row.id !== 'string') {
      return { ok: false, reason: `找不到会话 ${sessionId}，或它已被删除。` };
    }
    const cwd = String(row.cwd ?? '');
    if (allowed.length > 0 && cwd && !isAllowed(cwd, allowed)) {
      return { ok: false, reason: `会话 ${sessionId} 的目录 ${cwd} 不在白名单中，拒绝续接。` };
    }
    const file = await findSessionFile(sessionId, projectsDir);
    const topic = file ? await peekFirstUser(file) : '';
    const fallback = cleanTitle(row.custom_title) || cleanTitle(row.title);
    return {
      ok: true,
      session: {
        id: sessionId,
        name: topic || fallback || '(无标题会话)',
        cwd,
        status: String(row.status ?? ''),
        model: String(row.model ?? ''),
        permissionMode,
        updatedAt: Number(row.last_activity_at ?? row.updated_at ?? 0),
        source: sessionId.startsWith('wb_') ? 'bridge' : 'desktop',
        hasTranscript: !!file,
        topic,
      },
    };
  } catch (error) {
    try { db?.close(); } catch { /* ignore */ }
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function readHistory(options: CatalogOptions & {
  sessionId: string;
  limit?: number;
  before?: number;
  fromStart?: boolean;
} = { sessionId: '' }): Promise<SessionHistory | CatalogFailure> {
  const sessionId = options.sessionId.trim();
  if (!sessionId) return { ok: false, reason: '缺少 sessionId。' };
  const projectsDir = options.projectsDir ?? DESKTOP_PROJECTS;
  const dbPath = options.dbPath ?? DESKTOP_DB;
  const allowed = options.allowed ?? [];
  const rawLimit = Number(options.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1
    ? Math.min(Math.floor(rawLimit), MAX_HISTORY_LIMIT)
    : DEFAULT_HISTORY_LIMIT;

  let cwd = '';
  let name = sessionId;
  let db: SyncDb | undefined;
  try {
    db = openDb(dbPath);
    const row = db.prepare(`
      SELECT cwd, title, custom_title FROM sessions WHERE id = ? AND deleted_at IS NULL
    `).get(sessionId) as { cwd?: string; title?: string | null; custom_title?: string | null } | undefined;
    db.close();
    db = undefined;
    if (row) {
      cwd = String(row.cwd ?? '');
      name = cleanTitle(row.custom_title) || cleanTitle(row.title) || sessionId;
    }
  } catch {
    try { db?.close(); } catch { /* ignore */ }
  }

  if (allowed.length > 0 && cwd && !isAllowed(cwd, allowed)) {
    return { ok: false, reason: `会话 ${sessionId} 的目录 ${cwd} 不在白名单中，拒绝读取历史。` };
  }

  const file = await findSessionFile(sessionId, projectsDir);
  if (!file) return { ok: false, reason: `找不到会话 ${sessionId} 的记录文件。` };

  let handle;
  try {
    handle = await open(file, 'r');
    const stat = await handle.stat();
    const buf = Buffer.alloc(stat.size);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const all: HistoryMessage[] = [];
    let index = 0;
    for (const line of buf.subarray(0, bytesRead).toString('utf8').split(/\r?\n/)) {
      const msg = parseMessageLine(line);
      if (!msg) continue;
      const text = msg.text.length > MESSAGE_CHARS ? `${msg.text.slice(0, MESSAGE_CHARS)}…` : msg.text;
      all.push({ index: index++, role: msg.role, text, ts: msg.ts });
    }
    await handle.close();
    handle = undefined;

    if (!all.length) return { ok: false, reason: `会话 ${sessionId} 没有可读取的对话消息。` };

    const before = Number(options.before);
    let slice: HistoryMessage[];
    if (options.fromStart === true) {
      slice = all.slice(0, limit);
    } else if (Number.isFinite(before) && before >= 0) {
      slice = all.filter((m) => m.index < Math.floor(before)).slice(-limit);
    } else {
      slice = all.slice(-limit);
    }
    if (!slice.length) {
      return {
        ok: true, sessionId, name, total: all.length, start: 0, end: 0,
        hasEarlier: false, messages: [], note: 'before 之前没有消息了。',
      };
    }
    const start = slice[0].index;
    const end = slice[slice.length - 1].index;
    return {
      ok: true, sessionId, name, total: all.length, start, end,
      hasEarlier: start > 0, messages: slice,
    };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    await handle?.close().catch(() => {});
  }
}

function fmtTime(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1}-${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatSessions(result: SessionList | CatalogFailure): string {
  if (!result.ok) return `读取会话列表失败：${result.reason}`;
  const scopeText = result.scope === 'all' ? '全部会话' : '白名单目录内的会话';
  const lines = [`WorkBuddy 会话（显示 ${result.sessions.length}/${result.total}，${scopeText}）：`];
  for (const s of result.sessions) {
    const bits = [s.id];
    if (s.name && s.name !== s.id) bits.push(s.name);
    if (s.cwd) bits.push(`目录 ${s.cwd}`);
    if (s.status) bits.push(s.status);
    if (s.source === 'bridge') bits.push('桥接创建');
    const time = fmtTime(s.updatedAt);
    if (time) bits.push(time);
    lines.push(`- ${bits.join(' | ')}`);
  }
  if (!result.sessions.length) lines.push('（没有匹配的会话）');
  lines.push('要看某个会话的对话，调用 workbuddy_history(sessionId)；默认只读最近 2 条。');
  if (result.note) lines.push(result.note);
  return lines.join('\n');
}

export function formatHistory(result: SessionHistory | CatalogFailure): string {
  if (!result.ok) return `读取对话历史失败：${result.reason}`;
  if (!result.messages.length) return `会话 ${result.sessionId} 没有可显示的对话。${result.note ?? ''}`;
  const lines = [
    `会话 ${result.sessionId}${result.name && result.name !== result.sessionId ? `（${result.name}）` : ''} 的对话：第 ${result.start + 1}–${result.end + 1} 条，共 ${result.total} 条${result.hasEarlier ? '，前面还有更早的消息' : ''}。`,
  ];
  for (const m of result.messages) {
    lines.push(`[${m.role === 'user' ? '用户' : 'WorkBuddy'}] ${m.text}`);
  }
  const hints: string[] = [];
  if (result.hasEarlier) hints.push(`workbuddy_history(sessionId="${result.sessionId}", before=${result.start}) 继续往前看`);
  hints.push(`workbuddy_history(sessionId="${result.sessionId}", fromStart=true) 从开头读`);
  lines.push(hints.join('；') + '。');
  return lines.join('\n');
}
