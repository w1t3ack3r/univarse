// Spec 0049 (P2-S6 PR A, Core): the academic calendar. Sessions and periods are days; windows open and close at instants,
// entered and shown in Lagos time and judged on the server's clock (T44). A time can be given as an instant, or as a day:
// a day opens at 00:00 and closes at 23:59:59 Lagos time (Q7). Bodies are strict; the rules are the use case's and the
// database's, answered as 409 or 422 with a stable code.
import { z } from 'zod';
import { defineOperations, type PathParam } from './operation.js';

const Uuid = z.string().meta({ format: 'uuid' });
const Instant = z.string().meta({ format: 'date-time' });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).meta({ description: 'A calendar day, YYYY-MM-DD (Africa/Lagos).' });
const At = z.iso.datetime({ offset: true }).meta({ description: 'An instant, with its offset: 2026-01-15T23:59:59+01:00.' });
const Session = z.string().max(20).meta({ description: 'Two years in a row: 2025/2026.' });
const Name = z.string().trim().min(1).max(60);
const Reason = z.string().trim().min(1).max(500);
const TypeKey = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/);

export const SessionStatus = z.enum(['DRAFT', 'SCHEDULED', 'ACTIVE', 'COMPLETED', 'ARCHIVED']);
export const PeriodStatus = z.enum(['SCHEDULED', 'ACTIVE', 'COMPLETED']);
export const WindowState = z.enum(['UPCOMING', 'OPEN', 'CLOSED']);

// ─── Requests

export const CreateSessionBody = z.object({ name: Session, startDay: Day, endDay: Day }).strict();
export const UpdateSessionBody = z
  .object({ name: Session.optional().meta({ description: 'Only while it’s a draft (Q3).' }), startDay: Day.optional(), endDay: Day.optional() })
  .strict()
  .refine((b) => b.name !== undefined || b.startDay !== undefined || b.endDay !== undefined, { message: 'Change at least one thing.' });

export const CreatePeriodBody = z
  .object({
    typeKey: TypeKey.meta({ description: '`semester`, or a special period type’s key (`siwes`).' }),
    number: z.number().int().min(1).max(3).optional().meta({ description: 'A semester’s number; none for a special period.' }),
    name: Name,
    startDay: Day,
    endDay: Day,
  })
  .strict();
export const UpdatePeriodBody = z
  .object({ name: Name.optional(), startDay: Day.optional(), endDay: Day.optional() })
  .strict()
  .refine((b) => b.name !== undefined || b.startDay !== undefined || b.endDay !== undefined, { message: 'Change at least one thing.' });

/** Q7: a time as an instant, or as a day (opening at 00:00, closing at 23:59:59 Lagos time); one of the two. */
const opening = { opensAt: At.optional(), opensOn: Day.optional() };
const closing = { closesAt: At.optional(), closesOn: Day.optional() };
const oneOf = (a: unknown, b: unknown) => (a === undefined) !== (b === undefined);
const atMostOne = (a: unknown, b: unknown) => a === undefined || b === undefined;

export const CreateWindowBody = z
  .object({ typeKey: TypeKey, periodId: Uuid.nullable().optional(), ...opening, ...closing })
  .strict()
  .refine((b) => oneOf(b.opensAt, b.opensOn) && oneOf(b.closesAt, b.closesOn), { message: 'Give when it opens and when it closes, as an instant or a day each.' });
export const UpdateWindowBody = z
  .object({ ...opening, ...closing, reason: Reason.optional().meta({ description: 'Needed once the window has opened (Q10).' }) })
  .strict()
  .refine((b) => atMostOne(b.opensAt, b.opensOn) && atMostOne(b.closesAt, b.closesOn), { message: 'Give each time once, as an instant or a day.' })
  .refine((b) => [b.opensAt, b.opensOn, b.closesAt, b.closesOn].some((x) => x !== undefined), { message: 'Change when it opens or closes.' });
export const CloseWindowBody = z.object({ reason: Reason }).strict();

