// Spec 0050 Q18: the letterhead. One draft; publishing copies in the registered name, colour, logo and template (C5) and
// gives it the next number. A published version never changes: the database refuses, whoever asks (C7).
import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { LETTERHEAD_PARTS, LETTERHEAD_TEMPLATE, type LetterheadContents, type LetterheadPart, type LetterheadSheetView, type LetterheadView } from '@univarse/contracts';
import type { TenantTx } from '@univarse/db';
import type { z } from 'zod';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { requireIfMatch, stale } from '../../shared/http/etag.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import type { Actor } from '../identity/actor.js';
import { INSTITUTION, PolicyService } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { BrandingService, type Identity } from './branding.service.js';

type View = z.infer<typeof LetterheadView>;
type Sheet = z.infer<typeof LetterheadSheetView>;
const SHOWN = 20;
/** Everything but the logo's bytes: they're served on their own route. */
const FIELDS = {
  id: true, number: true, motto: true, address: true, phones: true, email: true, website: true, registeredName: true, colour: true, logoSha256: true, template: true,
  updatedById: true, publishedById: true, publishedAt: true, updatedAt: true, version: true,
} as const;
const EMPTY: LetterheadContents = { motto: null, address: [], phones: [], email: null, website: null };
const contentsOf = (r: LetterheadContents): LetterheadContents => ({ motto: r.motto, address: r.address, phones: r.phones, email: r.email, website: r.website });

