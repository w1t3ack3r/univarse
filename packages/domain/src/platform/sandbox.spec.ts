import { describe, expect, it } from 'vitest';
import { closesSandbox, isTrainingSlug, mayHaveSandbox, nextSandboxSlug, sandboxName, sandboxOpen, sandboxSlug } from './sandbox.js';
import type { TenantStatusName } from './tenant-registry.js';

const STATUSES: readonly TenantStatusName[] = ['REQUESTED', 'PROVISIONING', 'ONBOARDING', 'ACTIVE', 'SUSPENDED', 'OFFBOARDING', 'ARCHIVED', 'PURGED'];

describe('spec 0051: a training sandbox', () => {
  it('[Q3] its address is the institution’s, then a number after each one used', () => {
    expect(nextSandboxSlug('fed-poly', [])).toBe('fed-poly-training');
    expect(nextSandboxSlug('fed-poly', ['fed-poly-training'])).toBe('fed-poly-training2');
    expect(nextSandboxSlug('fed-poly', ['fed-poly-training', 'fed-poly-training2'])).toBe('fed-poly-training3');
    // Numbers aren't letters: 10 comes after 9.
    expect(nextSandboxSlug('fed-poly', ['fed-poly-training9', 'fed-poly-training10'])).toBe('fed-poly-training11');
    // Another address that only starts the same way doesn't count.
    expect(nextSandboxSlug('fed-poly', ['fed-poly-training-college', 'fed-poly-trainings'])).toBe('fed-poly-training');
    expect(nextSandboxSlug('training', ['training-training'])).toBe('training-training2');
    for (const n of [1, 2, 10]) expect(isTrainingSlug(sandboxSlug('fed-poly', n))).toBe(true);
  });

  it('its name says what it is, within the limit', () => {
    expect(sandboxName('Federal Polytechnic', 200)).toBe('Federal Polytechnic (Training)');
    const long = sandboxName('x'.repeat(200), 200);
    expect([long.length, long.endsWith('x (Training)')]).toEqual([200, true]);
    expect(sandboxName('Federal Polytechnic', 19)).toBe('Federal (Training)');
  });

  it('[Q4, Q17, Q19] who may have one, when it is open, and what closes it', () => {
    expect(STATUSES.filter((status) => mayHaveSandbox({ kind: 'INSTITUTION', status }))).toEqual(['ONBOARDING', 'ACTIVE']);
    expect(STATUSES.filter((status) => mayHaveSandbox({ kind: 'SANDBOX', status }))).toEqual([]);
    expect(STATUSES.filter((s) => !sandboxOpen(s))).toEqual(['ARCHIVED', 'PURGED']);
    expect(STATUSES.filter(closesSandbox)).toEqual(['SUSPENDED', 'ARCHIVED', 'PURGED']);
  });
});
