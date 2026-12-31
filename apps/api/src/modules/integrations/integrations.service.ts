// Spec 0050 Q8 to Q14, ADR-043: an institution's payment connections. Secrets come in, are encrypted, and are never read
// back: nothing here decrypts one (decrypt-sites.spec.ts holds that for the whole API), and no answer, audit entry, email or log line of its own holds a value (B6).
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { checkConnection, isPaymentProvider, PAYMENT_PROVIDERS, PROVIDERS, type ConnectionInput, type ConnectionProblem, type ConnectionView, type PaymentProvider } from '@univarse/contracts';
import { FieldCrypto } from '@univarse/crypto';
import type { TenantTx } from '@univarse/db';
import type { z } from 'zod';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { ProblemError } from '../../shared/errors/problem.js';
import { requireIfMatch, stale } from '../../shared/http/etag.js';
import { Outbox } from '../../shared/outbox/outbox.js';
import type { TenantContext } from '../../shared/tenancy/tenant-resolver.service.js';
import type { Actor } from '../identity/actor.js';
import { INSTITUTION, PolicyService } from '../identity/policy.js';
import { SessionService, type SessionMeta } from '../identity/session.service.js';
import { itAdminAddresses } from '../notices/it-admins.js';
import { integrationSecretAad } from './secret-aad.js';

type View = z.infer<typeof ConnectionView>;
type Change = 'connected' | 'changed' | 'removed';
/** Q10: the only mode there is until a provider's adapter ships. */
const MODE = 'TEST' as const;

class InvalidConnection extends ProblemError {
  constructor(readonly errors: ConnectionProblem[]) {
    super(422, 'integration.invalid_value', 'Some of those details aren’t right');
  }
}
const unknownProvider = () => new ProblemError(404, 'resource.not_found', 'Not found');

const lagos = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });

