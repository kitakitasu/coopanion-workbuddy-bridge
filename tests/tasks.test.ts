import { describe, expect, it } from 'vitest';
import { formatTasks, TaskRegistry } from '../src/tasks.ts';

describe('TaskRegistry', () => {
  it('tracks task states and active count', () => {
    const registry = new TaskRegistry();
    registry.create('wb_1', 'wb_1', 'task one', 'C:/work');
    registry.create('wb_2', 'wb_2', 'task two', 'C:/work');
    expect(registry.active()).toBe(2);
    registry.patch('wb_1', { status: 'running', startedAt: 1 });
    registry.patch('wb_2', { status: 'done', finishedAt: 2, summary: 'ok' });
    expect(registry.active()).toBe(1);
    expect(formatTasks(registry.list())).toContain('wb_1');
    expect(formatTasks(registry.list())).toContain('结论 ok');
  });

  it('returns an empty list message', () => {
    expect(formatTasks([])).toBe('当前没有 WorkBuddy 任务。');
  });
});
