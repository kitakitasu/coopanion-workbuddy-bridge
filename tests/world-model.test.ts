import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, type WorkbuddyConfigSection } from '../src/config.ts';
import { WorkbuddyWorld } from '../src/world.ts';

function makeWorld(model = '') {
  const cfg: WorkbuddyConfigSection = { ...DEFAULT_CONFIG, defaultWorkspace: 'C:/work', allowedWorkspaces: 'C:/work', model };
  const persist = vi.fn();
  const world = new WorkbuddyWorld({
    cfg,
    persist,
    modelLister: async () => ['glm-5.4', 'hy4std', 'future-model-9'],
  });
  return { cfg, persist, world };
}

function tool(world: WorkbuddyWorld, name: string) {
  const found = world.tools().find((item) => item.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

describe('WorkbuddyWorld model tools', () => {
  it('lists available models and marks the current one', async () => {
    const { world } = makeWorld('glm-5.4');
    const output = String(await tool(world, 'workbuddy_models').handler({}, undefined));
    expect(output).toContain('当前模型：glm-5.4');
    expect(output).toContain('* glm-5.4');
    expect(output).toContain('future-model-9');
  });

  it('switches the model and writes it back through persist', async () => {
    const { cfg, persist, world } = makeWorld();
    const output = String(await tool(world, 'workbuddy_set_model').handler({ model: '混元' }, undefined));
    expect(output).toContain('hy4std');
    expect(cfg.model).toBe('hy4std');
    expect(persist).toHaveBeenCalledWith({ model: 'hy4std' });
  });

  it('clears the override with default', async () => {
    const { cfg, persist, world } = makeWorld('glm-5.4');
    await tool(world, 'workbuddy_set_model').handler({ model: 'default' }, undefined);
    expect(cfg.model).toBe('');
    expect(persist).toHaveBeenCalledWith({ model: '' });
  });

  it('rejects an invalid model without touching persist', async () => {
    const { persist, world } = makeWorld();
    const output = String(await tool(world, 'workbuddy_set_model').handler({ model: '不是模型' }, undefined));
    expect(output).toContain('切换失败');
    expect(persist).not.toHaveBeenCalled();
  });

  it('validates a one-off model before assigning', async () => {
    const { world } = makeWorld();
    const output = String(await tool(world, 'workbuddy_assign').handler({ task: '写个测试', model: '不太对' }, undefined));
    expect(output).toContain('指派失败');
    expect(output).toContain('workbuddy_models');
  });
});