@Injectable()
export class IntegrationsService {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly fieldCrypto: FieldCrypto,
    private readonly audit: AuditWriter,
    private readonly outbox: Outbox,
    private readonly policy: PolicyService,
  ) {}

  async list(tenant: TenantContext, actor: Actor): Promise<{ data: View[]; canManage: boolean }> {
    const data = await this.shards.tx(tenant.shardId, tenant.tenantId, (tx) => this.views(tx, PAYMENT_PROVIDERS));
    return { data, canManage: this.policy.holds(actor, 'settings.integration.manage', INSTITUTION) };
  }

  /** Q10, Q11, Q14: checked, encrypted, audited and announced in one transaction. A secret left out keeps its value. */
  async put(tenant: TenantContext, actor: Actor, provider: string, input: ConnectionInput, ifMatch: string | undefined, meta: SessionMeta): Promise<View> {
    if (!isPaymentProvider(provider)) throw unknownProvider();
    const expected = requireIfMatch(ifMatch);
    return this.once(() =>
      this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
        const row = await this.lock(tx, tenant.tenantId, provider, expected);
        const kept = row ? await tx.integrationSecret.findMany({ where: { connectionId: row.id }, select: { field: true } }) : [];
        const r = checkConnection(provider, input, kept.map((s) => s.field));
        if ('problems' in r) throw new InvalidConnection(r.problems);
        const { publicValues, secrets } = r.value;

        const before = row?.publicValues ?? {};
        // Names only (B6). A secret typed again counts as changed: nothing here can tell whether it's the same.
        const fields = PROVIDERS[provider].fields.filter((f) => (f.secret ? Object.hasOwn(secrets, f.key) : publicValues[f.key] !== before[f.key])).map((f) => f.key);
        const connecting = !row || row.removedAt !== null;
        if (fields.length === 0 && !connecting) return this.view(tx, provider);

        const now = new Date();
        const id = row?.id ?? randomUUID();
        const data = { publicValues, removedAt: null, updatedById: actor.userId, version: expected + 1 };
        if (row) await tx.integrationConnection.update({ where: { id }, data, select: { id: true } });
        else await tx.integrationConnection.create({ data: { id, tenantId: tenant.tenantId, provider, mode: MODE, ...data }, select: { id: true } });
        for (const [field, value] of Object.entries(secrets)) {
          const set = { valueEnc: await this.fieldCrypto.encrypt(tenant.tenantId, Buffer.from(value, 'utf8'), integrationSecretAad(tenant.tenantId, id, field)), setById: actor.userId, setAt: now };
          if (kept.some((s) => s.field === field)) await tx.integrationSecret.updateMany({ where: { connectionId: id, field }, data: set });
          else await tx.integrationSecret.create({ data: { tenantId: tenant.tenantId, connectionId: id, field, ...set }, select: { id: true } });
        }
        await this.record(tx, tenant, actor, { id, provider, change: connecting ? 'connected' : 'changed', fields, version: expected + 1, now }, meta);
        return this.view(tx, provider);
      }),
    );
  }

  /** Q11, B1: its secrets are deleted and its public values cleared; the row stays, so its version never repeats. */
  async remove(tenant: TenantContext, actor: Actor, provider: string, ifMatch: string | undefined, meta: SessionMeta): Promise<View> {
    if (!isPaymentProvider(provider)) throw unknownProvider();
    const expected = requireIfMatch(ifMatch);
    return this.shards.tx(tenant.shardId, tenant.tenantId, async (tx) => {
      const row = await this.lock(tx, tenant.tenantId, provider, expected);
      if (!row || row.removedAt !== null) throw unknownProvider();
      const now = new Date();
      await tx.integrationSecret.deleteMany({ where: { connectionId: row.id } });
      await tx.integrationConnection.update({ where: { id: row.id }, data: { publicValues: {}, removedAt: now, updatedById: actor.userId, version: expected + 1 }, select: { id: true } });
      await this.record(tx, tenant, actor, { id: row.id, provider, change: 'removed', fields: [], version: expected + 1, now }, meta);
      return this.view(tx, provider);
    });
  }

  private async lock(tx: TenantTx, tenantId: string, provider: PaymentProvider, expected: number): Promise<{ id: string; removedAt: Date | null; publicValues: Record<string, string> } | null> {
    const [row] = await tx.$queryRaw<{ id: string; version: number; removedAt: Date | null; publicValues: Record<string, string> }[]>`
      SELECT id::text, version, removed_at AS "removedAt", public_values AS "publicValues" FROM integration_connection
      WHERE tenant_id = ${tenantId}::uuid AND provider = ${provider} AND mode = ${MODE}::"IntegrationMode" FOR UPDATE`;
    if ((row?.version ?? 0) !== expected) throw stale();
    return row ?? null;
  }

  /** Two first writes racing: the loser meets the unique (tenant, provider, mode), and is simply stale. */
  private async once<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') throw stale();
      throw err;
    }
  }

  private async record(tx: TenantTx, tenant: TenantContext, actor: Actor, c: { id: string; provider: PaymentProvider; change: Change; fields: string[]; version: number; now: Date }, meta: SessionMeta): Promise<void> {
    await this.audit.write(tx, tenant.tenantId, {
      actorType: 'USER',
      actorId: actor.userId,
      action: `integrations.${c.change}`,
      entityType: 'integration_connection',
      entityId: c.id,
      after: { provider: c.provider, mode: MODE, fields: c.fields, version: c.version },
      ...SessionService.auditMeta(meta),
    });
    // Q14: everyone who could undo it hears of it, the person who did it too (B8).
    const { name, fields } = PROVIDERS[c.provider];
    const what = {
      connected: `connected ${name} to ${tenant.legalName} on UniVarse, with test keys`,
      changed: `changed ${name}’s details for ${tenant.legalName} on UniVarse`,
      removed: `removed ${name} from ${tenant.legalName} on UniVarse, and its keys were erased`,
    }[c.change];
    const labels = fields.filter((f) => c.fields.includes(f.key)).map((f) => f.label.toLowerCase());
    const text = [
      `${actor.displayName} ${what}, on ${lagos.format(c.now)}.`,
      ...(c.change === 'changed' ? ['', `What changed: ${labels.join(', ')}.`] : []),
      '',
      'If you didn’t expect this, open Settings, Payment connections in UniVarse and check with them. If you think someone else used their account, end their access under Users.',
    ].join('\n');
    const subject = `${tenant.shortName}: ${name} was ${c.change}`;
    for (const to of await itAdminAddresses(tx, c.now)) await this.outbox.enqueueEmail(tx, tenant.tenantId, { to, subject, text }, 'core', { alert: true });
  }

  private async view(tx: TenantTx, provider: PaymentProvider): Promise<View> {
    const [view] = await this.views(tx, [provider]);
    if (!view) throw new Error('views() answers for every provider it is asked for');
    return view;
  }

  /** The secrets' values aren't selected at all: only which there are, when and by whom. */
  private async views(tx: TenantTx, providers: readonly PaymentProvider[]): Promise<View[]> {
    const rows = await tx.integrationConnection.findMany({
      where: { provider: { in: [...providers] }, mode: MODE },
      select: { provider: true, publicValues: true, removedAt: true, version: true, updatedAt: true, updatedById: true, secrets: { select: { field: true, setAt: true, setById: true } } },
    });
    const ids = [...new Set(rows.flatMap((r) => [r.updatedById, ...r.secrets.map((s) => s.setById)]))];
    const people = new Map((ids.length === 0 ? [] : await tx.userAccount.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true } })).map((u) => [u.id, u]));
    return providers.map((provider) => {
      const row = rows.find((r) => r.provider === provider);
      const order = PROVIDERS[provider].fields.map((f) => f.key);
      return {
        provider,
        connected: row !== undefined && row.removedAt === null,
        mode: MODE,
        publicValues: (row?.publicValues ?? {}) as Record<string, string>,
        secrets: (row?.secrets ?? [])
          .sort((a, b) => order.indexOf(a.field) - order.indexOf(b.field))
          .map((s) => ({ field: s.field, setAt: s.setAt.toISOString(), setBy: people.get(s.setById) ?? null })),
        version: row?.version ?? 0,
        updatedAt: row?.updatedAt.toISOString() ?? null,
        updatedBy: row ? (people.get(row.updatedById) ?? null) : null,
      };
    });
  }
}
