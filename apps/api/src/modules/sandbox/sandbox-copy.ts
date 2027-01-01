// Spec 0051 Q6 to Q10: copying an institution's configuration into its training sandbox. This is the only file that reads
// one institution to write another (`sandbox-copy.spec.ts` holds that), and it never does both in one transaction: the
// institution is read under its own context, at one moment, then the sandbox is written under the sandbox's. So row-level
// security holds throughout, and a failure leaves the institution exactly as it was: nothing here writes to it.
//
// What's taken is the catalogue's (`sandbox-catalogue.ts`), column by column. Every row gets a new id worked out from the
// sandbox and the row it came from, so a step run again finds its own work. No rule of the database is relaxed (Q10):
// curricula, sessions and equivalences go through the steps it insists on.
import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { SETTINGS, type SettingDef } from '@univarse/contracts';
import { calendarDay, lagosDay, TenantModels, type TenantTx } from '@univarse/db';
import { lagosToday, stagesForSubmission } from '@univarse/domain';
import { AuditWriter } from '../../shared/audit/audit-writer.js';
import { ShardRegistry } from '../../shared/db/db.module.js';
import { COURSE_SELECT, courseChangeData, stateOfCourse } from '../catalogue/course-state.js';
import { CatalogueDirectory } from '../catalogue/programme-directory.js';
import { changeData, PROGRAMME_SELECT, stateOf } from '../catalogue/programme-state.js';
import { StageHolderDirectory } from '../curriculum/stage-holders.js';
import { COPIED_TABLES, RECORD_TABLES, type CopiedTable } from './sandbox-catalogue.js';

const { Prisma } = TenantModels;
type Sql = TenantModels.Prisma.Sql;

/** One side of the copy: which institution, and where it lives. */
export interface Place {
  readonly id: string;
  readonly shardId: string;
}
type Row = Record<string, unknown>;
export type Counts = Record<string, number>;

/** The audit entry each step leaves in the sandbox, in the step's own transaction: how a step run again knows it's done. */
export const COPIED = 'sandbox.copied';
export const PEOPLE_MADE = 'sandbox.people_made';
export const RECORDS_MADE = 'sandbox.records_made';

const LONG = { timeoutMs: 120_000 } as const;
const READ = { timeoutMs: 120_000, isolationLevel: 'RepeatableRead' } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MADE_UP = 'Made up for training.';

/** The id a copied row has in this sandbox: the same every time, and nothing that can be read back (a UUID of version 8). */
export function copyId(sandboxId: string, sourceId: string): string {
  const b = createHash('sha256').update(`${sandboxId}:${sourceId.toLowerCase()}`).digest().subarray(0, 16);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x80;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The ids in a value, each replaced: an id, an array of them, or a JSON value holding some (a curriculum rule's condition). */
export function repoint(value: unknown, to: (id: string) => string): unknown {
  if (typeof value === 'string') return UUID.test(value) ? to(value) : value;
  if (Array.isArray(value)) return value.map((v) => repoint(v, to));
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, repoint(v, to)]));
  return value;
}

/** Every id in a value. */
export function idsIn(value: unknown): string[] {
  const found: string[] = [];
  repoint(value, (id) => (found.push(id), id));
  return found;
}

const name = (identifier: string): Sql => Prisma.raw(`"${identifier}"`);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A table's rows, with only the columns the catalogue takes. Numbers, days and times come as text, so nothing is rounded. */
async function read(tx: TenantTx, t: CopiedTable, tenantId: string, where: Sql = Prisma.empty): Promise<Row[]> {
  const fields: Sql[] = [];
  for (const [column, rule] of Object.entries(t.columns)) {
    if (rule === 'same') fields.push(Prisma.sql`${column}::text, ${name(column)}::text`);
    else if (rule === 'same-json' || rule === 'new-id' || (typeof rule === 'object' && 'points' in rule)) fields.push(Prisma.sql`${column}::text, to_jsonb(${name(column)})`);
  }
  for (const column of t.reads ?? []) fields.push(Prisma.sql`${column}::text, ${name(column)}::text`);
  const only = t.only ? Prisma.raw(`AND (${t.only})`) : Prisma.empty;
  const rows = await tx.$queryRaw<{ row: Row }[]>`
    SELECT jsonb_build_object(${Prisma.join(fields)}) AS row FROM ${name(t.table)} WHERE tenant_id = ${tenantId}::uuid ${only} ${where} ORDER BY id`;
  return rows.map((r) => r.row);
}

