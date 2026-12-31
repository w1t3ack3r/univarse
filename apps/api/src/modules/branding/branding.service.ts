// Spec 0050 Q17: the institution changes its own colour and logo, with the console's checks. They live on the platform
// database, which can't share a transaction with the audit log: the row is written first, then the audit event, and the
// row is put back if the event can't be written, as the product switches do (spec 0003). The guard has required a step-up.
import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { BrandingView } from '@univarse/contracts';
import type { PlatformClient } from '@univarse/db';
import { checkLogo, textColorOn } from '@univarse/domain';
import type { z } from 'zod';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { colourRefused, logoRefused } from '../../shared/branding/refusals.js';
import { PLATFORM_DB, ShardRegistry } from '../../shared/db/db.module.js';
import { TenantResolver, type TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import type { Actor } from '../identity/actor.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';

type View = z.infer<typeof BrandingView>;
const EVERYTHING = { primaryColor: true, logo: true, logoMime: true, logoSha256: true, updatedBy: true } as const;
type Row = { primaryColor: string | null; logo: Uint8Array<ArrayBuffer> | null; logoMime: string | null; logoSha256: string | null; updatedBy: string | null };
const NOTHING: Row = { primaryColor: null, logo: null, logoMime: null, logoSha256: null, updatedBy: null };
type Colour = Pick<Row, 'primaryColor'>;
type Logo = Pick<Row, 'logo' | 'logoMime' | 'logoSha256'>;

/** What a letterhead takes from the institution's record, read as it is now, never from a cache. */
export interface Identity {
  readonly name: string;
  readonly colour: string | null;
  readonly logo: { readonly bytes: Uint8Array<ArrayBuffer>; readonly mime: string; readonly sha256: string } | null;
}

@Injectable()
export class BrandingService {
  private readonly logger = new Logger('Branding');

  constructor(
    @Inject(PLATFORM_DB) private readonly platform: PlatformClient,
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly tenants: TenantResolver,
  ) {}

  async setColour(tenant: TenantContext, actor: Actor, primaryColor: string | null, meta: SessionMeta): Promise<View> {
    if (primaryColor !== null && textColorOn(primaryColor) === null) throw colourRefused();
    const old = await this.row(tenant);
    if (old.primaryColor === primaryColor) return view(old);
    return this.change(tenant, actor, old, { primaryColor }, { primaryColor }, 'colour_changed', { before: { primaryColor: old.primaryColor }, after: { primaryColor } }, meta);
  }

  /** Judged from the bytes. The audit entry holds the hash, never the bytes. */
  async setLogo(tenant: TenantContext, actor: Actor, base64: string, meta: SessionMeta): Promise<View> {
    const logo = new Uint8Array(Buffer.from(base64, 'base64'));
    const check = checkLogo(logo);
    if (!check.ok) throw logoRefused(check.problem);
    const logoSha256 = createHash('sha256').update(logo).digest('hex');
    return this.replaceLogo(tenant, actor, { logo, logoMime: check.mime, logoSha256 }, meta);
  }

  removeLogo(tenant: TenantContext, actor: Actor, meta: SessionMeta): Promise<View> {
    return this.replaceLogo(tenant, actor, { logo: null, logoMime: null, logoSha256: null }, meta);
  }

  /** The colour and logo as they are now, without the logo's bytes. */
  async current(tenantId: string): Promise<Pick<Row, 'primaryColor' | 'logoSha256'>> {
    return (await this.platform.tenantBranding.findUnique({ where: { tenantId }, select: { primaryColor: true, logoSha256: true } })) ?? NOTHING;
  }

  /** For the letterhead, which copies them in when it's published (C5). */
  async identity(tenantId: string): Promise<Identity> {
    const t = await this.platform.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { legalName: true, branding: { select: { primaryColor: true, logo: true, logoMime: true, logoSha256: true } } } });
    const b = t.branding;
    return { name: t.legalName, colour: b?.primaryColor ?? null, logo: b?.logo && b.logoMime && b.logoSha256 ? { bytes: b.logo, mime: b.logoMime, sha256: b.logoSha256 } : null };
  }

  private async replaceLogo(tenant: TenantContext, actor: Actor, to: Logo, meta: SessionMeta): Promise<View> {
    const old = await this.row(tenant);
    if (old.logoSha256 === to.logoSha256) return view(old);
    return this.change(tenant, actor, old, to, { logoSha256: to.logoSha256 }, 'logo_changed', { before: { logoSha256: old.logoSha256 }, after: { logoSha256: to.logoSha256 } }, meta);
  }

  private async row(tenant: TenantContext): Promise<Row> {
    return (await this.platform.tenantBranding.findUnique({ where: { tenantId: tenant.tenantId }, select: EVERYTHING })) ?? NOTHING;
  }

  /** `mine` finds the row only while it still holds this change (C2): a newer colour or logo is never undone. */
  private async change(tenant: TenantContext, actor: Actor, old: Row, to: Colour | Logo, mine: Partial<Pick<Row, 'primaryColor' | 'logoSha256'>>, what: string, values: { before: object; after: object }, meta: SessionMeta): Promise<View> {
    const { tenantId } = tenant;
    const data = { ...to, updatedBy: actor.userId };
    await this.platform.tenantBranding.upsert({ where: { tenantId }, create: { tenantId, ...data }, update: data, select: { tenantId: true } });
    try {
      await this.shards.tx(tenant.shardId, tenantId, (tx) =>
        this.audit.write(tx, tenantId, { actorType: 'USER', actorId: actor.userId, action: `branding.${what}`, entityType: 'tenant_branding', entityId: tenantId, ...values, ...SessionService.auditMeta(meta) }),
      );
    } catch (err) {
      const back = 'primaryColor' in to ? { primaryColor: old.primaryColor } : { logo: old.logo, logoMime: old.logoMime, logoSha256: old.logoSha256 };
      try {
        const { count } = await this.platform.tenantBranding.updateMany({ where: { tenantId, updatedBy: actor.userId, ...mine }, data: { ...back, updatedBy: old.updatedBy } });
        // Someone changed the row's other half meanwhile: this half is still put back, and the row keeps their name.
        if (count === 0) await this.platform.tenantBranding.updateMany({ where: { tenantId, ...mine }, data: back });
      } catch (undo) {
        // Both databases failing one after the other. Loud, so operations can reconcile.
        this.logger.error({ event: 'branding.compensation_failed', tenantId, err: undo }, 'Compensation failed: a branding change is unaudited');
      }
      throw err;
    } finally {
      // Kept or put back, what's cached may be wrong, here and on every other instance.
      await this.tenants.changed(tenantId);
    }
    return view({ ...old, ...to });
  }
}

const view = (r: Row): View => ({ primaryColor: r.primaryColor, textColor: r.primaryColor === null ? null : textColorOn(r.primaryColor), logoSha256: r.logoSha256 });
