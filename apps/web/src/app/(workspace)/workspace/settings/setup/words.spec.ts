import { EVERY_ROLE_PERMISSIONS, SYSTEM_ROLE_PERMISSIONS } from '@univarse/contracts';
import { SETUP_ITEMS } from '@univarse/domain';
import { describe, expect, it } from 'vitest';
import { progress, setupRows, type SetupLine } from './words';

const line = (item: SetupLine['item'], state: SetupLine['state'], have: number | null = 0, need: number | null = 1): SetupLine => ({ item, state, have, need });
const admin = { permissions: [...EVERY_ROLE_PERMISSIONS, ...(SYSTEM_ROLE_PERMISSIONS.INSTITUTION_ADMIN ?? [])] };
const rows = (data: SetupLine[], me: Parameters<typeof setupRows>[1] = admin) => setupRows({ data, complete: false }, me, ['core']);

describe('[spec 0050 Q22] the setup checklist', () => {
  it('has words for every item, done and not, and the administrator can open the page for each', () => {
    for (const state of ['DONE', 'TO_DO'] as const) {
      const all = rows(SETUP_ITEMS.map((i) => line(i, state, 1, 1)));
      expect(all.map((r) => r.item)).toEqual([...SETUP_ITEMS]);
      for (const r of all) {
        expect(r.says).toMatch(/\.$/);
        expect(r.href, r.item).not.toBeNull();
      }
    }
  });
  it('counts how far they’ve got', () => {
    expect(rows([line('heads', 'TO_DO', 3, 12)])[0]?.says).toContain('3 of 12 departments have a head in office');
    expect(rows([line('heads', 'TO_DO', 0, 0)])[0]?.says).toContain('Add your departments first');
    expect(rows([line('curricula', 'DONE', 1, 1)])[0]?.says).toBe('Your programme has a published curriculum.');
  });
  it('[C12] a check that couldn’t run says so and isn’t counted as done', () => {
    const r = rows([line('structure', 'DONE'), line('staff', 'UNKNOWN', null, null)]);
    expect(r[1]?.says).toContain('couldn’t be checked');
    expect(progress(r)).toEqual({ done: 1, of: 2 });
  });
  it('gives no link to a page the person can’t open', () => {
    expect(rows([line('programmes', 'TO_DO'), line('logo', 'TO_DO')], { permissions: ['settings.tenant.view'] }).map((r) => r.href)).toEqual([null, '/workspace/settings/branding']);
  });
});
