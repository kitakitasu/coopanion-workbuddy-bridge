#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RUNNER = 'coopanion-workbuddy-hook.mjs';

const CLI_HOME = join(homedir(), '.coopanion', 'workbuddy-bridge', 'cli-home');

/** The CLI sometimes omits last_assistant_message; recover the final answer from its session file. */
async function readTranscript(input) {
  const candidates = [];
  if (typeof input.transcript_path === 'string' && input.transcript_path.trim()) {
    candidates.push(input.transcript_path.trim());
  }
  const cwd = String(input.cwd ?? '').trim();
  const sid = String(input.session_id ?? '').trim();
  if (cwd && sid && /^[A-Za-z0-9_.-]+$/.test(sid)) {
    const slug = cwd.replace(/[\\/:]+/g, '-').replace(/^-+|-+$/g, '');
    candidates.push(join(CLI_HOME, 'projects', slug, `${sid}.jsonl`));
  }
  for (const file of candidates) {
    try {
      const lines = (await readFile(file, 'utf8')).trim().split('\n').slice(-60).reverse();
      for (const line of lines) {
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        if (row?.type !== 'message' || row.role !== 'assistant') continue;
        const content = row.content;
        const text = Array.isArray(content)
          ? content.map((part) => typeof part?.text === 'string' ? part.text : '').join('')
          : typeof content === 'string' ? content : '';
        if (text.trim()) return text.trim();
      }
    } catch { /* try the next candidate */ }
  }
  return '';
}

function errorReport(error, fallback, code) {
  const message = typeof error === 'string' ? error
    : error?.message ?? error?.data?.message ?? error?.error?.message;
  return {
    kind: 'error',
    errorCode: String(code ?? error?.type ?? error?.name ?? error?.kind ?? fallback).slice(0, 120),
    summary: typeof message === 'string' && message.trim() ? message : fallback,
  };
}

async function send(input) {
  const endpoint = JSON.parse(await readFile(new URL('./endpoint.json', import.meta.url), 'utf8'));
  const summary = String(input.summary ?? '').trim() || 'WorkBuddy ended the turn without a final report.';
  const response = await fetch(endpoint.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${endpoint.token}` },
    body: JSON.stringify({
      agent: 'workbuddy',
      kind: input.kind === 'error' ? 'error' : 'completed',
      errorCode: input.errorCode,
      summary: summary.slice(0, 20_000),
      test: input.test === true,
      sessionId: String(input.sessionId ?? '').slice(0, 256),
      workspace: String(input.workspace ?? '').slice(0, 2000),
      stopReason: String(input.stopReason ?? '').slice(0, 120),
    }),
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) throw new Error(`Receiver returned HTTP ${response.status}`);
}

async function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 1024 * 1024) return;
  }
  let input;
  try { input = JSON.parse(raw); } catch { return; }
  if (!input || typeof input !== 'object') return;
  try {
    if (input.hook_event_name === 'StopFailure') {
      const details = input.error_details ?? input.last_assistant_message ?? input.error;
      await send({ ...input, ...errorReport(details, 'Turn failed', typeof input.error === 'string' ? input.error : undefined) });
      return;
    }
    if (input.hook_event_name === 'Stop') {
      const summary = String(input.last_assistant_message ?? '').trim() || await readTranscript(input);
      await send({
        summary,
        sessionId: input.session_id,
        workspace: input.cwd,
        stopReason: input.stop_reason,
        test: input.test === true,
      });
    }
  } catch (error) {
    if (input.test === true) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

const entry = process.argv[1] ? resolve(process.argv[1]) : '';
const own = fileURLToPath(import.meta.url);
if (entry && (process.platform === 'win32' ? entry.toLowerCase() === own.toLowerCase() : entry === own)) await main();
