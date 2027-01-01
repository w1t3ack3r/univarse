// Spec 0050 Q4: what the institution configures on pages of its own, for the Settings page: one line on what each holds,
// and who can change it. A person sees only those they can open; the API decides what they can do there.
import { SYSTEM_ROLE_PERMISSIONS, SYSTEM_ROLES, type Permission } from '@univarse/contracts';
import type { NavItem } from '@/lib/nav';

export interface SettingLink extends NavItem {
  readonly holds: string;
  /** What changing it takes. The checklist has nothing to change. */
  readonly manage?: Permission;
}

export const SETTING_LINKS: readonly SettingLink[] = [
  { href: '/workspace/settings/setup', label: 'Setup checklist', icon: 'settings', product: 'core', requires: 'settings.tenant.view', holds: 'What your institution still has to set up, and where.' },
  { href: '/workspace/settings/branding', label: 'Branding', icon: 'settings', product: 'core', requires: 'settings.tenant.view', holds: 'Your colour and logo, and the letterhead your documents will carry.', manage: 'settings.branding.manage' },
  { href: '/workspace/settings/payments', label: 'Payment connections', icon: 'settings', product: 'core', requires: 'settings.tenant.view', holds: 'The providers your institution will collect fees through, and their keys.', manage: 'settings.integration.manage' },
  { href: '/workspace/settings/messaging', label: 'Email and SMS', icon: 'settings', product: 'core', requires: 'settings.tenant.view', holds: 'The name on your emails, where replies go, and your SMS sender ID.', manage: 'settings.branding.manage' },
  { href: '/workspace/products', label: 'Products', icon: 'products', product: 'core', requires: 'settings.product.manage', holds: 'The parts of UniVarse your institution has switched on.', manage: 'settings.product.manage' },
  { href: '/workspace/structure/types', label: 'Unit types', icon: 'structure', product: 'core', requires: 'org.unit.view', holds: 'The kinds of unit you have, such as faculties and departments, and what each may hold.', manage: 'org.unit_type.manage' },
  { href: '/workspace/staff/settings', label: 'Staff settings', icon: 'staff', product: 'core', requires: 'staff.catalogue.manage', holds: 'Your staff categories, ranks and grades, and your offices.', manage: 'staff.catalogue.manage' },
  { href: '/workspace/academic-settings', label: 'Academic settings', icon: 'programmes', product: 'core', requires: 'catalogue.programme.view', holds: 'Qualifications, entry modes, course levels and tags, and who approves a curriculum.', manage: 'catalogue.settings.manage' },
  { href: '/workspace/academic-settings#calendar-types', label: 'Calendar types', icon: 'calendar', product: 'core', requires: 'catalogue.programme.view', holds: 'The kinds of period and window your calendar can have, such as SIWES or course registration.', manage: 'calendar.manage' },
];

/** The roles that hold a permission, in words: "the Institution Administrator or the Registrar". */
export function whoCan(permission: Permission): string {
  const names = SYSTEM_ROLES.filter(([key]) => SYSTEM_ROLE_PERMISSIONS[key]?.includes(permission)).map(([, name]) => `the ${name}`);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1) ?? ''}` : (names[0] ?? 'UniVarse');
}
