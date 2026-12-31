// Spec 0037 Q10, spec 0050 B8: who "every administrator" is, in one place: active accounts with an address that hold the
// IT Admin's permission now.
import type { TenantTx } from '@univarse/db';
import { IT_ADMIN_PERMISSION } from './notice-board.service.js';

export async function itAdminAddresses(tx: TenantTx, now: Date): Promise<string[]> {
  const admins = await tx.userAccount.findMany({
    where: {
      status: 'ACTIVE',
      email: { not: null },
      roleAssignments: { some: { revokedAt: null, validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gt: now } }], role: { permissions: { has: IT_ADMIN_PERMISSION } } } },
    },
    select: { email: true },
  });
  return admins.flatMap((a) => (a.email ? [a.email] : []));
}
