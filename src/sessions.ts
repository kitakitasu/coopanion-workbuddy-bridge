import { copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { CLI_HOME, sessionFile } from './result.ts';

export const DESKTOP_HOME = join(homedir(), '.workbuddy');
export const DESKTOP_PROJECTS = join(DESKTOP_HOME, 'projects');
export const DESKTOP_DB = join(DESKTOP_HOME, 'workbuddy.db');

export interface SessionLink {
  desktopFile: string;
  registered: boolean;
  detail: string;
}

function desktopCwd(cwd: string): string {
  return cwd.trim().replace(/[\\/]+/g, '/').replace(/\/+$/, '');
}

interface SyncDb {
  prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): unknown };
  close(): void;
}

/** Register the CLI-only session in the desktop session list (best effort; never breaks a task). */
async function registerDesktopSession(cwd: string, sessionId: string, title: string, dbPath = DESKTOP_DB): Promise<boolean> {
  let db: SyncDb | undefined;
  try {
    const sqlite = await import('node:sqlite') as unknown as { DatabaseSync: new (path: string) => SyncDb };
    db = new sqlite.DatabaseSync(dbPath);
    const userRow = db.prepare('SELECT user_id FROM sessions WHERE user_id IS NOT NULL LIMIT 1').get() as { user_id?: string } | undefined;
    const userId = userRow?.user_id ?? '';
    const now = Date.now();
    db.prepare(`
      INSERT OR IGNORE INTO sessions
        (id, cwd, user_id, title, status, created_at, updated_at, last_activity_at, is_playground, mode, permission_mode, transport, unread)
      VALUES (?, ?, ?, ?, 'active', ?, ?, ?, 0, 'craft', 'fullAccess', 'local', 0)
    `).run(sessionId, desktopCwd(cwd), userId, title.slice(0, 120) || '桌宠指派的任务', now, now, now);
    db.close();
    db = undefined;
    return true;
  } catch {
    try { db?.close(); } catch { /* ignore */ }
    return false;
  }
}

/**
 * The bridge CLI uses its own config dir, so its sessions never appear in the desktop app.
 * Copy the session transcript into ~/.workbuddy/projects and register it in the session list.
 */
export async function linkSession(cwd: string, sessionId: string, title = '', desktopHome = DESKTOP_HOME, cliHome = CLI_HOME): Promise<SessionLink> {
  const source = sessionFile(cwd, sessionId, cliHome);
  const desktopFile = sessionFile(cwd, sessionId, desktopHome);
  await mkdir(dirname(desktopFile), { recursive: true });
  let copied = false;
  try {
    const from = await stat(source);
    let shouldCopy = true;
    try {
      const to = await stat(desktopFile);
      shouldCopy = from.mtimeMs > to.mtimeMs || from.size !== to.size;
    } catch { /* destination does not exist yet */ }
    if (shouldCopy) await copyFile(source, desktopFile);
    copied = true;
  } catch { /* CLI may not have written a transcript yet */ }
  try {
    await writeFile(join(dirname(desktopFile), `${sessionId}.acp-session.json`), JSON.stringify({ acpSessionId: sessionId }), 'utf8');
  } catch { /* optional desktop marker */ }
  const registered = await registerDesktopSession(cwd, sessionId, title, join(desktopHome, 'workbuddy.db'));
  return {
    desktopFile,
    registered,
    detail: copied
      ? `会话已同步到 WorkBuddy（${registered ? '并登记到会话列表' : '会话列表登记跳过'}）`
      : 'CLI 暂未写出会话记录',
  };
}
