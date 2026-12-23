import { describe, expect, it } from 'vitest';
import { buildNav, NAV, type NavItem } from './nav';

const items: NavItem[] = [
  { href: '/workspace', label: 'Home', product: 'core' },
  { href: '/workspace/users', label: 'Users', product: 'core', requires: 'identity.user.view' },
  { href: '/workspace/bursary', label: 'Bursary', product: 'bursary' },
  { href: '/workspace/admissions/review', label: 'Review', product: 'admissions', requires: 'identity.user.manage' },
];
const hrefs = (n: NavItem[]) => n.map((i) => i.href);

describe('[W6] navigation from permissions and active products', () => {
  it('shows core items without a permission to everyone', () => {
    expect(hrefs(buildNav(items, [], ['core']))).toEqual(['/workspace']);
  });

  it('shows a permission-gated item only to holders of that permission', () => {
    expect(hrefs(buildNav(items, ['identity.user.view'], ['core']))).toEqual(['/workspace', '/workspace/users']);
  });

  it('hides items of inactive products, even from users with the permission', () => {
    expect(hrefs(buildNav(items, ['identity.user.manage'], ['core']))).toEqual(['/workspace']);
    expect(hrefs(buildNav(items, ['identity.user.manage'], ['core', 'admissions']))).toContain('/workspace/admissions/review');
  });

  it('[spec 0044 Q14] a permission held on a unit shows only a page whose routes are scoped', () => {
    const scoped: NavItem[] = [...items, { href: '/workspace/structure', label: 'Structure', product: 'core', requires: 'org.unit.view', unitScoped: true }];
    expect(hrefs(buildNav(scoped, [], ['core'], ['org.unit.view', 'identity.user.view']))).toEqual(['/workspace', '/workspace/structure']);
    expect(hrefs(buildNav(scoped, ['org.unit.view'], ['core']))).toContain('/workspace/structure');
    expect(hrefs(buildNav(scoped, [], ['core']))).toEqual(['/workspace']);
    expect(NAV.filter((i) => i.unitScoped).map((i) => i.href)).toEqual(['/workspace/documents', '/workspace/staff', '/workspace/structure', '/workspace/programmes', '/workspace/courses', '/workspace/calendar', '/workspace/imports']);
  });

  it('[spec 0044 PR C] an item needing any of several permissions shows for each of them, on a unit too', () => {
    const imports = NAV.filter((i) => i.href === '/workspace/imports');
    expect(hrefs(buildNav(imports, ['org.unit.manage'], ['core']))).toEqual(['/workspace/imports']);
    expect(hrefs(buildNav(imports, [], ['core'], ['staff.profile.manage']))).toEqual(['/workspace/imports']);
    expect(hrefs(buildNav(imports, ['staff.profile.view'], ['core'], ['staff.profile.view']))).toEqual([]);
  });

  it('[spec 0047 PR D1] Programmes shows on a programme grant (a coordinator); a programme grant shows nothing else', () => {
    const coordinator = ['catalogue.accreditation.view', 'catalogue.course.view', 'catalogue.programme.view', 'org.unit.view', 'staff.profile.view'];
    expect(hrefs(buildNav(NAV, [], ['core'], [], coordinator))).toEqual(['/workspace', '/workspace/programmes', '/workspace/courses']);
    expect(hrefs(buildNav(NAV, [], ['core'], ['catalogue.programme.view']))).toEqual(['/workspace', '/workspace/programmes']);
    expect(NAV.filter((i) => i.programmeScoped).map((i) => i.href)).toEqual(['/workspace/programmes', '/workspace/courses', '/workspace/calendar']);
    // Spec 0049 Q21: the calendar is every role's, a coordinator's included.
    expect(hrefs(buildNav(NAV, [], ['core'], [], [...coordinator, 'calendar.view']))).toEqual(['/workspace', '/workspace/programmes', '/workspace/courses', '/workspace/calendar']);
  });

  it('[spec 0047 PR D2] Courses shows to anyone who reads courses somewhere; Imports to those who manage programmes or courses', () => {
    expect(hrefs(buildNav(NAV, [], ['core'], ['catalogue.course.view']))).toEqual(['/workspace', '/workspace/courses']);
    expect(hrefs(buildNav(NAV, ['catalogue.course.view'], ['core']))).toEqual(['/workspace', '/workspace/courses']);
    const imports = NAV.filter((i) => i.href === '/workspace/imports');
    expect(hrefs(buildNav(imports, [], ['core'], ['catalogue.course.manage']))).toEqual(['/workspace/imports']);
    expect(hrefs(buildNav(imports, ['catalogue.programme.manage'], ['core']))).toEqual(['/workspace/imports']);
    expect(hrefs(buildNav(imports, ['catalogue.course.view'], ['core']))).toEqual([]);
  });

  it('[spec 0044 PR C] Staff shows to a viewer on a unit (an HOD), never to someone without the permission', () => {
    const staff = NAV.filter((i) => i.href === '/workspace/staff');
    expect(hrefs(buildNav(staff, [], ['core'], ['staff.profile.view']))).toEqual(['/workspace/staff']);
    expect(hrefs(buildNav(staff, ['files.file.upload', 'org.unit.view'], ['core'], ['org.unit.view']))).toEqual([]);
  });

  it('needs both: active product AND permission', () => {
    expect(hrefs(buildNav(items, [], ['core', 'bursary', 'admissions']))).toEqual(['/workspace', '/workspace/bursary']);
  });

  it('every real nav item points into the workspace', () => {
    for (const i of NAV) expect(i.href.startsWith('/workspace')).toBe(true);
  });
});
