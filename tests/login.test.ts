import { describe, expect, it } from 'vitest';
import { CliLoginManager } from '../src/login.ts';

/**
 * Regression: the CLI gateway rejects requests without `x-codebuddy-request: 1`.
 * Only WorkBuddy-spawned shells have CODEBUDDY_DISABLE_REQUEST_VALIDATION=1, so
 * remove it to reproduce the Coopanion World runtime.
 */
describe('CliLoginManager', () => {
  it('starts the gateway and obtains a browser login URL', async (ctx) => {
    const saved = process.env.CODEBUDDY_DISABLE_REQUEST_VALIDATION;
    delete process.env.CODEBUDDY_DISABLE_REQUEST_VALIDATION;
    const manager = new CliLoginManager();
    try {
      let state;
      try {
        state = await manager.start();
      } catch (error) {
        // This regression test needs the real WorkBuddy login endpoint. Skip when
        // the sandbox/network blocks it rather than failing unrelated model tests.
        if (error instanceof Error && /超时|timeout/i.test(error.message)) {
          ctx.skip();
          return;
        }
        throw error;
      }
      expect(state.authUrl).toMatch(/^https:\/\//);
      expect(state.cliHome).toContain('cli-home');
      const polled = await manager.poll();
      expect(polled.loginPending || polled.authenticated).toBe(true);
    } finally {
      await manager.stop();
      if (saved === undefined) delete process.env.CODEBUDDY_DISABLE_REQUEST_VALIDATION;
      else process.env.CODEBUDDY_DISABLE_REQUEST_VALIDATION = saved;
    }
  }, 90_000);
});
