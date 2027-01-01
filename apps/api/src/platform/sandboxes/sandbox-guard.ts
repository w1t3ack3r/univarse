// Spec 0051 Q16, Q17: a training sandbox isn't a customer. It follows its institution, so the console's actions on an
// institution (suspending it, its departure, going live, its agreement, its record) refuse one, in plain words.
import type { TenantKindName } from '@univarse/domain';
import { ProblemError } from '../../shared/errors/problem.js';

export const isASandbox = () => new ProblemError(409, 'tenant.sandbox', 'A training sandbox follows its institution');

export function institutionOnly(t: { readonly kind: TenantKindName }): void {
  if (t.kind === 'SANDBOX') throw isASandbox();
}
