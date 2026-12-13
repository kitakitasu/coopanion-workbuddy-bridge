import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { ENDPOINT_PATH } from './config.ts';

export interface HookReport {
  kind: 'completed' | 'error';
  summary: string;
  sessionId: string;
  taskId?: string;
  workspace: string;
  stopReason: string;
  errorCode: string;
  test: boolean;
}

export interface ReceiverOptions {
  token?: string;
  onReport(report: HookReport): Promise<{ matched?: boolean } | void> | { matched?: boolean } | void;
}

export interface Receiver {
  token: string;
  url: string;
  close(): Promise<void>;
}

const MAX_BODY = 128 * 1024;
const text = (value: unknown, limit: number): string => typeof value === 'string' ? value.slice(0, limit) : '';

export function parseReport(value: unknown): HookReport | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  const summary = text(body.summary, 20_000).trim();
  const sessionId = text(body.sessionId, 256).trim();
  if (!summary || !sessionId) return null;
  return {
    kind: body.kind === 'error' ? 'error' : 'completed',
    summary,
    sessionId,
    taskId: text(body.taskId, 256) || undefined,
    workspace: text(body.workspace, 2000),
    stopReason: text(body.stopReason, 120),
    errorCode: text(body.errorCode, 120),
    test: body.test === true,
  };
}

export function reportFingerprint(report: HookReport): string {
  return createHash('sha256')
    .update(JSON.stringify([report.kind, report.sessionId, report.summary.replace(/\s+/g, ' ')]))
    .digest('hex');
}

export async function startReceiver(options: ReceiverOptions): Promise<Receiver> {
  const token = options.token ?? randomBytes(32).toString('hex');
  let server: Server;
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const reply = (status: number, body: object) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method !== 'POST' || req.url !== ENDPOINT_PATH) return reply(404, { error: 'not found' });
      const expected = Buffer.from(`Bearer ${token}`);
      const received = Buffer.from(req.headers.authorization ?? '');
      if (received.length !== expected.length || !timingSafeEqual(received, expected)) return reply(401, { error: 'unauthorized' });
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        raw += chunk;
        if (Buffer.byteLength(raw) > MAX_BODY) return reply(413, { error: 'report too large' });
      }
      let body: unknown;
      try { body = JSON.parse(raw); } catch { return reply(400, { error: 'invalid JSON' }); }
      const report = parseReport(body);
      if (!report) return reply(400, { error: 'invalid report' });
      const result = await options.onReport(report);
      return reply(202, { accepted: true, ...(result && 'matched' in result ? { matched: result.matched } : {}) });
    } catch (error) {
      if (!res.headersSent) reply(500, { error: error instanceof Error ? error.message : 'delivery failed' });
    }
  };
  server = createServer((req, res) => { void handler(req, res); });
  server.requestTimeout = 5000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('无法创建本地接收端');
  }
  return {
    token,
    url: `http://127.0.0.1:${address.port}${ENDPOINT_PATH}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