const BATCH = 1_000;
/** Writes rows in as few statements as their links allow; `together` for a table whose rows point at each other. */
async function insert(tx: TenantTx, table: string, rows: readonly Row[], together = false): Promise<number> {
  const size = together ? Math.max(1, rows.length) : BATCH;
  for (let i = 0; i < rows.length; i += size) {
    const batch = rows.slice(i, i + size);
    const columns = Prisma.join(Object.keys(batch[0] ?? {}).map(name));
    await tx.$executeRaw`INSERT INTO ${name(table)} (${columns}) SELECT ${columns} FROM jsonb_populate_recordset(NULL::${name(table)}, ${JSON.stringify(batch)}::jsonb)`;
  }
  return rows.length;
}

const tableOf = (list: readonly CopiedTable[], table: string): CopiedTable => {
  const t = list.find((x) => x.table === table);
  if (!t) throw new Error(`the copy's catalogue has no ${table}`);
  return t;
};

/** A source row as the sandbox's: its new id, its links pointed at the sandbox's rows, and nothing the catalogue leaves out. */
function asCopy(t: CopiedTable, row: Row, sandboxId: string, to: (table: string, id: string) => string, now: Date, made: Row = {}): Row {
  const out: Row = {};
  for (const [column, rule] of Object.entries(t.columns)) {
    if (rule === 'sandbox') out[column] = sandboxId;
    else if (rule === 'new-id') out[column] = copyId(sandboxId, str(row[column]));
    else if (rule === 'same' || rule === 'same-json') out[column] = row[column] ?? null;
    else if ('points' in rule) out[column] = repoint(row[column] ?? null, (id) => to(rule.points, id));
    else if (Object.hasOwn(made, column)) out[column] = made[column];
    else if ('made' in rule && column === 'updated_at') out[column] = now.toISOString();
  }
  return out;
}

interface Configuration {
  readonly rows: ReadonlyMap<string, Row[]>;
  readonly rootId: string;
  /** The system's roles, by id: each institution has its own row of each. */
  readonly systemRoles: ReadonlyMap<string, string>;
}

interface Records {
  readonly equivalences: readonly { readonly row: Row; readonly courses: Row[]; readonly programmes: Row[] }[];
  readonly curricula: readonly { readonly row: Row; readonly groups: Row[]; readonly entries: Row[]; readonly rules: Row[]; readonly requirements: Row[] }[];
  readonly sessions: readonly { readonly row: Row; readonly periods: Row[]; readonly windows: Row[] }[];
}

/** The two made-up people of the Registry who prepare and record (spec 0051 Q11): neither holds an office. */
export interface Registry {
  readonly prepares: string;
  readonly records: string;
}

@Injectable()
export class SandboxCopy {
  constructor(
    private readonly shards: ShardRegistry,
    private readonly audit: AuditWriter,
    private readonly stageHolders: StageHolderDirectory,
    private readonly catalogue: CatalogueDirectory,
  ) {}

  // ─── The configuration (the `copy` step)

  /** Reads the institution, then writes its sandbox, `also` in the same transaction. Done before: answers with its counts. */
  async configuration(institution: Place, sandbox: Place, jobId: string, also: (tx: TenantTx) => Promise<void>, now = new Date()): Promise<Counts> {
    const before = await this.shards.tx(sandbox.shardId, sandbox.id, (tx) => this.done(tx, COPIED));
    if (before) return before;
    const source = await this.shards.tx(institution.shardId, institution.id, (tx) => readConfiguration(tx, institution.id), READ);
    return this.shards.tx(
      sandbox.shardId,
      sandbox.id,
      async (tx) => {
        const counts = await writeConfiguration(tx, sandbox.id, source, now);
        await also(tx);
        await this.mark(tx, sandbox.id, COPIED, jobId, counts);
        return counts;
      },
      LONG,
    );
  }

  // ─── The records (the `records` step)

