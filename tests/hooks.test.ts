import { describe, expect, it } from 'vitest';
import { hookMatchesRunner, mergeHookEntries, withoutOurHook, type HookEntry } from '../src/hooks.ts';
import { HOOK_RUNNER } from '../src/config.ts';
import { runtimeCommand } from '../hook-runtime.ts';

const ours = { type: 'command', command: `node ${HOOK_RUNNER} workbuddy`, timeout: 5 };
const other = { type: 'command', command: 'node another-hook.mjs', timeout: 5 };

describe('hook entry merging', () => {
  it('preserves hooks from other plugins', () => {
    const entries: HookEntry[] = [{ hooks: [other] }];
    const next = mergeHookEntries(entries, ours);
    expect(next).toHaveLength(2);
    expect(next[0]?.hooks).toEqual([other]);
    expect(next[1]?.hooks).toEqual([ours]);
  });

  it('replaces our own hook instead of stacking it', () => {
    const entries: HookEntry[] = [{ hooks: [ours] }];
    const next = mergeHookEntries(entries, { ...ours, timeout: 10 });
    expect(next).toHaveLength(1);
    expect(next[0]?.hooks).toHaveLength(1);
    expect(next[0]?.hooks?.[0]?.timeout).toBe(10);
  });

  it('removes only our hook on uninstall', () => {
    const entries: HookEntry[] = [{ hooks: [other, ours] }];
    expect(withoutOurHook(entries)).toEqual([{ hooks: [other] }]);
  });
});

describe('hook detection', () => {
  it('finds our runner inside the encoded Windows command', () => {
    const command = runtimeCommand(`C:\\hooks\\${HOOK_RUNNER}`, 'workbuddy', '', false);
    expect(hookMatchesRunner({ type: 'command', command })).toBe(true);
  });
});
