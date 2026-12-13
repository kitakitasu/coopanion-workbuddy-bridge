import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { AUTH_FILE, bridgeEnv, CLI_HOME, resolveWorkbuddy } from './cli.ts';
import type { WorkbuddyConfigSection } from './config.ts';

const exec = promisify(execFile);

/** True only when the dedicated credential file holds a usable plain access token. */
export async function credentialTokenExists(): Promise<boolean> {
  try {
    const session = JSON.parse(await readFile(AUTH_FILE, 'utf8')) as { auth?: { accessToken?: unknown } };
    return typeof session.auth?.accessToken === 'string' && session.auth.accessToken.trim().length > 0;
  } catch { return false; }
}

/** Open the login URL in the default browser from the World (Node) process. */
export function openLoginUrl(url: string): void {
  const target = url.trim();
  if (!/^https?:\/\//i.test(target)) throw new Error('登录地址无效，请先点「登录 CLI」。');
  const child = process.platform === 'win32'
    ? spawn('cmd.exe', ['/c', `start "" "${target}"`], { windowsVerbatimArguments: true, stdio: 'ignore', windowsHide: true, detached: true })
    : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [target], { stdio: 'ignore', detached: true });
  child.on('error', () => { /* WebUI still shows the URL for manual copying */ });
  child.unref?.();
}

export interface CliLoginState {
  running: boolean;
  authenticated: boolean;
  loginPending: boolean;
  authUrl: string;
  cliHome: string;
  detail: string;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Standalone WorkBuddy CLI has no desktop login handover. This starts a short-lived loopback
 * gateway, uses its documented account-login API to obtain a browser URL, and keeps the gateway
 * alive until the browser login completes. Credentials land in CLI_HOME and are then reused by
 * every task the bridge spawns.
 */
export class CliLoginManager {
  private child: ChildProcess | null = null;
  private port = 0;
  private authUrl = '';
  private detail = '';
  private authenticated = false;
  private loginPending = false;
  private probeAt = 0;

  private readonly cfg: WorkbuddyConfigSection | undefined;

  constructor(cfg: WorkbuddyConfigSection | undefined = undefined) {
    this.cfg = cfg;
  }

  state(): CliLoginState {
    return {
      running: this.child !== null && !this.child.killed,
      authenticated: this.authenticated,
      loginPending: this.loginPending,
      authUrl: this.authUrl,
      cliHome: CLI_HOME,
      detail: this.detail,
    };
  }