  /**
   * Each in a transaction of its own, through the database's own steps. One whose programme or courses aren't in the
   * sandbox (added to the institution since the `copy` step) is left out and counted.
   */
  async records(institution: Place, sandbox: Place, jobId: string, registry: Registry, now = new Date()): Promise<Counts> {
    const before = await this.shards.tx(sandbox.shardId, sandbox.id, (tx) => this.done(tx, RECORDS_MADE));
    if (before) return before;
    const source = await this.shards.tx(institution.shardId, institution.id, (tx) => readRecords(tx, institution.id, lagosToday(now)), READ);
    const has = await this.shards.tx(sandbox.shardId, sandbox.id, async (tx) => ({
      courses: new Set((await tx.course.findMany({ select: { id: true } })).map((x) => x.id)),
      programmes: new Set((await tx.programme.findMany({ select: { id: true } })).map((x) => x.id)),
      options: new Set((await tx.programmeOption.findMany({ select: { id: true } })).map((x) => x.id)),
      periodTypes: new Set((await tx.calendarPeriodType.findMany({ select: { key: true } })).map((x) => x.key)),
      windowTypes: new Set((await tx.calendarWindowType.findMany({ select: { key: true } })).map((x) => x.key)),
      decidedBy: (await tx.governanceBody.findFirst({ where: { function: 'academic_governing_body' }, orderBy: { sortOrder: 'asc' }, select: { name: true } }))?.name ?? 'Academic Board',
    }));
    const inSandbox = (ids: readonly string[], set: ReadonlySet<string>) => ids.every((id) => set.has(copyId(sandbox.id, id)));
    let leftOut = 0;

    for (const e of source.equivalences) {
      if (!inSandbox(e.courses.map((c) => str(c.course_id)), has.courses) || !inSandbox(e.programmes.map((p) => str(p.programme_id)), has.programmes)) {
        leftOut += 1;
        continue;
      }
      await this.shards.tx(sandbox.shardId, sandbox.id, (tx) => this.equivalence(tx, sandbox.id, e, registry, has.decidedBy, now), LONG);
    }
    for (const c of source.curricula) {
      const courses = [...c.entries, ...c.requirements].flatMap((r) => idsIn(r.course_id)).concat(c.rules.flatMap((r) => [...idsIn(r.course_id), ...idsIn(r.condition)]));
      const options = [...c.entries, ...c.groups].flatMap((r) => idsIn(r.option_ids));
      if (!inSandbox([str(c.row.programme_id)], has.programmes) || !inSandbox(courses, has.courses) || !inSandbox(options, has.options)) {
        leftOut += 1;
        continue;
      }
      await this.shards.tx(sandbox.shardId, sandbox.id, (tx) => this.curriculum(tx, sandbox.id, c, registry, now), LONG);
    }
    return this.shards.tx(
      sandbox.shardId,
      sandbox.id,
      async (tx) => {
        for (const s of source.sessions) {
          const periods = s.periods.filter((p) => has.periodTypes.has(str(p.type_key)));
          const kept = new Set(periods.map((p) => p.id));
          await this.session(tx, sandbox.id, { row: s.row, periods, windows: s.windows.filter((w) => has.windowTypes.has(str(w.type_key)) && (w.period_id === null || kept.has(w.period_id))) }, registry, now);
        }
        const counts: Counts = {
          course_equivalence: await tx.courseEquivalence.count({ where: { status: 'APPROVED' } }),
          curriculum_version: await tx.curriculumVersion.count({ where: { status: 'PUBLISHED' } }),
          // Nobody in the sandbox holds one of its stages (an office its units have no seat for): it waits, as it would for real.
          curriculum_waiting: await tx.curriculumVersion.count({ where: { status: { not: 'PUBLISHED' } } }),
          academic_session: await tx.academicSession.count(),
          left_out: leftOut,
        };
        await this.mark(tx, sandbox.id, RECORDS_MADE, jobId, counts);
        return counts;
      },
      LONG,
    );
  }

