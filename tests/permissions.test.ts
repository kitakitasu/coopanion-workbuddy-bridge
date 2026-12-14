import { describe, expect, it } from 'vitest';
import {
  formatPermissions,
  isValidPermission,
  PERMISSION_CHOICES,
  resolvePermissionInput,
} from '../src/permissions.ts';

describe('resolvePermissionInput', () => {
  it('accepts exact ids and marks default as the empty override', () => {
    expect(resolvePermissionInput('bypassPermissions')).toEqual({ ok: true, mode: 'bypassPermissions' });
    expect(resolvePermissionInput('acceptEdits')).toEqual({ ok: true, mode: 'acceptEdits' });
    expect(resolvePermissionInput('default')).toEqual({ ok: true, mode: '' });
    expect(resolvePermissionInput('')).toEqual({ ok: true, mode: '' });
  });

  it('accepts friendly aliases Coo might say', () => {
    expect(resolvePermissionInput('完全访问')).toEqual({ ok: true, mode: 'bypassPermissions' });
    expect(resolvePermissionInput('full access')).toEqual({ ok: true, mode: 'bypassPermissions' });
    expect(resolvePermissionInput('yolo')).toEqual({ ok: true, mode: 'bypassPermissions' });
    expect(resolvePermissionInput('接受编辑')).toEqual({ ok: true, mode: 'acceptEdits' });
  });

  it('rejects unknown modes', () => {
    const result = resolvePermissionInput('乱七八糟');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('workbuddy_permissions');
  });

  it('validity check covers all offered modes plus the empty override', () => {
    for (const mode of PERMISSION_CHOICES) expect(isValidPermission(mode.id)).toBe(true);
    expect(isValidPermission('')).toBe(true);
    expect(isValidPermission('unknown')).toBe(false);
  });
});

describe('formatPermissions', () => {
  it('marks the current mode and explains full access', () => {
    const text = formatPermissions('bypassPermissions');
    expect(text).toContain('当前权限模式：');
    expect(text).toContain('* bypassPermissions');
    expect(text).toContain('跳过权限确认');
    expect(text).toContain('白名单目录');
  });
});
