import { describe, expect, it } from 'vitest';
import { formatModels, KNOWN_MODELS, parseModelHelp, resolveModelInput } from '../src/models.ts';

describe('resolveModelInput', () => {
  it('accepts exact ids, friendly aliases and reset words', () => {
    expect(resolveModelInput('glm-5.4')).toEqual({ ok: true, model: 'glm-5.4', known: true });
    expect(resolveModelInput('HY4STD')).toEqual({ ok: true, model: 'hy4std', known: true });
    expect(resolveModelInput('混元')).toEqual({ ok: true, model: 'hy4std', known: true });
    expect(resolveModelInput('GLM 5.4')).toEqual({ ok: true, model: 'glm-5.4', known: true });
    expect(resolveModelInput('default')).toEqual({ ok: true, model: '', known: true });
    expect(resolveModelInput('')).toEqual({ ok: true, model: '', known: true });
  });

  it('passes through well-formed unknown ids so new CLI models still work', () => {
    expect(resolveModelInput('future-model-9')).toEqual({ ok: true, model: 'future-model-9', known: false });
  });

  it('rejects values that cannot be model ids', () => {
    const result = resolveModelInput('切换成很厉害的模型！');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('workbuddy_models');
  });
});

describe('parseModelHelp', () => {
  it('extracts model ids from the CLI --help line', () => {
    const help = '  --model <model>  Model for the current session. Currently supported: (hy4std, glm-5.4, deepseek-v4-pro)';
    expect(parseModelHelp(help)).toEqual(['hy4std', 'glm-5.4', 'deepseek-v4-pro']);
  });

  it('returns nothing when the help format changes', () => {
    expect(parseModelHelp('--model <model>')).toEqual([]);
  });
});

describe('formatModels', () => {
  it('marks the current model and merges discovered ids with the built-in list', () => {
    const text = formatModels('glm-5.4', ['new-model-x']);
    expect(text).toContain('当前模型：glm-5.4');
    expect(text).toContain('* glm-5.4');
    expect(text).toContain('new-model-x');
    expect(text).toContain(KNOWN_MODELS[0].id);
  });
});