  private async equivalence(tx: TenantTx, tenantId: string, e: Records['equivalences'][number], by: Registry, body: string, now: Date): Promise<void> {
    const id = copyId(tenantId, str(e.row.id));
    if (await tx.courseEquivalence.findUnique({ where: { id }, select: { id: true } })) return;
    const to = (_: string, x: string) => copyId(tenantId, x);
    const { ends_from: endsFrom, ...terms } = asCopy(tableOf(RECORD_TABLES, 'course_equivalence'), e.row, tenantId, to, now);
    await insert(tx, 'course_equivalence', [terms]);
    await insert(tx, 'course_equivalence_course', e.courses.map((r) => asCopy(tableOf(RECORD_TABLES, 'course_equivalence_course'), r, tenantId, to, now)));
    await insert(tx, 'course_equivalence_programme', e.programmes.map((r) => asCopy(tableOf(RECORD_TABLES, 'course_equivalence_programme'), r, tenantId, to, now)));
    const decide = async (kind: 'APPROVAL' | 'END', ends: string | null) => {
      const d = await tx.courseEquivalenceDecision.create({ data: { tenantId, equivalenceId: id, kind, endsFrom: ends, reason: MADE_UP, proposedById: by.prepares }, select: { id: true } });
      await tx.courseEquivalenceDecision.update({ where: { id: d.id }, data: { status: 'APPROVED', body, decidedOn: lagosDay(now), decidedById: by.records, decidedAt: now }, select: { id: true } });
    };
    await decide('APPROVAL', null);
    await tx.courseEquivalence.update({ where: { id }, data: { status: 'APPROVED' }, select: { id: true } });
    // The codes an approved equivalence depends on never change (spec 0047 Q15).
    await tx.course.updateMany({ where: { id: { in: e.courses.map((c) => copyId(tenantId, str(c.course_id))) }, codeLockedAt: null }, data: { codeLockedAt: now } });
    if (typeof endsFrom === 'string') {
      await decide('END', endsFrom);
      await tx.courseEquivalence.update({ where: { id }, data: { endsFrom }, select: { id: true } });
    }
  }

  /** A draft, submitted, decided at each stage by whoever holds it, approved, then published (spec 0048 Q15 to Q19). */
  private async curriculum(tx: TenantTx, tenantId: string, c: Records['curricula'][number], by: Registry, now: Date): Promise<void> {
    const id = copyId(tenantId, str(c.row.id));
    if (await tx.curriculumVersion.findUnique({ where: { id }, select: { id: true } })) return;
    const to = (_: string, x: string) => copyId(tenantId, x);
    const copies = (table: string, rows: readonly Row[], made: Row = {}) => rows.map((r) => asCopy(tableOf(RECORD_TABLES, table), r, tenantId, to, now, made));
    await insert(tx, 'curriculum_version', copies('curriculum_version', [c.row], { created_by_id: by.prepares }));
    await insert(tx, 'curriculum_group', copies('curriculum_group', c.groups));
    await insert(tx, 'curriculum_entry', copies('curriculum_entry', c.entries));
    await insert(tx, 'curriculum_rule', copies('curriculum_rule', c.rules));
    await insert(tx, 'curriculum_requirement', copies('curriculum_requirement', c.requirements));

    const chain = await tx.approvalChain.findFirst({ where: { key: 'curriculum' }, select: { stages: { orderBy: { position: 'asc' }, select: { holderKind: true, holderKey: true, enabled: true } } } });
    const stages = stagesForSubmission((chain?.stages ?? []).map((s) => ({ holder: { kind: s.holderKind, key: s.holderKey }, enabled: s.enabled })));
    if (stages.length === 0) return;
    const { programmeId, programme } = await tx.curriculumVersion.findUniqueOrThrow({ where: { id }, select: { programmeId: true, programme: { select: { owner: { select: { path: true } } } } } });
    await tx.curriculumVersion.update({ where: { id }, data: { status: 'IN_REVIEW', submittedAt: now }, select: { id: true } });
    const submission = await tx.curriculumSubmission.create({ data: { tenantId, versionId: id, number: 1, submittedById: by.prepares, stages: stages.map((s) => ({ ...s })) }, select: { id: true } });
    const held = await this.stageHolders.resolve(tx, stages, programme.owner.path, now);
    const used = new Set([by.prepares]);
    for (const [stage, holder] of stages.entries()) {
      // One person decides one stage, and never their own submission (Q18).
      const decider = held[stage]?.userIds.find((u) => !used.has(u));
      if (decider === undefined) return;
      used.add(decider);
      await tx.curriculumDecision.create({
        data: { tenantId, submissionId: submission.id, stage, kind: 'APPROVED', decidedById: decider, decidedAt: now, ...(holder.kind === 'BODY' ? { bodyDecidedOn: lagosDay(now) } : {}) },
        select: { id: true },
      });
      if (stage + 1 < stages.length) await tx.curriculumSubmission.update({ where: { id: submission.id }, data: { stage: stage + 1 }, select: { id: true } });
    }
    await tx.curriculumSubmission.update({ where: { id: submission.id }, data: { status: 'APPROVED', closedAt: now }, select: { id: true } });
    await tx.curriculumVersion.update({ where: { id }, data: { status: 'APPROVED' }, select: { id: true } });
    await tx.$executeRaw`
      UPDATE curriculum_entry e SET published_code = c.code, published_title = c.title, published_units = c.credit_units
      FROM course c WHERE e.tenant_id = ${tenantId}::uuid AND e.version_id = ${id}::uuid AND c.tenant_id = e.tenant_id AND c.id = e.course_id`;
    await this.catalogue.lockCodes(tx, c.entries.map((e) => copyId(tenantId, str(e.course_id))), programmeId, now);
    await tx.curriculumVersion.update({ where: { id }, data: { status: 'PUBLISHED', publishedAt: now }, select: { id: true } });
  }

