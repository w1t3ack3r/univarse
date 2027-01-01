import { SYSTEM_ROLE_PERMISSIONS } from '@univarse/contracts';
import { describe, expect, it } from 'vitest';
import { buildNav } from '@/lib/nav';
import { SETTING_LINKS, whoCan } from './setting-links';

const seen = (role: string) => buildNav(SETTING_LINKS, SYSTEM_ROLE_PERMISSIONS[role] ?? [], ['core']).map((l) => l.label);

describe('[spec 0050 Q4] the pages Settings links to', () => {
  it('each person sees those they can open', () => {
    expect(seen('INSTITUTION_ADMIN')).toEqual(['Setup checklist', 'Branding', 'Payment connections', 'Email and SMS', 'Products', 'Unit types', 'Staff settings', 'Academic settings', 'Calendar types']);
    expect(seen('REGISTRAR')).toEqual(['Setup checklist', 'Branding', 'Payment connections', 'Email and SMS', 'Unit types', 'Staff settings', 'Academic settings', 'Calendar types']);
    expect(seen('STUDENT')).toEqual([]);
  });

  it('who can change each comes from the roles themselves', () => {
    expect(whoCan('settings.product.manage')).toBe('the Institution Administrator');
    expect(whoCan('settings.integration.manage')).toBe('the Institution Administrator');
    expect(whoCan('settings.branding.manage')).toBe('the Institution Administrator or the Registrar');
    expect(whoCan('settings.registration.manage')).toBe('the Registrar');
    expect(whoCan('staff.catalogue.manage')).toBe('the Institution Administrator or the Registrar');
    for (const l of SETTING_LINKS) if (l.manage) expect([l.label, whoCan(l.manage)]).not.toEqual([l.label, 'UniVarse']);
  });
});