export const SetOverrideBody = z
  .object({ unitId: Uuid.optional(), programmeId: Uuid.optional(), ...opening, ...closing, reason: Reason })
  .strict()
  .refine((b) => oneOf(b.unitId, b.programmeId), { message: 'Give a unit or a programme.' })
  .refine((b) => oneOf(b.opensAt, b.opensOn) && oneOf(b.closesAt, b.closesOn), { message: 'Give when it opens and when it closes, as an instant or a day each.' });
export const RemoveOverrideBody = z.object({ reason: Reason.optional().meta({ description: 'Needed once the window or the override has opened (Q11).' }) }).strict();

export const SavePeriodTypeBody = z.object({ name: Name, status: z.enum(['ACTIVE', 'ARCHIVED']), sortOrder: z.number().int().min(0).max(10_000).optional() }).strict();
export const SaveWindowTypeBody = z
  .object({
    name: Name,
    status: z.enum(['ACTIVE', 'ARCHIVED']),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
    needsPeriod: TypeKey.nullable().optional().meta({ description: 'A new type only: the special period it needs. Fixed afterwards.' }),
  })
  .strict();

export const AppliesQuery = z.object({ programmeId: Uuid }).strict();
export const ProgrammeWindowsQuery = z.object({ programmeId: Uuid, sessionId: Uuid.optional().meta({ description: 'The active session if left out.' }) }).strict();

// ─── Views

export const PeriodTypeRow = z.object({ key: z.string(), name: z.string(), special: z.boolean(), status: z.enum(['ACTIVE', 'ARCHIVED']), sortOrder: z.number().int(), version: z.number().int() }).strict();
export const WindowTypeRow = z
  .object({ key: z.string(), name: z.string(), needsPeriod: z.string().nullable(), status: z.enum(['ACTIVE', 'ARCHIVED']), sortOrder: z.number().int(), version: z.number().int() })
  .strict();
export const CalendarTypes = z.object({ periodTypes: z.array(PeriodTypeRow), windowTypes: z.array(WindowTypeRow), canManage: z.boolean() }).strict();

export const SessionRow = z
  .object({ id: Uuid, name: z.string(), startDay: Day, endDay: Day, status: SessionStatus, version: z.number().int() })
  .strict();
export const SessionList = z.object({ data: z.array(SessionRow), canManage: z.boolean() }).strict();

export const PeriodView = z
  .object({
    id: Uuid,
    sessionId: Uuid,
    typeKey: z.string(),
    typeName: z.string(),
    special: z.boolean(),
    number: z.number().int().nullable(),
    name: z.string(),
    startDay: Day,
    endDay: Day,
    status: PeriodStatus,
    startedAt: Instant.nullable(),
    version: z.number().int(),
  })
  .strict();

export const WindowBrief = z
  .object({
    id: Uuid,
    sessionId: Uuid,
    periodId: Uuid.nullable(),
    typeKey: z.string(),
    typeName: z.string(),
    opensAt: Instant,
    closesAt: Instant,
    state: WindowState.meta({ description: 'From the server’s clock (Q9).' }),
    overrides: z.number().int(),
    version: z.number().int(),
  })
  .strict();

const UnitBrief = z.object({ id: Uuid, name: z.string(), code: z.string().nullable() }).strict();
const ProgrammeBrief = z.object({ id: Uuid, name: z.string() }).strict();
const OverrideScope = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('UNIT'), unit: UnitBrief }).strict(),
  z.object({ kind: z.literal('PROGRAMME'), programme: ProgrammeBrief }).strict(),
]);
export const OverrideView = z
  .object({
    id: Uuid,
    scope: OverrideScope,
    opensAt: Instant,
    closesAt: Instant,
    state: WindowState,
    reason: z.string().nullable().meta({ description: 'Only for those who manage the calendar (Q21).' }),
    version: z.number().int(),
  })
  .strict();