  /** A draft, then scheduled and made active as the institution's is, its semesters started in turn (spec 0049 Q6). */
  private async session(tx: TenantTx, tenantId: string, s: Records['sessions'][number], by: Registry, now: Date): Promise<void> {
    const id = copyId(tenantId, str(s.row.id));
    const to = (_: string, x: string) => copyId(tenantId, x);
    const copies = (table: string, rows: readonly Row[], made: Row = {}) => rows.map((r) => asCopy(tableOf(RECORD_TABLES, table), r, tenantId, to, now, made));
    await insert(tx, 'academic_session', copies('academic_session', [s.row], { created_by_id: by.prepares }));
    await insert(tx, 'academic_period', copies('academic_period', s.periods));
    await insert(tx, 'calendar_window', copies('calendar_window', s.windows, { created_by_id: by.prepares }));
    const status = str(s.row.status);
    if (status === 'DRAFT') return;
    await tx.academicSession.update({ where: { id }, data: { status: 'SCHEDULED', scheduledAt: now }, select: { id: true } });
    if (status !== 'ACTIVE') return;
    await tx.academicSession.update({ where: { id }, data: { status: 'ACTIVE', activatedAt: now, activatedById: by.records }, select: { id: true } });
    const started = s.periods.filter((p) => p.status !== 'SCHEDULED').sort((a, b) => Number(a.number) - Number(b.number));
    for (const p of started) {
      const period = copyId(tenantId, str(p.id));
      await tx.academicPeriod.update({ where: { id: period }, data: { status: 'ACTIVE', startedAt: now }, select: { id: true } });
      if (p.status === 'COMPLETED') await tx.academicPeriod.update({ where: { id: period }, data: { status: 'COMPLETED' }, select: { id: true } });
    }
  }

  // ─── What was done

  /** Everything the three steps wrote, per table, as each recorded it. */
  async counts(sandbox: Place): Promise<Counts> {
    return this.shards.tx(sandbox.shardId, sandbox.id, async (tx) => ({ ...(await this.done(tx, COPIED)), ...(await this.done(tx, PEOPLE_MADE)), ...(await this.done(tx, RECORDS_MADE)) }));
  }

  private async done(tx: TenantTx, action: string): Promise<Counts | null> {
    const e = await tx.auditEvent.findFirst({ where: { action }, orderBy: { seq: 'asc' }, select: { after: true } });
    return e ? ((e.after as { rows?: Counts } | null)?.rows ?? {}) : null;
  }

  private async mark(tx: TenantTx, tenantId: string, action: string, jobId: string, rows: Counts): Promise<void> {
    await this.audit.write(tx, tenantId, { actorType: 'SYSTEM', actorId: null, action, entityType: 'tenant', entityId: tenantId, after: { jobId, rows } });
  }
}

// ─── Reading the institution (nothing here writes)

async function readConfiguration(tx: TenantTx, tenantId: string): Promise<Configuration> {
  const rows = new Map<string, Row[]>();
  for (const t of COPIED_TABLES) rows.set(t.table, await read(tx, t, tenantId));
  const root = await tx.orgUnit.findFirstOrThrow({ where: { parentId: null }, select: { id: true } });
  const roles = await tx.role.findMany({ where: { isSystem: true }, select: { id: true, key: true } });
  return { rows, rootId: root.id, systemRoles: new Map(roles.map((r) => [r.id, r.key])) };
}

