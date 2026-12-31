// Spec 0050 Q16, B12: the name an institution's email carries and where replies go, read as an email is sent. The name is
// its registered short or full one, never typed text; the reply address is only ever a confirmed one.
import type { PlatformClient, TenantTx } from '@univarse/db';
import { hasControlCharacter } from '@univarse/contracts';

export interface EmailIdentity {
  readonly fromName?: string;
  readonly replyTo?: string;
}

export async function emailIdentity(tx: TenantTx, platform: PlatformClient, tenantId: string): Promise<EmailIdentity> {
  const row = await tx.messagingIdentity.findFirst({ where: { tenantId }, select: { emailName: true, replyTo: true, replyToConfirmedAt: true } });
  if (!row) return {};
  const names = row.emailName ? await platform.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { shortName: true, legalName: true } }) : null;
  const fromName = names && (row.emailName === 'LEGAL' ? names.legalName : names.shortName).trim();
  // Registered names have no line breaks; if one ever did, the email goes out as UniVarse, not with a broken header.
  return {
    ...(fromName && !hasControlCharacter(fromName) ? { fromName } : {}),
    ...(row.replyTo && row.replyToConfirmedAt && !hasControlCharacter(row.replyTo) ? { replyTo: row.replyTo } : {}),
  };
}
