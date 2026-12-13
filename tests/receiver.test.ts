import { request } from 'node:http';
import { describe, expect, it } from 'vitest';
import { parseReport, reportFingerprint, startReceiver } from '../src/receiver.ts';
import type { HookReport } from '../src/receiver.ts';

function post(url: string, body: object, authorization?: string): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const payload = JSON.stringify(body);
    const req = request(target, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        ...(authorization ? { authorization } : {}),
      },
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode ?? 0, json: JSON.parse(raw) }); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

const report = (summary: string): HookReport => ({
  kind: 'completed', summary, sessionId: 'wb_abc', workspace: 'C:/work', stopReason: 'stop', errorCode: '', test: false,
});

describe('parseReport', () => {
  it('rejects reports without a session or a summary', () => {
    expect(parseReport({ summary: 'done' })).toBeNull();
    expect(parseReport({ sessionId: 'wb_abc' })).toBeNull();
  });

  it('normalises optional fields', () => {
    const parsed = parseReport({ summary: '  done ', sessionId: 'wb_abc', test: true, taskId: 'wb_abc' });
    expect(parsed).toMatchObject({ summary: 'done', sessionId: 'wb_abc', test: true, taskId: 'wb_abc', kind: 'completed' });
  });
});

describe('startReceiver', () => {
  it('accepts a tokenised report and rejects bad auth', async () => {
    const received: HookReport[] = [];
    const receiver = await startReceiver({ onReport: (item) => { received.push(item); return { matched: true }; } });
    try {
      const bad = await post(receiver.url, { summary: 'x', sessionId: 'wb_1' });
      expect(bad.status).toBe(401);

      const ok = await post(receiver.url, { summary: 'finished', sessionId: 'wb_abc', workspace: 'C:/work' }, `Bearer ${receiver.token}`);
      expect(ok.status).toBe(202);
      expect(ok.json).toEqual({ accepted: true, matched: true });
      expect(received).toHaveLength(1);
    } finally {
      await receiver.close();
    }
  });

  it('fingerprints stable reports', () => {
    expect(reportFingerprint(report('done'))).toBe(reportFingerprint(report('done')));
    expect(reportFingerprint(report('done'))).not.toBe(reportFingerprint(report('other')));
  });
});