export const WindowChangeView = z
  .object({
    kind: z.enum(['CREATED', 'CHANGED', 'CLOSED', 'DELETED', 'OVERRIDE_SET', 'OVERRIDE_REMOVED']),
    scope: OverrideScope.nullable(),
    oldOpensAt: Instant.nullable(),
    oldClosesAt: Instant.nullable(),
    newOpensAt: Instant.nullable(),
    newClosesAt: Instant.nullable(),
    reason: z.string().nullable(),
    by: z.object({ id: Uuid, displayName: z.string() }).strict(),
    at: Instant,
  })
  .strict();
export const WindowView = WindowBrief.extend({
  session: z.object({ id: Uuid, name: z.string(), status: SessionStatus }).strict(),
  period: z.object({ id: Uuid, name: z.string() }).strict().nullable(),
  overrideList: z.array(OverrideView),
  changes: z.array(WindowChangeView).nullable().meta({ description: 'Only for those who manage the calendar (Q21).' }),
  canManage: z.boolean(),
}).strict();

export const SessionView = SessionRow.extend({
  scheduledAt: Instant.nullable(),
  activatedAt: Instant.nullable(),
  completedAt: Instant.nullable(),
  archivedAt: Instant.nullable(),
  periods: z.array(PeriodView),
  windows: z.array(WindowBrief),
  canManage: z.boolean(),
}).strict();

export const CalendarOverview = z
  .object({
    now: Instant.meta({ description: 'The server’s time the states were read at.' }),
    session: SessionRow.nullable(),
    semester: PeriodView.nullable(),
    periods: z.array(PeriodView),
    openNow: z.array(WindowBrief),
    next: z.array(WindowBrief).meta({ description: 'Windows opening next, soonest first (at most 5).' }),
  })
  .strict();

const PassedOver = z
  .object({ overrideId: Uuid, scope: OverrideScope, why: z.enum(['PROGRAMME_DECIDED', 'NEARER_UNIT', 'NOT_ABOVE_PROGRAMME', 'ANOTHER_PROGRAMME']) })
  .strict();
export const AppliedWindow = z
  .object({
    window: z.object({ id: Uuid, typeKey: z.string(), typeName: z.string(), periodId: Uuid.nullable() }).strict(),
    programme: ProgrammeBrief,
    opensAt: Instant,
    closesAt: Instant,
    state: WindowState,
    decidedBy: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('PROGRAMME'), overrideId: Uuid }).strict(),
      z.object({ kind: z.literal('UNIT'), overrideId: Uuid, unit: UnitBrief, stepsAboveOwner: z.number().int() }).strict(),
      z.object({ kind: z.literal('WINDOW') }).strict(),
    ]),
    passedOver: z.array(PassedOver),
  })
  .strict();
export const ProgrammeWindows = z.object({ session: SessionRow.nullable(), data: z.array(AppliedWindow) }).strict();

// ─── The rollover (Q15–Q19, PR B)

export const RolloverStatus = z.enum(['DRY_RUN', 'CONFIRMED', 'RUNNING', 'AWAITING_ACTIVATION', 'DONE', 'PARTIAL', 'FAILED', 'CANCELLED']);
const Digest = z.string().regex(/^[0-9a-f]{64}$/).meta({ description: 'The plan’s digest, as the run showed it: confirming refuses a plan that has changed since.' });

export const StartRolloverBody = z.object({ targetName: Session.meta({ description: 'The session to move to: the one after the active session, or one set up by hand that hasn’t started.' }) }).strict();
export const ConfirmRolloverBody = z.object({ planDigest: Digest }).strict();

const PeriodKeyView = z.object({ kind: z.string(), number: z.number().int().nullable(), name: z.string() }).strict();
const Skipped = z.object({ what: z.string(), code: z.string().meta({ description: 'Why it wasn’t copied: an error code the screens explain.' }) }).strict();
const PlannedWindow = z
  .object({
    typeKey: z.string(),
    period: PeriodKeyView.nullable(),
    opensAt: Instant,
    closesAt: Instant,
    overrides: z.array(z.object({ unitId: Uuid.nullable(), programmeId: Uuid.nullable(), scopeName: z.string(), opensAt: Instant, closesAt: Instant }).strict()),
  })
  .strict();