async function readRecords(tx: TenantTx, tenantId: string, today: string): Promise<Records> {
  const of = (table: string, where?: Sql) => read(tx, tableOf(RECORD_TABLES, table), tenantId, where);
  const by = (rows: readonly Row[], column: string, id: unknown) => rows.filter((r) => r[column] === id);

  const equivalences = await of('course_equivalence');
  const [equivalenceCourses, equivalenceProgrammes] = [await of('course_equivalence_course'), await of('course_equivalence_programme')];

  // Q6: the newest published version of each programme that's admitting students.
  const active = new Set((await tx.programme.findMany({ where: { status: 'ACTIVE' }, select: { id: true } })).map((p) => p.id));
  const newest = new Map<string, Row>();
  for (const v of await of('curriculum_version')) {
    const programme = str(v.programme_id);
    if (active.has(programme) && str(v.cohort) > str(newest.get(programme)?.cohort)) newest.set(programme, v);
  }
  const versions = [...newest.values()];
  const held = Prisma.sql`AND version_id = ANY (${versions.map((v) => str(v.id))}::uuid[])`;
  const [groups, entries, rules, requirements] = [await of('curriculum_group', held), await of('curriculum_entry', held), await of('curriculum_rule', held), await of('curriculum_requirement', held)];

  // Q6: the current session, and the next one.
  const sessions = (await of('academic_session')).sort((a, b) => (str(a.start_day) < str(b.start_day) ? -1 : 1));
  const current = sessions.find((s) => s.status === 'ACTIVE');
  const next = sessions.find((s) => s.status !== 'ACTIVE' && (current ? str(s.start_day) > str(current.start_day) : str(s.end_day) >= today));
  const chosen = [current, next].filter((s): s is Row => s !== undefined);
  const inThem = Prisma.sql`AND session_id = ANY (${chosen.map((s) => str(s.id))}::uuid[])`;
  const [periods, windows] = [await of('academic_period', inThem), await of('calendar_window', inThem)];

  return {
    equivalences: equivalences.map((row) => ({ row, courses: by(equivalenceCourses, 'equivalence_id', row.id), programmes: by(equivalenceProgrammes, 'equivalence_id', row.id) })),
    curricula: versions.map((row) => ({
      row,
      groups: by(groups, 'version_id', row.id),
      entries: by(entries, 'version_id', row.id),
      rules: by(rules, 'version_id', row.id),
      requirements: by(requirements, 'version_id', row.id),
    })),
    sessions: chosen.map((row) => ({ row, periods: by(periods, 'session_id', row.id), windows: by(windows, 'session_id', row.id) })),
  };
}

// ─── Writing the sandbox's configuration

async function writeConfiguration(tx: TenantTx, tenantId: string, source: Configuration, now: Date): Promise<Counts> {
  const root = await tx.orgUnit.findFirstOrThrow({ where: { parentId: null }, select: { id: true, path: true } });
  const roles = new Map((await tx.role.findMany({ where: { isSystem: true }, select: { id: true, key: true } })).map((r) => [r.key, r.id]));
  const to = (table: string, id: string): string => {
    if (table === 'org_unit' && id === source.rootId) return root.id;
    const system = table === 'role' ? source.systemRoles.get(id) : undefined;
    if (system === undefined) return copyId(tenantId, id);
    const mine = roles.get(system);
    if (mine === undefined) throw new Error(`the sandbox has no ${system} role`);
    return mine;
  };
  const counts: Counts = {};
  for (const t of COPIED_TABLES) {
    const rows = source.rows.get(t.table) ?? [];
    if (t.table === 'org_unit') counts.org_unit = await writeUnits(tx, tenantId, t, source, root, to, now);
    else if (t.table === 'setting') counts.setting = await insert(tx, 'setting', rows.flatMap((r) => settingCopy(asCopy(t, r, tenantId, to, now))));
    else counts[t.table] = await insert(tx, t.table, rows.map((r) => asCopy(t, r, tenantId, to, now)));
  }
  // Their first entries last: each keeps the whole of what it starts with, its options, routes, tags and hours included.
  const effectiveFrom = calendarDay(lagosToday(now));
  const programmes = await tx.programme.findMany({ orderBy: { id: 'asc' }, select: PROGRAMME_SELECT });
  await tx.programmeCode.createMany({ data: programmes.flatMap((p) => (p.code === null ? [] : [{ tenantId, code: p.code, programmeId: p.id }])) });
  await tx.programmeChange.createMany({ data: programmes.map((p) => ({ tenantId, programmeId: p.id, kinds: ['CREATED' as const], ...changeData(stateOf(p)), effectiveFrom })) });
  const courses = await tx.course.findMany({ orderBy: { id: 'asc' }, select: COURSE_SELECT });
  await tx.courseChange.createMany({ data: courses.map((c) => ({ tenantId, courseId: c.id, kinds: ['CREATED' as const], ...courseChangeData(stateOfCourse(c)), effectiveFrom })) });
  return counts;
}

