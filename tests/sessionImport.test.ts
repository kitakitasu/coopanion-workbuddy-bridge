import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { importDesktopSession } from '../src/sessionImport.ts';

let dir: string;
let projectsDir: string;
let cliHome: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wb-import-'));
  projectsDir = join(dir, 'desktop', 'projects');
  cliHome = join(dir, 'cli-home');
  // Desktop uses an uppercase-C slug; the bridge computes a different slug from cwd.
  await mkdir(join(projectsDir, 'C-Users-12957-desk'), { recursive: true });
  await writeFile(
    join(projectsDir, 'C-Users-12957-desk', 'desk-abc.jsonl'),
    [JSON.stringify({ type: 'message', role: 'user', content: [{ text: '最初需求' }] })].join('\n'),
  );
});

afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('importDesktopSession', () => {
  it('copies a desktop transcript into the CLI home path derived from cwd', async () => {
    const result = await importDesktopSession('desk-abc', 'C:/Users/12957/desk', { projectsDir, cliHome });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.copied).toBe(true);
    expect(result.cliFile).toContain(join('projects', 'C-Users-12957-desk', 'desk-abc.jsonl'));
    const body = await readFile(result.cliFile, 'utf8');
    expect(body).toContain('最初需求');
  });

  it('fails clearly when the desktop transcript does not exist', async () => {
    const result = await importDesktopSession('missing', 'C:/Users/12957/desk', { projectsDir, cliHome });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('找不到桌面会话');
  });

  it('rejects an empty session id or workspace', async () => {
    const noId = await importDesktopSession('  ', 'C:/work', { projectsDir, cliHome });
    expect(noId.ok).toBe(false);
    const noCwd = await importDesktopSession('desk-abc', '', { projectsDir, cliHome });
    expect(noCwd.ok).toBe(false);
  });

  it('does not roll back a fresher CLI-side transcript on a repeated resume', async () => {
    const first = await importDesktopSession('desk-abc', 'C:/Users/12957/desk', { projectsDir, cliHome });
    if (!first.ok) throw new Error(first.reason);
    // Simulate the CLI appending an answer into its own copy.
    await writeFile(first.cliFile, `${await readFile(first.cliFile, 'utf8')}\nCLI 续接后的回答`, 'utf8');
    const second = await importDesktopSession('desk-abc', 'C:/Users/12957/desk', { projectsDir, cliHome });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.copied).toBe(false);
    expect(await readFile(second.cliFile, 'utf8')).toContain('CLI 续接后的回答');
  });
});