  /** Ask the gateway to start a browser login; returns the URL the user must open. */
  async start(): Promise<CliLoginState> {
    if (this.child && !this.child.killed && this.authUrl) return this.state();
    await mkdir(dirname(AUTH_FILE), { recursive: true });
    const port = await freePort();
    const cli = await resolveWorkbuddy(this.cfg);
    const marker = randomBytes(6).toString('hex');
    this.port = port;
    this.authUrl = '';
    this.detail = '';
    this.authenticated = false;
    this.loginPending = false;
    let stderr = '';
    let stdout = '';
    const child = spawn(cli.command, [...cli.args, '--serve', '--port', String(port), '--auth', 'none'], {
      cwd: CLI_HOME,
      env: bridgeEnv({ COOPANION_WORKBUDDY_LOGIN: marker }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    child.stdout?.on('data', (chunk: Buffer) => { stdout = `${stdout}${chunk.toString()}`.slice(-4000); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr = `${stderr}${chunk.toString()}`.slice(-4000); });
    child.once('exit', () => {
      if (this.child === child) {
        this.child = null;
        this.loginPending = false;
        if (!this.authUrl) this.detail = stderr.trim().slice(-600) || '登录服务退出。';
      }
    });

    try {
      await this.waitHealth();
      const reply = await this.post('/api/v1/auth/account/login', { method: 'internal' });
      const data = (reply?.data ?? {}) as Record<string, unknown>;
      const url = String(data.authUrl ?? '').trim();
      if (!url) throw new Error('CLI 没有返回登录地址。');
      this.authUrl = url;
      this.loginPending = true;
      this.detail = '请在浏览器打开登录地址并完成登录；完成后本面板会自动变为已登录。';
    } catch (error) {
      await this.stop();
      this.detail = error instanceof Error ? error.message : String(error);
      const logs = `${stdout.trim()}\n${stderr.trim()}`.trim();
      if (logs) this.detail += `\n${logs.slice(-800)}`;
      throw new Error(`无法启动 CLI 登录：${this.detail}`);
    }
    return this.state();
  }

  /** Poll gateway status; only a real CLI probe may mark the login as usable. */
  async poll(): Promise<CliLoginState> {
    if (this.child && !this.child.killed) {
      try {
        const reply = await this.get('/api/v1/auth/account/status');
        const data = (reply?.data ?? {}) as Record<string, unknown>;
        this.loginPending = Boolean(data.loginPending);
        const loginError = typeof data.loginError === 'string' ? data.loginError : '';
        // The gateway returns authenticated:true for any session object, even when the
        // access token cannot be decrypted. Only the dedicated credential file + a real
        // CLI run prove that tasks will work, so never trust data.authenticated here.
        if (await credentialTokenExists()) {
          if (!this.authenticated) await this.probe();
        } else {
          this.authenticated = false;
          this.detail = loginError
            ? `登录未完成：${loginError}`
            : '等待浏览器完成登录；请点击「打开登录页面」按钮，在浏览器中完成登录。';
        }
        if (this.authenticated) {
          this.detail = 'CLI 已登录（凭据已保存到插件专用目录），登录服务即将关闭。';
          setTimeout(() => { void this.stop(); }, 1500).unref?.();
        }
      } catch (error) {
        this.detail = error instanceof Error ? error.message : String(error);
      }
    } else if (Date.now() - this.probeAt > 30_000) {
      await this.probe();
    }
    return this.state();
  }

  /** Directly test whether a standalone CLI can run with the saved credentials. */
  async probe(): Promise<CliLoginState> {
    this.probeAt = Date.now();
    if (!await credentialTokenExists()) {
      this.authenticated = false;
      this.detail = 'CLI 未登录：请点「登录 CLI」，再点「打开登录页面」完成浏览器登录。';
      return this.state();
    }
    try {
      const cli = await resolveWorkbuddy(this.cfg);
      const { stdout } = await exec(cli.command, [...cli.args, '-p', '--tools', '', '只回复 OK'], {
        cwd: CLI_HOME,
        env: bridgeEnv(),
        timeout: 45_000,
        windowsHide: true,
      });
      const text = `${stdout}`.trim();
      this.authenticated = !/Authentication required|Please use \/login/i.test(text);
      this.detail = this.authenticated ? 'CLI 已登录，可以执行任务。' : text.slice(0, 300);
    } catch (error) {
      const failure = error as Error & { stdout?: string; stderr?: string };
      const text = `${failure.stdout ?? ''}${failure.stderr ?? ''}${failure.message ?? ''}`;
      this.authenticated = !/Authentication required|Please use \/login/i.test(text);
      this.detail = text.trim().slice(0, 400) || 'CLI 登录状态检查失败。';
    }
    return this.state();
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.loginPending = false;
    if (!child || child.killed) return;
    child.kill();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 2000);
      timer.unref?.();
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
  }

  /** Raw HTTP (no fetch/global proxy dispatcher); the gateway requires x-codebuddy-request: 1. */
  private httpJson(method: string, path: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const headers: Record<string, string | number> = { 'x-codebuddy-request': '1' };
      if (payload !== undefined) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = Buffer.byteLength(payload);
      }
      const req = httpRequest({
        host: '127.0.0.1', port: this.port, method, path, headers,
        agent: false, timeout: 8000,
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          text += chunk;
          if (text.length > 256_000) req.destroy(new Error(`${path} 响应过大`));
        });
        res.on('end', () => {
          const code = res.statusCode ?? 0;
          if (code < 200 || code >= 300) { reject(new Error(`${path} 返回 HTTP ${code}: ${text.slice(0, 200)}`)); return; }
          try { resolve(JSON.parse(text) as Record<string, unknown>); }
          catch { reject(new Error(`${path} 返回非 JSON: ${text.slice(0, 200)}`)); }
        });
      });
      req.on('timeout', () => req.destroy(new Error(`${path} 超时`)));
      req.on('error', reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  private async waitHealth(): Promise<void> {
    let last = '';
    for (let i = 0; i < 90; i += 1) {
      if (!this.child || this.child.killed) throw new Error('登录服务进程已退出。');
      try {
        await this.httpJson('GET', '/api/v1/health');
        return;
      } catch (error) { last = error instanceof Error ? error.message : String(error); }
      await sleep(400);
    }
    throw new Error(`登录服务启动超时（最后一次探测：${last}）。`);
  }

  private post(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.httpJson('POST', path, body);
  }

  private get(path: string): Promise<Record<string, unknown>> {
    return this.httpJson('GET', path);
  }
}

export async function cliCredentialsExist(): Promise<boolean> {
  try {
    const entries = await readdir(CLI_HOME);
    return entries.length > 0;
  } catch { return false; }
}

export function cliHomePath(): string { return join(CLI_HOME); }