/** A setting the registry still has, isn't sensitive, and whose value passes its schema; anything else is left out. */
export function settingCopy(row: Row, registry: Readonly<Record<string, SettingDef>> = SETTINGS): Row[] {
  const key = str(row.key);
  const setting = Object.hasOwn(registry, key) ? registry[key] : undefined;
  if (!setting || setting.sensitive) return [];
  const value = setting.schema.safeParse(row.value);
  return value.success ? [{ ...row, value: value.data }] : [];
}

/**
 * The units below the institution itself. The database checks each against its parent when it's placed: the parent is
 * active and may hold its kind. The institution may have closed a unit, or changed its rules, since. So the units are
 * placed first, all active, under every rule that placed them, and checked; then the rules and states become today's.
 */
async function writeUnits(tx: TenantTx, tenantId: string, t: CopiedTable, source: Configuration, root: { id: string; path: string }, to: (table: string, id: string) => string, now: Date): Promise<number> {
  const rows = source.rows.get('org_unit') ?? [];
  const byId = new Map(rows.map((r) => [str(r.id), r]));
  const paths = new Map([[source.rootId, root.path]]);
  const pathOf = (id: string): string => {
    const known = paths.get(id);
    if (known !== undefined) return known;
    const row = byId.get(id);
    if (!row) throw new Error('a unit’s parent is missing');
    const path = `${pathOf(str(row.parent_id))}${copyId(tenantId, id)}/`;
    paths.set(id, path);
    return path;
  };
  const allowed = new Set((source.rows.get('org_unit_type_rule') ?? []).map((r) => `${str(r.parent_type_id)}:${str(r.child_type_id)}`));
  const before = new Map<string, { tenantId: string; parentTypeId: string; childTypeId: string }>();
  for (const r of rows) {
    const parentType = byId.get(str(r.parent_id))?.type_id;
    if (typeof parentType !== 'string') continue;
    const key = `${parentType}:${str(r.type_id)}`;
    if (!allowed.has(key)) before.set(key, { tenantId, parentTypeId: to('org_unit_type', parentType), childTypeId: to('org_unit_type', str(r.type_id)) });
  }
  const earlier = before.size > 0 ? await tx.unitTypeRule.createManyAndReturn({ data: [...before.values()], select: { id: true } }) : [];

  const copies = rows.map((r) => asCopy(t, r, tenantId, to, now, { path: pathOf(str(r.id)) }));
  await insert(tx, 'org_unit', copies.map((c) => ({ ...c, state: 'ACTIVE' })), true);
  await tx.orgUnitCode.createMany({ data: copies.flatMap((c) => (typeof c.code === 'string' ? [{ tenantId, code: c.code, unitId: str(c.id) }] : [])) });
  await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
  await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;

  if (earlier.length > 0) await tx.unitTypeRule.deleteMany({ where: { id: { in: earlier.map((e) => e.id) } } });
  for (const state of ['INACTIVE', 'ARCHIVED'] as const) {
    const ids = copies.filter((c) => c.state === state).map((c) => str(c.id));
    if (ids.length > 0) await tx.orgUnit.updateMany({ where: { id: { in: ids } }, data: { state } });
  }
  const units = await tx.orgUnit.findMany({ where: { parentId: { not: null } }, orderBy: { path: 'asc' }, select: { id: true, code: true, name: true, typeId: true, parentId: true, state: true } });
  await tx.orgUnitChange.createMany({ data: units.map(({ id, ...u }) => ({ tenantId, unitId: id, kind: 'CREATED' as const, ...u, effectiveFrom: lagosDay(now) })) });
  return rows.length;
}
