// Spec 0047: what the catalogue offers the modules that depend on it. `ProgrammeDirectory` loads a programme with its
// policy context (Q22); `ProgrammeClosing` is the registry they join to act when one closes, in the same transaction
// (Q26: the staff module ends its appointments). The catalogue depends on neither of them.
import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@univarse/db';
import { programme, type ResourceContext } from '../identity/policy.js';
import type { SessionMeta } from '../identity/session.service.js';
import { notFound, UUID } from './catalogue-support.js';

export interface ProgrammeBrief {
  readonly id: string;
  readonly name: string;
  readonly code: string | null;
  readonly status: 'PLANNED' | 'ACTIVE' | 'PHASING_OUT' | 'CLOSED';
  readonly context: ResourceContext;
}

export const PROGRAMME_BRIEF = { id: true, name: true, code: true, status: true, owner: { select: { path: true } } } as const;

@Injectable()
export class ProgrammeDirectory {
  /**
   * The programme, its row held for this transaction against being closed meanwhile, and against another appointment to it
   * (so a single-holder office gets one holder), or 404 with `missing`. The caller decides with its `context`.
   */
  async hold(tx: TenantTx, id: string, missing: string): Promise<ProgrammeBrief> {
    if (!UUID.test(id)) throw notFound(missing);
    const held = await tx.$queryRaw<{ id: string }[]>`SELECT id::text FROM programme WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    if (held.length === 0) throw notFound(missing);
    const p = await tx.programme.findUniqueOrThrow({ where: { id }, select: PROGRAMME_BRIEF });
    return { id: p.id, name: p.name, code: p.code, status: p.status, context: programme(p) };
  }
}

export interface ClosingProgramme {
  readonly tenant: { readonly tenantId: string; readonly shortName: string };
  readonly programmeId: string;
  readonly programmeName: string;
  /** The day it's closed from. */
  readonly effectiveOn: string;
  readonly actorId: string;
  readonly meta: SessionMeta;
  readonly now: Date;
}

@Injectable()
export class ProgrammeClosing {
  private readonly steps = new Map<string, (tx: TenantTx, c: ClosingProgramme) => Promise<void>>();

  register(module: string, step: (tx: TenantTx, c: ClosingProgramme) => Promise<void>): void {
    if (this.steps.has(module)) throw new Error(`closing a programme is registered twice by ${module}`);
    this.steps.set(module, step);
  }

  async run(tx: TenantTx, c: ClosingProgramme): Promise<void> {
    for (const step of this.steps.values()) await step(tx, c);
  }
}