export const PreparePlanView = z
  .object({
    session: z.object({ name: z.string(), startDay: Day, endDay: Day, action: z.enum(['CREATE', 'SCHEDULE', 'KEEP']) }).strict(),
    periods: z.object({ action: z.enum(['COPY', 'KEEP', 'NONE']), items: z.array(PeriodKeyView.extend({ startDay: Day, endDay: Day }).strict()), skipped: z.array(Skipped) }).strict(),
    windows: z.object({ action: z.enum(['COPY', 'KEEP', 'NONE']), items: z.array(PlannedWindow), skipped: z.array(Skipped) }).strict(),
  })
  .strict();
export const StructureReportView = z
  .object({
    semesters: z.number().int(),
    curricula: z
      .object({ programmes: z.number().int(), without: z.array(z.object({ id: Uuid, name: z.string(), code: z.string().nullable() }).strict()), inReview: z.number().int() })
      .strict()
      .nullable()
      .meta({ description: 'Null when Academics is off for the institution: curricula weren’t checked.' }),
    windowTypesWithoutPeriod: z.array(z.object({ typeKey: z.string(), name: z.string(), needs: z.string() }).strict()),
  })
  .strict();
export const ActivationPlanView = z
  .object({ completes: z.string().nullable(), activates: z.string(), firstSemester: z.string().nullable(), problem: z.string().nullable().meta({ description: 'Why it can’t be activated now, as an error code.' }) })
  .strict();
const Person = z.object({ id: Uuid, displayName: z.string() }).strict();
const PrepareResult = z
  .object({ session: z.enum(['CREATED', 'SCHEDULED', 'KEPT']), sessionName: z.string(), periods: z.number().int(), windows: z.number().int(), overrides: z.number().int(), skipped: z.array(Skipped) })
  .strict();
const ActivateResult = z.object({ completed: z.string().nullable(), activated: z.string(), semester: z.string().nullable() }).strict();
export const RolloverRow = z
  .object({
    id: Uuid,
    status: RolloverStatus,
    sourceName: z.string().nullable(),
    targetName: z.string(),
    startedBy: Person,
    startedAt: Instant,
    endedAt: Instant.nullable(),
    version: z.number().int(),
  })
  .strict();
export const RolloverList = z.object({ data: z.array(RolloverRow) }).strict();
export const RolloverView = RolloverRow.extend({
  source: z.object({ id: Uuid, name: z.string() }).strict().nullable(),
  target: z.object({ id: Uuid, name: z.string(), status: SessionStatus }).strict().nullable(),
  plan: z.object({ prepare: PreparePlanView, structure: StructureReportView, activation: ActivationPlanView }).strict().meta({ description: 'The dry run, as it was confirmed (Q17).' }),
  planDigest: Digest,
  operations: z.array(
    z
      .object({
        key: z.string(),
        position: z.number().int(),
        status: z.enum(['PENDING', 'DONE', 'FAILED']),
        result: z.union([PrepareResult, StructureReportView, ActivateResult]).nullable().meta({ description: 'What it did: prepare’s counts, check’s report, activate’s sessions.' }),
        failure: z.string().nullable(),
        doneAt: Instant.nullable(),
      })
      .strict(),
  ),
  activation: z
    .object({ plan: ActivationPlanView, structure: StructureReportView, digest: Digest })
    .strict()
    .nullable()
    .meta({ description: 'While it awaits activation: what activating does now, read fresh (Q18).' }),
  confirmedBy: Person.nullable(),
  confirmedAt: Instant.nullable(),
  activationBy: Person.nullable(),
  activationAt: Instant.nullable(),
  failure: z.string().nullable(),
  failedOperation: z.string().nullable(),
}).strict();

// ─── Operations (`@Product('core')`)

