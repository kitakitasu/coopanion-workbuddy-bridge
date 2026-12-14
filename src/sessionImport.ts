import { copyFile, mkdir, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { CLI_HOME, sessionFile } from './result.ts';
import { findSessionFile } from './sessionCatalog.ts';
import { DESKTOP_PROJECTS } from './sessions.ts';

/**
 * Reverse of linkSession(): copy a WorkBuddy DESKTOP session transcript into the
 * bridge CLI's own config dir so that `--resume <sessionId>` can find it.
 *
 * The bridge CLI runs with CODEBUDDY_CONFIG_DIR = CLI_HOME, so without this copy
 * it only sees sessions it created itself. The desktop transcript is located by
 * scanning the projects tree for <sessionId>.jsonl (slugs differ in case across app versions),
 * then written to the exact path the CLI will compute from the same cwd we launch
 * it with. Never writes to the desktop source.
 */
export interface SessionImport {
  ok: boolean;
  reason?: string;
  /** Path in CLI_HOME the CLI will read for --resume. */
  cliFile: string;
  copied: boolean;
  detail: string;
}

export interface SessionImportOptions {
  /** Desktop projects dir to scan for the source transcript. */
  projectsDir?: string;
  /** Bridge CLI config dir to write into. */
  cliHome?: string;
}

export async function importDesktopSession(
  sessionId: string,
  cwd: string,
  options: SessionImportOptions = {},
): Promise<SessionImport> {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  const place = typeof cwd === 'string' ? cwd.trim() : '';
  const cliHome = options.cliHome ?? CLI_HOME;
  const cliFile = sessionFile(place, id, cliHome);

  if (!id) return { ok: false, reason: '缺少 sessionId。', cliFile, copied: false, detail: '' };
  if (!place) return { ok: false, reason: '会话没有工作目录，无法续接。', cliFile, copied: false, detail: '' };

  const source = await findSessionFile(id, options.projectsDir ?? DESKTOP_PROJECTS);
  if (!source) {
    return {
      ok: false, reason: `找不到桌面会话 ${id} 的记录文件，无法续接。`,
      cliFile, copied: false, detail: '',
    };
  }

  try {
    await mkdir(dirname(cliFile), { recursive: true });
    const from = await stat(source);
    let shouldCopy = true;
    try {
      // Keep a fresher CLI-side transcript (e.g. one updated by an earlier resume)
      // instead of rolling it back to an older desktop copy. mtime is authoritative;
      // size only breaks ties when the two share a timestamp.
      const to = await stat(cliFile);
      shouldCopy = from.mtimeMs > to.mtimeMs || (from.mtimeMs === to.mtimeMs && from.size !== to.size);
    } catch { /* no CLI-side transcript yet */ }
    if (shouldCopy) await copyFile(source, cliFile);
    return {
      ok: true, cliFile, copied: shouldCopy,
      detail: shouldCopy
        ? `已把桌面会话导入 CLI 会话目录（${cliFile}）`
        : 'CLI 会话目录已有该会话的最新记录，直接续接',
    };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
      cliFile, copied: false, detail: '',
    };
  }
}
