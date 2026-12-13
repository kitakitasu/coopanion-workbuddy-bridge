import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isEmptySummary,
  parseCliOutput,
  PLACEHOLDER_SUMMARY,
  readSessionAnswer,
  sessionFile,
} from '../src/result.ts';
import { linkSession } from '../src/sessions.ts';

describe('parseCliOutput', () => {
  it('extracts the final answer from a JSON result object', () => {
    const raw = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '文件已创建：workbuddy-test.txt' });
    expect(parseCliOutput(raw)).toEqual({ text: '文件已创建：workbuddy-test.txt', isError: false, authRequired: false });
  });

  it('uses the last result row in NDJSON output', () => {
    const raw = [
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '中间过程' }] } }),
      JSON.stringify({ type: 'result', result: '最终结论' }),
    ].join('\n');
    expect(parseCliOutput(raw).text).toBe('最终结论');
  });

  it('falls back to plain text stdout', () => {
    expect(parseCliOutput('  只回复 OK \n').text).toBe('只回复 OK');
  });

  it('marks authentication failures and error results as errors', () => {
    expect(parseCliOutput('Authentication required. Please use /login command to sign in to your account')).toMatchObject({ authRequired: true, isError: true });
    expect(parseCliOutput(JSON.stringify({ type: 'result', is_error: true, result: '任务执行失败' }))).toMatchObject({ isError: true, text: '任务执行失败' });
  });
});

describe('session transcript', () => {
  const cwd = 'C:\\Users\\tester\\WorkBuddy';
  const sessionId = 'wb_deadbeef';

  it('builds the WorkBuddy projects path', () => {
    expect(sessionFile(cwd, sessionId, '/tmp/home')).toBe(join('/tmp/home', 'projects', 'C-Users-tester-WorkBuddy', `${sessionId}.jsonl`));
  });

  it('recovers the last assistant text from a CLI session file', async () => {
    const home = await mkdtemp(join(tmpdir(), 'wb-result-'));
    const file = sessionFile(cwd, sessionId, home);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, [
      JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '建个文件' }] }),
      JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已创建 workbuddy-test.txt' }] }),
    ].join('\n'), 'utf8');
    expect(await readSessionAnswer(cwd, sessionId, home)).toBe('已创建 workbuddy-test.txt');
  });

  it('copies the transcript into the desktop projects directory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wb-sessions-'));
    const cliHome = join(root, 'cli-home');
    const desktopHome = join(root, 'desktop');
    const file = sessionFile(cwd, sessionId, cliHome);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '结论正文' }] }) + '\n', 'utf8');
    const link = await linkSession(cwd, sessionId, '测试任务', desktopHome, cliHome);
    expect(await readSessionAnswer(cwd, sessionId, desktopHome)).toBe('结论正文');
    expect(link.desktopFile.startsWith(desktopHome)).toBe(true);
  });
});

describe('isEmptySummary', () => {
  it('treats placeholders and blank reports as empty', () => {
    expect(isEmptySummary('')).toBe(true);
    expect(isEmptySummary(PLACEHOLDER_SUMMARY)).toBe(true);
    expect(isEmptySummary('WorkBuddy 完成任务，但没有给出文字结论。')).toBe(true);
    expect(isEmptySummary('文件已创建')).toBe(false);
  });
});