const param = (what: string): PathParam => ({ schema: Uuid, description: `The ${what}’s id. A malformed or unknown id is 404.`, invalid: { status: 404, code: 'resource.not_found' } });
const sessionId = param('session');
const periodId = param('period');
const windowId = param('window');
const overrideId = param('override');
const rolloverId = param('rollover run');
const typeKey: PathParam = { schema: TypeKey, description: 'The type’s key.', invalid: { status: 404, code: 'resource.not_found' } };

const SESSION_DAYS = ['calendar.session.name_invalid', 'calendar.session.dates_invalid', 'calendar.session.dates_outside_name', 'calendar.session.overlaps'] as const;
const PERIOD_DAYS = ['calendar.period.name_invalid', 'calendar.period.dates_invalid', 'calendar.period.outside_session', 'calendar.period.number_invalid', 'calendar.period.number_taken', 'calendar.period.overlaps'] as const;
const WINDOW_TIMES = ['calendar.window.times_invalid', 'calendar.window.outside_session'] as const;

export const CalendarOps = defineOperations({
  getCalendar: { operationId: 'getCalendar', summary: 'The active session at a glance: its periods, and the windows open now and next', tag: 'calendar', success: 200, response: CalendarOverview },
  getCalendarTypes: { operationId: 'getCalendarTypes', summary: 'The institution’s period and window types', tag: 'calendar', success: 200, response: CalendarTypes },
  savePeriodType: {
    operationId: 'savePeriodType',
    summary: 'Add or change a special period type (If-Match; "v0" for a new one)',
    tag: 'calendar',
    params: { key: typeKey },
    body: SavePeriodTypeBody,
    success: 200,
    response: PeriodTypeRow,
    ifMatch: true,
    errors: { 409: ['calendar.type.exists'], 422: ['calendar.type.semester_fixed', 'calendar.type.in_use'] },
  },
  saveWindowType: {
    operationId: 'saveWindowType',
    summary: 'Add or change a window type (If-Match; "v0" for a new one)',
    tag: 'calendar',
    params: { key: typeKey },
    body: SaveWindowTypeBody,
    success: 200,
    response: WindowTypeRow,
    ifMatch: true,
    errors: { 409: ['calendar.type.exists'], 422: ['calendar.type.needs_unknown', 'calendar.type.needs_fixed'] },
  },
  listSessions: { operationId: 'listSessions', summary: 'The sessions, newest first; drafts only for those who manage the calendar', tag: 'calendar', success: 200, response: SessionList },
  createSession: {
    operationId: 'createSession',
    summary: 'A new session, as a draft (Idempotency-Key required)',
    tag: 'calendar',
    body: CreateSessionBody,
    success: 201,
    response: SessionView,
    etag: true,
    errors: { 409: ['calendar.session.name_taken', 'calendar.key_reused'], 422: [...SESSION_DAYS] },
  },
  getSession: { operationId: 'getSession', summary: 'A session with its periods and windows, with its ETag', tag: 'calendar', params: { id: sessionId }, success: 200, response: SessionView, etag: true },
  updateSession: {
    operationId: 'updateSession',
    summary: 'Change a session’s days, or a draft’s name (If-Match)',
    tag: 'calendar',
    params: { id: sessionId },
    body: UpdateSessionBody,
    success: 200,
    response: SessionView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['calendar.session.name_taken', 'calendar.session.name_fixed', 'calendar.session.not_changeable', 'calendar.session.contents_outside'], 422: [...SESSION_DAYS] },
  },
  deleteSession: { operationId: 'deleteSession', summary: 'Delete a draft session, none of whose windows has opened (If-Match)', tag: 'calendar', params: { id: sessionId }, success: 204, ifMatch: true, errors: { 409: ['calendar.session.not_draft', 'calendar.window.opened'] } },
  scheduleSession: {
    operationId: 'scheduleSession',
    summary: 'Schedule a draft: its name is fixed and everyone sees it (If-Match)',
    tag: 'calendar',
    params: { id: sessionId },
    success: 200,
    response: SessionView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['calendar.session.wrong_state'] },
  },
  activateSession: {
    operationId: 'activateSession',
    summary: 'Make a scheduled session the active one, with its first semester; the session active before is completed (step-up, If-Match)',
    tag: 'calendar',
    params: { id: sessionId },
    success: 200,
    response: SessionView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['calendar.session.wrong_state'], 422: ['calendar.session.no_semester'] },
  },
  archiveSession: {
    operationId: 'archiveSession',
    summary: 'Archive a completed session (If-Match)',
    tag: 'calendar',
    params: { id: sessionId },
    success: 200,
    response: SessionView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['calendar.session.wrong_state'] },
  },
  createPeriod: {
    operationId: 'createPeriod',
    summary: 'Add a semester or a special period to a session',
    tag: 'calendar',
    params: { id: sessionId },
    body: CreatePeriodBody,
    success: 201,
    response: PeriodView,
    errors: { 409: ['calendar.session.not_changeable'], 422: [...PERIOD_DAYS, 'calendar.period.type_unknown'] },
  },
  updatePeriod: {
    operationId: 'updatePeriod',
    summary: 'Change a period’s name or days (If-Match)',
    tag: 'calendar',
    params: { id: periodId },
    body: UpdatePeriodBody,
    success: 200,
    response: PeriodView,
    ifMatch: true,
    errors: { 409: ['calendar.session.not_changeable', 'calendar.period.windows_outside'], 422: [...PERIOD_DAYS] },
  },
  deletePeriod: { operationId: 'deletePeriod', summary: 'Delete a period that hasn’t started and has no windows (If-Match)', tag: 'calendar', params: { id: periodId }, success: 204, ifMatch: true, errors: { 409: ['calendar.period.started', 'calendar.period.has_windows'] } },
  startPeriod: {
    operationId: 'startPeriod',
    summary: 'Start the active session’s next semester; the one running is completed (step-up, If-Match)',
    tag: 'calendar',
    params: { id: periodId },
    success: 200,
    response: PeriodView,
    ifMatch: true,
    errors: { 409: ['calendar.period.not_next'] },
  },
  createWindow: {
    operationId: 'createWindow',
    summary: 'Add a window to a session (Idempotency-Key required)',
    tag: 'calendar',
    params: { id: sessionId },
    body: CreateWindowBody,
    success: 201,
    response: WindowView,
    etag: true,
    errors: { 404: ['calendar.period_not_found'], 409: ['calendar.window.duplicate', 'calendar.key_reused', 'calendar.session.not_changeable'], 422: [...WINDOW_TIMES, 'calendar.window.type_unknown', 'calendar.window.needs_period'] },
  },
  getWindow: { operationId: 'getWindow', summary: 'A window with its overrides; their reasons and the history for those who manage the calendar', tag: 'calendar', params: { id: windowId }, success: 200, response: WindowView, etag: true },
  updateWindow: {
    operationId: 'updateWindow',
    summary: 'Change when a window opens or closes; once it has opened, with step-up and a reason (If-Match)',
    tag: 'calendar',
    params: { id: windowId },
    body: UpdateWindowBody,
    success: 200,
    response: WindowView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['calendar.session.not_changeable'], 422: [...WINDOW_TIMES, 'calendar.window.reason_needed'], 428: ['auth.step_up_required'] },
  },
  deleteWindow: { operationId: 'deleteWindow', summary: 'Delete a window that hasn’t opened (If-Match)', tag: 'calendar', params: { id: windowId }, success: 204, ifMatch: true, errors: { 409: ['calendar.window.opened'] } },
  closeWindow: {
    operationId: 'closeWindow',
    summary: 'Close an open window now, with a reason (step-up, If-Match)',
    tag: 'calendar',
    params: { id: windowId },
    body: CloseWindowBody,
    success: 200,
    response: WindowView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['calendar.window.not_open'] },
  },
  setOverride: {
    operationId: 'setOverride',
    summary: 'Give a window other times for a unit or a programme, or change them; step-up once opened (If-Match on the window)',
    tag: 'calendar',
    params: { id: windowId },
    body: SetOverrideBody,
    success: 200,
    response: WindowView,
    etag: true,
    ifMatch: true,
    errors: { 404: ['calendar.unit_not_found', 'calendar.programme_not_found'], 409: ['calendar.session.not_changeable'], 422: [...WINDOW_TIMES], 428: ['auth.step_up_required'] },
  },
  removeOverride: {
    operationId: 'removeOverride',
    summary: 'Remove an override; once it or its window has opened, with step-up and a reason (If-Match on the window)',
    tag: 'calendar',
    params: { id: overrideId },
    body: RemoveOverrideBody,
    success: 200,
    response: WindowView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['calendar.session.not_changeable'], 422: ['calendar.window.reason_needed'], 428: ['auth.step_up_required'] },
  },
  getWindowApplies: {
    operationId: 'getWindowApplies',
    summary: 'Which times apply to a programme for this window, and what decided them (Q12)',
    tag: 'calendar',
    params: { id: windowId },
    query: AppliesQuery,
    success: 200,
    response: AppliedWindow,
    errors: { 404: ['calendar.programme_not_found'] },
  },
  getProgrammeWindows: {
    operationId: 'getProgrammeWindows',
    summary: 'A programme’s windows in a session (the active one by default), each with what decided it',
    tag: 'calendar',
    query: ProgrammeWindowsQuery,
    success: 200,
    response: ProgrammeWindows,
    errors: { 404: ['calendar.programme_not_found', 'calendar.session_not_found'] },
  },
  listRollovers: { operationId: 'listRollovers', summary: 'The institution’s rollover runs, newest first (at most 20)', tag: 'calendar', success: 200, response: RolloverList },
  startRollover: {
    operationId: 'startRollover',
    summary: 'A dry run of the rollover to a session: it changes nothing and says what each operation would do (Idempotency-Key required)',
    tag: 'calendar',
    body: StartRolloverBody,
    success: 201,
    response: RolloverView,
    etag: true,
    errors: { 409: ['calendar.rollover.in_progress', 'calendar.rollover.target_invalid', 'calendar.key_reused'], 422: ['calendar.rollover.no_source', 'calendar.rollover.target_not_next', ...SESSION_DAYS] },
  },
  getRollover: { operationId: 'getRollover', summary: 'A rollover run: its dry run, its operations and, awaiting activation, what activating does now', tag: 'calendar', params: { id: rolloverId }, success: 200, response: RolloverView, etag: true },
  confirmRollover: {
    operationId: 'confirmRollover',
    summary: 'Confirm a dry run, or resume a partial run, with the plan’s digest; the worker runs it to the pause before activation (step-up, Idempotency-Key required)',
    tag: 'calendar',
    params: { id: rolloverId },
    body: ConfirmRolloverBody,
    success: 200,
    response: RolloverView,
    etag: true,
    errors: { 409: ['calendar.rollover.wrong_state', 'calendar.rollover.in_progress', 'calendar.rollover.plan_changed', 'calendar.key_reused'] },
  },
  activateRollover: {
    operationId: 'activateRollover',
    summary: 'Confirm the activation, with the digest of what activating does now; the worker activates the session (step-up, If-Match)',
    tag: 'calendar',
    params: { id: rolloverId },
    body: ConfirmRolloverBody,
    success: 200,
    response: RolloverView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['calendar.rollover.wrong_state', 'calendar.rollover.plan_changed'], 422: ['calendar.session.no_semester', 'calendar.session.wrong_state'] },
  },
  cancelRollover: {
    operationId: 'cancelRollover',
    summary: 'Cancel a run that isn’t running; what it has done stays (If-Match)',
    tag: 'calendar',
    params: { id: rolloverId },
    success: 200,
    response: RolloverView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['calendar.rollover.wrong_state'] },
  },
});
