/**
 * Spec 0051 (ADR-044): a training sandbox's rules. Pure, so they're tested without a database. Code asks for a tenant's
 * kind, never for its name: the address below is only how people find it.
 */
import type { TenantStatusName } from './tenant-registry.js';

export type TenantKindName = 'INSTITUTION' | 'SANDBOX';

// ── The address (Q3)

const TRAINING = /-training[0-9]*$/;
/** Whether an address ends as a sandbox's does. No institution may take one (the database refuses it too). */
export const isTrainingSlug = (slug: string): boolean => TRAINING.test(slug);

/** The institution's nth sandbox: `fed-poly-training`, then `fed-poly-training2`. */
export const sandboxSlug = (institutionSlug: string, n: number): string => `${institutionSlug}-training${n <= 1 ? '' : String(n)}`;

/**
 * The next sandbox's address, after every one used before (a closed one keeps its address for good). `taken` holds
 * every address already used that starts the same way; one an institution took before they were reserved is passed over.
 */
export function nextSandboxSlug(institutionSlug: string, taken: readonly string[]): string {
  const used = new Set(taken);
  let n = 1;
  for (const slug of taken) {
    const m = slug.startsWith(`${institutionSlug}-training`) ? /^([0-9]*)$/.exec(slug.slice(institutionSlug.length + '-training'.length)) : null;
    if (m) n = Math.max(n, (m[1] ? Number(m[1]) : 1) + 1);
  }
  while (used.has(sandboxSlug(institutionSlug, n))) n += 1;
  return sandboxSlug(institutionSlug, n);
}

/** How a sandbox is named, so its emails and lists say what it is. */
export const SANDBOX_NAME_SUFFIX = ' (Training)';
export function sandboxName(name: string, maxLength: number): string {
  return `${name.slice(0, maxLength - SANDBOX_NAME_SUFFIX.length).trimEnd()}${SANDBOX_NAME_SUFFIX}`;
}

// ── Its life (Q4, Q17, Q19)

/** Q4: an institution that's onboarding or live may have one. */
export const mayHaveSandbox = (t: { readonly kind: TenantKindName; readonly status: TenantStatusName }): boolean =>
  t.kind === 'INSTITUTION' && (t.status === 'ONBOARDING' || t.status === 'ACTIVE');

/** Q3: open until it's closed. A sandbox whose provisioning stopped is open too: it's resumed or closed. */
export const sandboxOpen = (status: TenantStatusName): boolean => status !== 'ARCHIVED' && status !== 'PURGED';

/** Q17: an institution in one of these has no sandbox anyone can use. */
export const closesSandbox = (institution: TenantStatusName): boolean => institution === 'SUSPENDED' || institution === 'ARCHIVED' || institution === 'PURGED';