const PART: Readonly<Record<LetterheadPart, (s: Sheet) => unknown>> = {
  wording: contentsOf,
  name: (s) => s.name,
  colour: (s) => s.colour,
  logo: (s) => s.logoSha256,
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const differences = (a: Sheet, b: Sheet): LetterheadPart[] => LETTERHEAD_PARTS.filter((p) => !same(PART[p](a), PART[p](b)));

/** C6: of everything the page draws, in a fixed order. */
const fingerprintOf = (s: Sheet): string =>
  createHash('sha256')
    .update(JSON.stringify([s.name, s.motto, s.address, s.phones, s.email, s.website, s.colour, s.logoSha256, s.template]))
    .digest('hex');

@Injectable()
export class LetterheadService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly policy: PolicyService,
    private readonly branding: BrandingService,
  ) {}

  async view(tenant: TenantContext, actor: Actor): Promise<View> {
    const identity = await this.branding.identity(tenant.tenantId);
    return this.shards.tx(tenant.shardId, tenant.tenantId, (tx) => this.read(tx, actor, identity));
  }

  async saveDraft(tenant: TenantContext, actor: Actor, contents: LetterheadContents, ifMatch: string | undefined, meta: SessionMeta): Promise<View> {
    const expected = requireIfMatch(ifMatch);
    const identity = await this.branding.identity(tenant.tenantId);
    return this.writing(tenant, async (tx) => {
      const { draft, latest, version } = await this.hold(tx, tenant.tenantId);
      if (version !== expected) throw stale();
      const now = contentsOf(draft ?? latest ?? EMPTY);
      if (same(now, contents)) return this.read(tx, actor, identity);
      const data = { ...contents, updatedById: actor.userId, version: version + 1 };
      const saved = draft
        ? await tx.letterheadVersion.update({ where: { id: draft.id }, data, select: { id: true } })
        : await tx.letterheadVersion.create({ data: { ...data, tenantId: tenant.tenantId }, select: { id: true } });
      const changed = (Object.keys(contents) as (keyof LetterheadContents)[]).filter((k) => !same(now[k], contents[k]));
      await this.record(tx, tenant, actor, saved.id, 'draft_saved', { changed, version: version + 1 }, meta);
      return this.read(tx, actor, identity);
    });
  }

  async publish(tenant: TenantContext, actor: Actor, fingerprint: string, ifMatch: string | undefined, meta: SessionMeta): Promise<View> {
    const expected = requireIfMatch(ifMatch);
    const identity = await this.branding.identity(tenant.tenantId);
    return this.writing(tenant, async (tx) => {
      const { draft, latest, version } = await this.hold(tx, tenant.tenantId);
      if (version !== expected) throw stale();
      const contents = contentsOf(draft ?? latest ?? EMPTY);
      const sheet = sheetOf(contents, identity);
      if (fingerprintOf(sheet) !== fingerprint) throw stale(); // C6: not what they were looking at
      if (contents.address.length === 0) throw new ProblemError(422, 'letterhead.incomplete', 'A letterhead needs an address');
      if (latest && differences(sheet, latest.sheet).length === 0 && sheet.template === latest.sheet.template) throw new ProblemError(409, 'letterhead.unchanged', 'This is the same as the latest version');
      const now = new Date();
      const number = (latest?.number ?? 0) + 1;
      const data = {
        ...contents,
        status: 'PUBLISHED' as const,
        number,
        registeredName: identity.name,
        colour: identity.colour,
        logo: identity.logo?.bytes ?? null,
        logoMime: identity.logo?.mime ?? null,
        logoSha256: identity.logo?.sha256 ?? null,
        template: LETTERHEAD_TEMPLATE,
        updatedById: actor.userId,
        publishedById: actor.userId,
        publishedAt: now,
        version: version + 1,
      };
      const saved = draft
        ? await tx.letterheadVersion.update({ where: { id: draft.id }, data, select: { id: true } })
        : await tx.letterheadVersion.create({ data: { ...data, tenantId: tenant.tenantId }, select: { id: true } });
      await this.record(tx, tenant, actor, saved.id, 'published', { number, fingerprint, logoSha256: data.logoSha256 }, meta);
      return this.read(tx, actor, identity);
    });
  }

  /** A published version's own logo, or null: no such version, or it has none. */
  async logo(tenant: TenantContext, number: string): Promise<{ bytes: Uint8Array; mime: string; sha256: string } | null> {
    if (!/^[1-9]\d{0,8}$/.test(number)) return null;
    const db = await this.shards.forTenant(tenant.shardId, tenant.tenantId);
    const row = await db.letterheadVersion.findFirst({ where: { number: Number(number) }, select: { logo: true, logoMime: true, logoSha256: true } });
    return row?.logo && row.logoMime && row.logoSha256 ? { bytes: row.logo, mime: row.logoMime, sha256: row.logoSha256 } : null;
  }

  /** Two first writes at once meet the one draft, or the same number: the loser looks again. */
  private async writing(tenant: TenantContext, use: (tx: TenantTx) => Promise<View>): Promise<View> {
    try {
      return await this.shards.tx(tenant.shardId, tenant.tenantId, use);
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw stale();
      throw err;
    }
  }

  /** The rows held for this transaction, so another save or publish waits, then finds the version moved on. */
  private async hold(tx: TenantTx, tenantId: string) {
    await tx.$queryRaw`SELECT id::text FROM letterhead_version WHERE tenant_id = ${tenantId}::uuid ORDER BY id FOR UPDATE`;
    return this.current(tx);
  }

  private async current(tx: TenantTx) {
    const draft = await tx.letterheadVersion.findFirst({ where: { status: 'DRAFT' }, select: FIELDS });
    const last = await tx.letterheadVersion.findFirst({ where: { status: 'PUBLISHED' }, orderBy: { number: 'desc' }, select: FIELDS });
    const latest = last ? { ...last, sheet: published(last) } : null;
    // The draft's count goes on from the version it follows, so a page left open never matches by accident.
    return { draft, latest, version: draft?.version ?? latest?.version ?? 0 };
  }

  private record(tx: TenantTx, tenant: TenantContext, actor: Actor, id: string, what: string, after: Record<string, unknown>, meta: SessionMeta) {
    return this.audit.write(tx, tenant.tenantId, { actorType: 'USER', actorId: actor.userId, action: `letterhead.${what}`, entityType: 'letterhead_version', entityId: id, after, ...SessionService.auditMeta(meta) });
  }

  private async read(tx: TenantTx, actor: Actor, identity: Identity): Promise<View> {
    const { draft, latest, version } = await this.current(tx);
    const rows = await tx.letterheadVersion.findMany({ where: { status: 'PUBLISHED' }, orderBy: { number: 'desc' }, take: SHOWN, select: FIELDS });
    const ids = [...new Set([draft?.updatedById, ...rows.map((r) => r.publishedById)].filter((i): i is string => typeof i === 'string'))];
    const people = new Map((ids.length === 0 ? [] : await tx.userAccount.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } })).map((u) => [u.id, u]));
    const preview = sheetOf(contentsOf(draft ?? latest ?? EMPTY), identity);
    return {
      preview,
      fingerprint: fingerprintOf(preview),
      draft: draft ? { savedAt: draft.updatedAt.toISOString(), savedBy: people.get(draft.updatedById) ?? null } : null,
      changed: latest ? differences(preview, latest.sheet) : [],
      versions: rows.map((r) => ({ number: r.number ?? 0, publishedAt: (r.publishedAt ?? r.updatedAt).toISOString(), publishedBy: people.get(r.publishedById ?? '') ?? null, sheet: published(r) })),
      version,
      canManage: this.policy.holds(actor, 'settings.branding.manage', INSTITUTION),
    };
  }
}

const sheetOf = (c: LetterheadContents, i: Identity): Sheet => ({ name: i.name, ...c, colour: i.colour, logoSha256: i.logo?.sha256 ?? null, template: LETTERHEAD_TEMPLATE });
const published = (r: LetterheadContents & { registeredName: string | null; colour: string | null; logoSha256: string | null; template: number | null }): Sheet => ({
  name: r.registeredName ?? '',
  ...contentsOf(r),
  colour: r.colour,
  logoSha256: r.logoSha256,
  template: r.template ?? LETTERHEAD_TEMPLATE,
});
