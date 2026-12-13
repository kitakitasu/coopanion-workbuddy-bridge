import { describe, expect, it } from 'vitest';
import { BRIDGE_ID, DEFAULT_CONFIG, workbuddyConfigGroups } from '../src/config.ts';
import { workbuddyDefinition } from '../src/definition.ts';

describe('World 配置声明', () => {
  const groups = workbuddyConfigGroups();
  const prefix = `worlds.${BRIDGE_ID}.`;

  it('所有配置项都写入 worlds.workbuddy-bridge 段', () => {
    expect(groups).toHaveLength(1);
    expect(groups[0].id).toBe(`world:${BRIDGE_ID}`);
    expect(groups[0].owner).toBe(`world:${BRIDGE_ID}`);
    const keys = Object.keys(groups[0].schema.properties);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key.startsWith(prefix)).toBe(true);
    }
  });

  it('每个配置项都有对应的默认值', () => {
    const defaults = workbuddyDefinition().defaults();
    for (const key of Object.keys(groups[0].schema.properties)) {
      const leaf = key.slice(prefix.length);
      expect(leaf in defaults).toBe(true);
    }
    expect(DEFAULT_CONFIG.defaultWorkspace).toBe('');
    expect(DEFAULT_CONFIG.allowedWorkspaces).toBe('');
  });
});
