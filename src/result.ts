import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const PLACEHOLDER_SUMMARY = 'WorkBuddy ended the turn without a final report.';

export const CLI_HOME = join(homedir(), '.coopanion', 'workbuddy-bridge', 'cli-home');

export interface CliOutcome {
  text: string;
  isError: boolean;
  authRequired: boolean;
}

/** WorkBuddy CLI `-p --output-format json` emits one JSON object (or NDJSON rows). Pull out the final answer. */
export function parseCliOutput(raw: string): CliOutcome {
  const trimmed = raw.trim();
  if (!trimmed) return { text: '', isError: false, authRequired: false };
  let text = '';
  let isError = false;
  let parsedAny = false;
  for (const line of trimmed.split(/\r?\n/)) {
    const candidate = line.trim();
    if (!candidate) continue;
    let value: unknown;
    try { value = JSON.parse(candidate); } catch { continue; }
    parsedAny = true;
    const rows = Array.isArray(value) ? value : [value];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const item = row as Record<string, unknown>;
      const found = typeof item.result === 'string' ? item.result
        : typeof item.text === 'string' && (item.type === 'result' || item.type === 'assistant') ? item.text
          : typeof item.message === 'string' && item.type === 'result' ? item.message : '';
      if (found) text = found;
      if (item.is_error === true || item.subtype === 'error' || item.type === 'error') isError = true;
    }
  }
  if (!parsedAny) text = trimmed;
  const body = text.trim();
  const authRequired = /Authentication required|Please use \/login/i.test(body);
  return { text: body, isError: isError || authRequired, authRequired };
}

/** WorkBuddy stores every turn as `<config dir>/projects/<encoded cwd>/<sessionId>.jsonl`. */
export function sessionFile(cwd: string, sessionId: string, home = CLI_HOME): string {
  const slug = cwd.replace(/[\\/:]+/g, '-').replace(/^-+|-+$/g, '');
  return join(home, 'projects', slug, `${sessionId}.jsonl`);
}

export function isEmptySummary(summary: string | undefined): boolean {
  const body = typeof summary === 'string' ? summary.trim() : '';
  return !body || body === PLACEHOLDER_SUMMARY || /^WorkBuddy (完成任务|ended the turn)/i.test(body);
}

/** Fall back to the last assistant message in the CLI session file when a hook report has no body. */
export async function readSessionAnswer(cwd: string, sessionId: string, home = CLI_HOME): Promise<string> {
  try {
    const rows = (await readFile(sessionFile(cwd, sessionId, home), 'utf8')).trim().split('\n').slice(-80).reverse();
    for (const line of rows) {
      let row: Record<string, unknown>;
      try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
      if (row.type !== 'message' || row.role !== 'assistant') continue;
      const content = row.content;
      const text = Array.isArray(content)
        ? content.map((part) => typeof (part as { text?: unknown })?.text === 'string' ? String((part as { text: string }).text) : '').join('')
        : typeof content === 'string' ? content : '';
      if (text.trim()) return text.trim();
    }
  } catch { /* session not written yet */ }
  return '';
}
