// Workspace navigation (spec 0005 W6, docs/11 §1): each item declares its product and, optionally,
// the permission it needs. Items the user can't use are not rendered. The API stays the enforcement point.
import type { Permission, ProductKey } from '@univarse/contracts';

export type NavIcon = 'home' | 'users' | 'staff' | 'structure' | 'programmes' | 'courses' | 'calendar' | 'imports' | 'products' | 'settings' | 'documents' | 'export';

export interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon?: NavIcon;
  readonly product: ProductKey;
  /** The permission it needs; with a list, any one of them. */
  readonly requires?: Permission | readonly Permission[];
  /** Spec 0044 Q14: the page's routes are scoped, so a grant on a unit is enough to show it (it sees its own part). */
  readonly unitScoped?: true;
  /** Spec 0047 PR D1: a grant on a programme (a coordinator's) is enough too. Only for pages that read programmes (Q22). */
  readonly programmeScoped?: true;
}

/** Every workspace page. New pages are added here with their product and permission. */
export const NAV: readonly NavItem[] = [
  { href: '/workspace', label: 'Home', icon: 'home', product: 'core' },
  { href: '/workspace/documents', label: 'Documents', icon: 'documents', product: 'core', requires: 'files.file.upload', unitScoped: true },
  { href: '/workspace/users', label: 'Users', icon: 'users', product: 'core', requires: 'identity.user.view' },
  // Spec 0044 PR C: the staff desk and roll, for everyone who may see staff (an HOD sees their department's).
  { href: '/workspace/staff', label: 'Staff', icon: 'staff', product: 'core', requires: 'staff.profile.view', unitScoped: true },
  // Spec 0042: the org tree, for everyone who may see it (a scoped grant sees its own part).
  { href: '/workspace/structure', label: 'Structure', icon: 'structure', product: 'core', requires: 'org.unit.view', unitScoped: true },
  { href: '/workspace/programmes', label: 'Programmes', icon: 'programmes', product: 'core', requires: 'catalogue.programme.view', unitScoped: true, programmeScoped: true },
  { href: '/workspace/courses', label: 'Courses', icon: 'courses', product: 'core', requires: 'catalogue.course.view', unitScoped: true, programmeScoped: true },
  // Spec 0049 Q21: the academic calendar, for every role (a role held on a unit or a programme reads it too).
  { href: '/workspace/calendar', label: 'Calendar', icon: 'calendar', product: 'core', requires: 'calendar.view', unitScoped: true, programmeScoped: true },
  // Spec 0043: imports, for those who may use an importer (the structure's or, spec 0044, the staff's).
  { href: '/workspace/imports', label: 'Imports', icon: 'imports', product: 'core', requires: ['org.unit.manage', 'staff.profile.manage', 'catalogue.programme.manage', 'catalogue.course.manage'], unitScoped: true },
  { href: '/workspace/products', label: 'Products', icon: 'products', product: 'core', requires: 'settings.product.manage' },
  { href: '/workspace/settings', label: 'Settings', icon: 'settings', product: 'core', requires: 'settings.tenant.view' },
  // Spec 0038 Q7: the institution's full export, for its IT Admins.
  { href: '/workspace/export', label: 'Data export', icon: 'export', product: 'core', requires: 'data.export.request' },
];

/**
 * The items to show: product active for the institution AND permission held by the user, institution-wide or, for a
 * page whose routes are scoped, on a unit (`unitPermissions`, spec 0044 Q14), and for a page that reads programmes, on
 * a programme (`programmePermissions`, spec 0047 PR D1).
 */
export function buildNav<T extends NavItem>(
  items: readonly T[],
  permissions: readonly string[],
  activeProducts: readonly string[],
  unitPermissions: readonly string[] = [],
  programmePermissions: readonly string[] = [],
): T[] {
  const perms = new Set(permissions);
  const onUnits = new Set(unitPermissions);
  const onProgrammes = new Set(programmePermissions);
  const active = new Set(activeProducts);
  const one = (i: NavItem, p: Permission) => perms.has(p) || (i.unitScoped === true && onUnits.has(p)) || (i.programmeScoped === true && onProgrammes.has(p));
  const held = (i: NavItem) => i.requires === undefined || (typeof i.requires === 'string' ? one(i, i.requires) : i.requires.some((p) => one(i, p)));
  return items.filter((i) => active.has(i.product) && held(i));
}
