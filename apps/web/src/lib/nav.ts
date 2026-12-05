// Workspace navigation (spec 0005 W6, docs/11 §1): each item declares its product and, optionally,
// the permission it needs. Items the user can't use are not rendered. The API stays the enforcement point.
import type { Permission, ProductKey } from '@univarse/contracts';

export type NavIcon = 'home' | 'users' | 'structure' | 'imports' | 'products' | 'settings' | 'documents' | 'export';

export interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon?: NavIcon;
  readonly product: ProductKey;
  readonly requires?: Permission;
  /** Spec 0044 Q14: the page's routes are scoped, so a grant on a unit is enough to show it (it sees its own part). */
  readonly unitScoped?: true;
}

/** Every workspace page. New pages are added here with their product and permission. */
export const NAV: readonly NavItem[] = [
  { href: '/workspace', label: 'Home', icon: 'home', product: 'core' },
  { href: '/workspace/documents', label: 'Documents', icon: 'documents', product: 'core', requires: 'files.file.upload', unitScoped: true },
  { href: '/workspace/users', label: 'Users', icon: 'users', product: 'core', requires: 'identity.user.view' },
  // Spec 0042: the org tree, for everyone who may see it (a scoped grant sees its own part).
  { href: '/workspace/structure', label: 'Structure', icon: 'structure', product: 'core', requires: 'org.unit.view', unitScoped: true },
  // Spec 0043: imports, for those who may use an importer (today the structure's, so its permission).
  { href: '/workspace/imports', label: 'Imports', icon: 'imports', product: 'core', requires: 'org.unit.manage', unitScoped: true },
  { href: '/workspace/products', label: 'Products', icon: 'products', product: 'core', requires: 'settings.product.manage' },
  { href: '/workspace/settings', label: 'Settings', icon: 'settings', product: 'core', requires: 'settings.tenant.view' },
  // Spec 0038 Q7: the institution's full export, for its IT Admins.
  { href: '/workspace/export', label: 'Data export', icon: 'export', product: 'core', requires: 'data.export.request' },
];

/**
 * The items to show: product active for the institution AND permission held by the user, institution-wide or, for a
 * page whose routes are scoped, on a unit (`unitPermissions`, spec 0044 Q14).
 */
export function buildNav(
  items: readonly NavItem[],
  permissions: readonly string[],
  activeProducts: readonly string[],
  unitPermissions: readonly string[] = [],
): NavItem[] {
  const perms = new Set(permissions);
  const onUnits = new Set(unitPermissions);
  const active = new Set(activeProducts);
  const held = (i: NavItem) => i.requires === undefined || perms.has(i.requires) || (i.unitScoped === true && onUnits.has(i.requires));
  return items.filter((i) => active.has(i.product) && held(i));
}
