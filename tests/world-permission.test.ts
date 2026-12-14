import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, type WorkbuddyConfigSection } from '../src/config.ts';
import { WorkbuddyWorld } from '../src/world.ts';

function makeWorld(permissionMode = 'default') {
  const cfg: WorkbuddyConfigSection = {
    ...DEFAULT_CONFIG,
    defaultWorkspace: 'C:/work',
    allowedWorkspaces: 'C:/work',
    permissionMode: permissionMode as WorkbuddyConfigSection['permissionMode'],
  };
  const persist = vi.fn();
  const world = new WorkbuddyWorld({ cfg, persist, modelLister: async () => [] });
  return { cfg, persist, world };
}

function tool(world: WorkbuddyWorld, name: string) {
  const found = world.tools().find((item) => item.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

describe('WorkbuddyWorld permission tools', () => {
  it('lists permission modes and marks the current one', async () => {
    const { world } = makeWorld('bypassPermissions');
    const output = String(await tool(world, 'workbuddy_permissions').handler({}, undefined));
    expect(output).toContain('bypassPermissions');
    expect(output).toContain('* bypassPermissions');
    expect(output).toContain('acceptEdits');
  });

  it('switches the permission mode and persists it', async () => {
    const { cfg, persist, world } = makeWorld();
    const output = String(await tool(world, 'workbuddy_set_permission').handler({ mode: '完全访问' }, undefined));
    expect(output).toContain('bypassPermissions');
    expect(output).toContain('跳过权限确认');
    expect(cfg.permissionMode).toBe('bypassPermissions');
    expect(persist).toHaveBeenCalledWith({ permissionMode: 'bypassPermissions' });
  });

  it('restores default with the default keyword', async () => {
    const { cfg, persist, world } = makeWorld('bypassPermissions');
    await tool(world, 'workbuddy_set_permission').handler({ mode: 'default' }, undefined);
    expect(cfg.permissionMode).toBe('default');
    expect(persist).toHaveBeenCalledWith({ permissionMode: 'default' });
  });

  it('rejects an invalid mode without persisting', async () => {
    const { persist, world } = makeWorld();
    const output = String(await tool(world, 'workbuddy_set_permission').handler({ mode: '乱来' }, undefined));
    expect(output).toContain('切换失败');
    expect(persist).not.toHaveBeenCalled();
  });

  it('validates a one-off permissionMode before assigning', async () => {
    const { world } = makeWorld();
    const output = String(await tool(world, 'workbuddy_assign').handler({ task: '写测试', permissionMode: ' nonsense ' }, undefined));
    expect(output).toContain('指派失败');
    expect(output).toContain('workbuddy_permissions');
  });
});
