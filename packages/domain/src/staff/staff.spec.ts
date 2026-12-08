import { describe, expect, it } from 'vitest';
import {
  addDays,
  appointmentProblem,
  coversToEnd,
  directGrantProblem,
  grantPeriods,
  lagosDayStart,
  officeRoleProblem,
  periodOf,
  reconcileGrants,
  type AppointmentRef,
  type OfficeRef,
  type RoleRef,
} from './authority.js';
import { OFFICE_DEFAULTS, STATUS_CLASS_BY_KEY, officeDefaultsFor, statusClassFor, type GrantScope, type UnitKindKey } from './defaults.js';
import { normaliseStaffNumber, staffEffectiveDateProblem, staffNumberProblem, valueAsAt, type FieldChange } from './profile.js';
import { isProblem, restoreToFor, statusAfterLift, transition, type OpenHold, type TransitionEffects } from './status.js';

const effects = (from: Parameters<typeof transition>[0], to: Parameters<typeof transition>[1], final = false, correction = false): TransitionEffects => {
  const r = transition(from, to, { final, correction });
  if (isProblem(r)) throw new Error(`unexpected problem ${r.code}`);
  return r;
};

describe('Q5: the transition table', () => {
  it('IN_SERVICE and AWAY move freely; a return to service ends covers of the person', () => {
    expect(effects('IN_SERVICE', 'AWAY')).toMatchObject({ placeHold: null, liftHolds: [], endCoversOfThem: false, stepUp: false });
    expect(effects('AWAY', 'IN_SERVICE')).toMatchObject({ placeHold: null, endCoversOfThem: true, stepUp: false });
  });

  it('a suspension places its hold and ends sessions, with step-up', () => {
    for (const from of ['IN_SERVICE', 'AWAY'] as const) {
      expect(effects(from, 'SUSPENDED')).toMatchObject({ placeHold: 'EMPLOYMENT_SUSPENDED', endSessions: true, endAuthority: false, stepUp: true });
    }
  });

  it('SUSPENDED → IN_SERVICE lifts the hold and ends covers; SUSPENDED → AWAY lifts it and keeps them (revision 3)', () => {
    expect(effects('SUSPENDED', 'IN_SERVICE')).toMatchObject({ liftHolds: [{ reason: 'EMPLOYMENT_SUSPENDED', why: 'status_changed' }], endCoversOfThem: true, stepUp: true });
    expect(effects('SUSPENDED', 'AWAY')).toMatchObject({ liftHolds: [{ reason: 'EMPLOYMENT_SUSPENDED', why: 'status_changed' }], endCoversOfThem: false, stepUp: true });
  });

  it('SUSPENDED → SEPARATED places the separation hold and lifts the suspension as superseded', () => {
    expect(effects('SUSPENDED', 'SEPARATED')).toMatchObject({
      placeHold: 'EMPLOYMENT_SEPARATED',
      liftHolds: [{ reason: 'EMPLOYMENT_SUSPENDED', why: 'superseded_by_separation' }],
      endAuthority: true,
      stepUp: true,
    });
  });

  it('other separations place the hold, end sessions and authority', () => {
    for (const from of ['IN_SERVICE', 'AWAY'] as const) {
      expect(effects(from, 'SEPARATED')).toMatchObject({ placeHold: 'EMPLOYMENT_SEPARATED', liftHolds: [], endSessions: true, endAuthority: true });
    }
  });

  it('re-employment is into service only, lifting the separation hold and restoring nothing else', () => {
    expect(effects('SEPARATED', 'IN_SERVICE')).toMatchObject({ liftHolds: [{ reason: 'EMPLOYMENT_SEPARATED', why: 're_employed' }], endAuthority: false, endCoversOfThem: false });
    for (const to of ['AWAY', 'SUSPENDED'] as const) {
      const r = transition('SEPARATED', to, { final: false, correction: false });
      expect(isProblem(r) && r.code).toBe('staff.status.reemploy_in_service');
    }
  });

  it('a final status changes only as a correction', () => {
    const r = transition('SEPARATED', 'IN_SERVICE', { final: true, correction: false });
    expect(isProblem(r) && r.code).toBe('staff.status.final');
    expect(isProblem(transition('SEPARATED', 'IN_SERVICE', { final: true, correction: true }))).toBe(false);
  });

  it('a change within IN_SERVICE does nothing more; within SEPARATED it needs step-up', () => {
    expect(effects('IN_SERVICE', 'IN_SERVICE')).toMatchObject({ stepUp: false, placeHold: null });
    expect(effects('SEPARATED', 'SEPARATED')).toMatchObject({ stepUp: true, placeHold: null });
  });
});

describe('Q5: account holds', () => {
  it('the first hold records the status before it; a later one inherits it', () => {
    expect(restoreToFor([], 'LOCKED')).toBe('LOCKED');
    const open: OpenHold[] = [{ reason: 'ADMINISTRATIVE', restoreTo: 'ACTIVE' }];
    expect(restoreToFor(open, 'DISABLED')).toBe('ACTIVE');
  });

  it('a LOCKED account comes back LOCKED; any remaining hold keeps it DISABLED', () => {
    expect(statusAfterLift([], 'LOCKED')).toBe('LOCKED');
    expect(statusAfterLift([], 'PENDING_ACTIVATION')).toBe('PENDING_ACTIVATION');
    expect(statusAfterLift([{ reason: 'ADMINISTRATIVE', restoreTo: 'ACTIVE' }], 'ACTIVE')).toBe('DISABLED');
  });
});

const office = (over: Partial<OfficeRef> = {}): OfficeRef => ({ scope: 'UNIT', onProgramme: false, singleHolder: true, status: 'ACTIVE', unitTypeIds: ['dept'], ...over });
const appt = (id: string, startsOn: string, endsOn: string | null, over: Partial<AppointmentRef> = {}): AppointmentRef => ({
  id,
  startsOn,
  endsOn,
  endedAt: null,
  acting: false,
  coversAppointmentId: null,
  cancelled: false,
  ...over,
});
const base = {
  office: office(),
  unit: { typeId: 'dept', state: 'ACTIVE' as const },
  programme: null,
  staffClass: 'IN_SERVICE' as const,
  self: false,
  today: '2026-12-04',
  others: [] as AppointmentRef[],
  covered: null,
};

describe('Q11, Q12: appointments', () => {
  it('an ordinary appointment is allowed; its own rules refuse the rest', () => {
    const input = { startsOn: '2026-12-01', endsOn: null, acting: false, coversAppointmentId: null };
    expect(appointmentProblem({ ...base, input })).toBeNull();
    expect(appointmentProblem({ ...base, input, self: true })?.code).toBe('staff.appointment.self');
    expect(appointmentProblem({ ...base, input, staffClass: 'SEPARATED' })?.code).toBe('staff.appointment.separated');
    expect(appointmentProblem({ ...base, input, unit: { typeId: 'faculty', state: 'ACTIVE' } })?.code).toBe('staff.appointment.unit_type');
    expect(appointmentProblem({ ...base, input, unit: { typeId: null, state: 'ACTIVE' } })?.code).toBe('staff.appointment.unit_type');
    expect(appointmentProblem({ ...base, input, unit: { typeId: 'dept', state: 'INACTIVE' } })?.code).toBe('staff.appointment.unit_inactive');
    expect(appointmentProblem({ ...base, input, office: office({ status: 'ARCHIVED' }) })?.code).toBe('staff.appointment.office_archived');
    expect(appointmentProblem({ ...base, input: { ...input, startsOn: addDays('2026-12-04', 367) } })?.code).toBe('staff.appointment.too_far');
    expect(appointmentProblem({ ...base, input: { ...input, endsOn: '2026-11-30' } })?.code).toBe('staff.appointment.ends_before_start');
  });

  it('a single-holder office has one substantive holder; a multi-holder office several', () => {
    const input = { startsOn: '2026-12-01', endsOn: null, acting: false, coversAppointmentId: null };
    const others = [appt('a', '2025-08-01', '2027-07-31')];
    expect(appointmentProblem({ ...base, input, others })?.code).toBe('staff.appointment.office_held');
    expect(appointmentProblem({ ...base, input, others, office: office({ singleHolder: false }) })).toBeNull();
    // One ended the day before is no clash; one cancelled is none either.
    expect(appointmentProblem({ ...base, input, others: [appt('a', '2025-08-01', '2026-11-30')] })).toBeNull();
    expect(appointmentProblem({ ...base, input, others: [appt('a', '2025-08-01', null, { cancelled: true })] })).toBeNull();
  });

  it('an acting cover needs its holder AWAY or SUSPENDED on its start, and one cover at a time', () => {
    const sub = appt('s', '2025-08-01', '2027-07-31');
    const input = { startsOn: '2026-12-01', endsOn: '2026-12-31', acting: true, coversAppointmentId: 's' };
    expect(appointmentProblem({ ...base, input, others: [sub], covered: { appointment: sub, holderClassAtStart: 'AWAY' } })).toBeNull();
    expect(appointmentProblem({ ...base, input, others: [sub], covered: { appointment: sub, holderClassAtStart: 'SUSPENDED' } })).toBeNull();
    expect(appointmentProblem({ ...base, input, others: [sub], covered: { appointment: sub, holderClassAtStart: 'IN_SERVICE' } })?.code).toBe('staff.appointment.cover_not_away');
    const taken = appt('x', '2026-11-15', '2026-12-10', { acting: true, coversAppointmentId: 's' });
    expect(appointmentProblem({ ...base, input, others: [sub, taken], covered: { appointment: sub, holderClassAtStart: 'AWAY' } })?.code).toBe('staff.appointment.cover_taken');
    expect(appointmentProblem({ ...base, input, others: [sub], covered: null })?.code).toBe('staff.appointment.cover_unknown');
  });

  it('acting in a vacancy needs no substantive holder, and one acting holder at a time', () => {
    const input = { startsOn: '2026-12-01', endsOn: null, acting: true, coversAppointmentId: null };
    expect(appointmentProblem({ ...base, input })).toBeNull();
    expect(appointmentProblem({ ...base, input, others: [appt('s', '2025-08-01', null)] })?.code).toBe('staff.appointment.not_vacant');
    expect(appointmentProblem({ ...base, input, others: [appt('v', '2026-11-01', null, { acting: true })] })?.code).toBe('staff.appointment.acting_held');
  });
});

describe('Q13: grant periods', () => {
  it('run from the start day’s first Lagos moment to the moment after the end day', () => {
    const p = periodOf({ startsOn: '2026-12-01', endsOn: '2026-12-31' });
    expect(p.from.toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(p.to?.toISOString()).toBe('2026-12-31T23:00:00.000Z');
    expect(lagosDayStart('2027-01-01').toISOString()).toBe('2026-12-31T23:00:00.000Z');
  });

  it('an end "now" ends the period at that moment', () => {
    const now = new Date('2026-12-04T10:15:00Z');
    expect(periodOf({ startsOn: '2026-12-01', endsOn: null, endedAt: now }).to).toEqual(now);
    expect(periodOf({ startsOn: '2026-12-01', endsOn: '2026-12-31', endedAt: now }).to).toEqual(now);
    expect(periodOf({ startsOn: '2026-12-01', endsOn: '2026-12-02', endedAt: now }).to?.toISOString()).toBe('2026-12-02T23:00:00.000Z');
  });

  it('a cover’s days are taken out of the substantive grant; only one counts on any day', () => {
    const periods = grantPeriods({ startsOn: '2026-08-01', endsOn: null }, [{ startsOn: '2026-12-01', endsOn: '2026-12-31' }]);
    expect(periods.map((x) => [x.from.toISOString(), x.to?.toISOString() ?? null])).toEqual([
      ['2026-07-31T23:00:00.000Z', '2026-11-30T23:00:00.000Z'],
      ['2026-12-31T23:00:00.000Z', null],
    ]);
  });

  it('an open cover takes the rest; a cover outside changes nothing', () => {
    expect(grantPeriods({ startsOn: '2026-08-01', endsOn: '2027-07-31' }, [{ startsOn: '2026-12-01', endsOn: null }])).toHaveLength(1);
    expect(grantPeriods({ startsOn: '2026-08-01', endsOn: '2026-09-30' }, [{ startsOn: '2026-12-01', endsOn: null }])).toHaveLength(1);
    expect(grantPeriods({ startsOn: '2026-12-01', endsOn: '2026-12-31' }, [{ startsOn: '2026-11-01', endsOn: null }])).toHaveLength(0);
  });
});

describe('Q12: acting authority never outlives its reason', () => {
  const cover = appt('c', '2026-12-01', '2027-01-31', { acting: true, coversAppointmentId: 's' });
  const vacancy = appt('v', '2026-11-01', null, { acting: true });

  it('the holder’s return ends the cover the day before', () => {
    expect(coversToEnd({ kind: 'holder_returned', coveredIds: ['s'], returnOn: '2026-12-20' }, [cover, vacancy])).toEqual([
      { id: 'c', lastDay: '2026-12-19', endedAt: null, reason: 'covered_holder_returned' },
    ]);
  });

  it('the covered appointment’s end ends the cover with it, now or on a day', () => {
    const now = new Date('2026-12-04T10:00:00Z');
    expect(coversToEnd({ kind: 'appointment_ended', coveredId: 's', lastDay: '2026-12-04', endedAt: now }, [cover])).toEqual([
      { id: 'c', lastDay: '2026-12-04', endedAt: now, reason: 'covered_appointment_ended' },
    ]);
  });

  it('a substantive appointment filling a vacancy ends the acting one the day before', () => {
    expect(coversToEnd({ kind: 'vacancy_filled', startsOn: '2027-01-01' }, [cover, vacancy])).toEqual([
      { id: 'v', lastDay: '2026-12-31', endedAt: null, reason: 'vacancy_filled' },
    ]);
  });

  it('a cover already ending sooner is left alone', () => {
    expect(coversToEnd({ kind: 'holder_returned', coveredIds: ['s'], returnOn: '2027-03-01' }, [cover])).toEqual([]);
  });
});

// The seeded rules (contracts' SYSTEM_ROLE_GRANT_RULES) for the roles these tests use.
const RULES: Record<string, { grantableAt: GrantScope[]; directGrant: boolean; unitKinds: UnitKindKey[] }> = {
  DEAN: { grantableAt: ['ORG_UNIT'], directGrant: false, unitKinds: [] },
  HOD: { grantableAt: ['ORG_UNIT'], directGrant: false, unitKinds: [] },
  PROGRAMME_COORDINATOR: { grantableAt: ['PROGRAMME'], directGrant: false, unitKinds: [] },
  LECTURER: { grantableAt: ['ORG_UNIT'], directGrant: true, unitKinds: ['ACADEMIC', 'RESEARCH'] },
  LEVEL_ADVISER: { grantableAt: ['ORG_UNIT'], directGrant: true, unitKinds: ['ACADEMIC', 'RESEARCH'] },
};
const role = (key: string, over: Partial<RoleRef> = {}): RoleRef => ({
  key,
  ...(RULES[key] ?? { grantableAt: ['INSTITUTION'], directGrant: true, unitKinds: [] }),
  permissions: [],
  ...over,
});

describe('spec 0047 Q26: an office held on a programme', () => {
  const coordinator = office({ onProgramme: true, unitTypeIds: [] });
  const input = { startsOn: '2026-12-10', endsOn: null, acting: false, coversAppointmentId: null };
  const on = { ...base, input, office: coordinator, unit: null, programme: { status: 'ACTIVE' as const } };

  it('is held on a programme that isn’t closed, never in a unit; no other office is', () => {
    expect(appointmentProblem(on)).toBeNull();
    expect(appointmentProblem({ ...on, programme: { status: 'PLANNED' } })).toBeNull();
    expect(appointmentProblem({ ...on, programme: { status: 'CLOSED' } })?.code).toBe('staff.appointment.programme_closed');
    expect(appointmentProblem({ ...on, programme: null })?.code).toBe('staff.appointment.programme_required');
    expect(appointmentProblem({ ...on, unit: base.unit })?.code).toBe('staff.appointment.programme_not_unit');
    expect(appointmentProblem({ ...base, input, programme: { status: 'ACTIVE' } })?.code).toBe('staff.appointment.no_programme');
  });

  it('has one holder at a time, as any single-holder office', () => {
    expect(appointmentProblem({ ...on, others: [appt('a', '2026-01-01', null)] })?.code).toBe('staff.appointment.office_held');
  });
});

describe('Q14 to Q16: grants', () => {
  it('no office grants the power to grant, or a role outside its scope', () => {
    expect(officeRoleProblem('INSTITUTION', role('INSTITUTION_ADMIN', { permissions: ['identity.role.assign'] }))?.code).toBe('staff.office.role_grants_grants');
    expect(officeRoleProblem('UNIT', role('REGISTRAR'))?.code).toBe('staff.office.role_scope');
    expect(officeRoleProblem('INSTITUTION', role('HOD'))?.code).toBe('staff.office.role_scope');
    expect(officeRoleProblem('UNIT', role('HOD'))).toBeNull();
    expect(officeRoleProblem('INSTITUTION', role('MANAGEMENT_VIEWER'))).toBeNull();
    expect(officeRoleProblem('PROGRAMME', role('PROGRAMME_COORDINATOR'))).toBeNull();
    expect(officeRoleProblem('PROGRAMME', role('HOD'))?.code).toBe('staff.office.role_scope');
    expect(officeRoleProblem('UNIT', role('PROGRAMME_COORDINATOR'))?.code).toBe('staff.office.role_scope');
  });

  const unit = { id: 'csc', isRoot: false, kind: 'ACADEMIC' as const };
  const ok = { self: false, scope: 'ORG_UNIT' as const, unit, personUnitIds: ['csc'] };

  it('a Lecturer is granted on their own academic unit only', () => {
    expect(directGrantProblem({ ...ok, role: role('LECTURER') })).toBeNull();
    expect(directGrantProblem({ ...ok, role: role('LECTURER'), personUnitIds: ['mth'] })?.code).toBe('staff.grant.not_their_unit');
    expect(directGrantProblem({ ...ok, role: role('LECTURER'), unit: { ...unit, isRoot: true } })?.code).toBe('staff.grant.root');
    expect(directGrantProblem({ ...ok, role: role('LECTURER'), unit: { ...unit, kind: 'ADMINISTRATIVE' } })?.code).toBe('staff.grant.unit_kind');
    expect(directGrantProblem({ ...ok, role: role('LECTURER'), scope: 'INSTITUTION', unit: null })?.code).toBe('staff.grant.scope');
  });

  it('Dean and HOD come only through an appointment; nobody grants themselves; students aren’t staff roles', () => {
    expect(directGrantProblem({ ...ok, role: role('DEAN') })?.code).toBe('staff.grant.office_only');
    expect(directGrantProblem({ ...ok, role: role('HOD') })?.code).toBe('staff.grant.office_only');
    expect(directGrantProblem({ ...ok, role: role('LECTURER'), self: true })?.code).toBe('staff.grant.self');
    expect(directGrantProblem({ ...ok, scope: 'INSTITUTION', unit: null, role: role('STUDENT') })?.code).toBe('staff.grant.not_staff_role');
  });

  it('PROGRAMME joins a role’s list as data', () => {
    expect(role('LEVEL_ADVISER', { grantableAt: ['ORG_UNIT', 'PROGRAMME'] }).grantableAt).toContain('PROGRAMME');
  });
});

describe('the defaults, by key', () => {
  it('a college of education’s Provost is the head of the institution; a university college’s Provost a Dean', () => {
    expect(OFFICE_DEFAULTS.institution_head?.role).toBe('MANAGEMENT_VIEWER');
    expect(OFFICE_DEFAULTS.deputy_institution_head?.role).toBe('MANAGEMENT_VIEWER');
    for (const k of ['college_provost', 'dean']) expect(OFFICE_DEFAULTS[k]?.role).toBe('DEAN');
    // The Provost's authority is their college's: the office is held only in a unit of type `college`.
    expect(OFFICE_DEFAULTS.college_provost?.unitTypes).toEqual(['college']);
    expect(officeDefaultsFor('unknown_office')).toEqual({ singleHolder: false, unitTypes: [], role: null });
  });

  it('[D1, D5] deputies and Examination Officers hold their office in a unit and no standing role', () => {
    for (const k of ['deputy_dean', 'deputy_department_head', 'examination_officer']) {
      expect(OFFICE_DEFAULTS[k], k).toMatchObject({ role: null, singleHolder: false });
      expect(OFFICE_DEFAULTS[k]?.unitTypes.length, k).toBeGreaterThan(0);
    }
    expect(OFFICE_DEFAULTS.department_head?.role).toBe('HOD');
    expect(OFFICE_DEFAULTS.examination_officer?.unitTypes).toEqual(['department', 'academic_unit']);
  });

  it('every office default’s role fits its scope', () => {
    for (const [key, d] of Object.entries(OFFICE_DEFAULTS)) {
      if (d.role === null) continue;
      expect(officeRoleProblem(d.unitTypes.length > 0 ? 'UNIT' : 'INSTITUTION', role(d.role)), key).toBeNull();
    }
  });

  it('statuses have classes; an unknown one is in service', () => {
    expect(STATUS_CLASS_BY_KEY.on_suspension).toBe('SUSPENDED');
    // [D3] Pre-retirement leave is still in service; Retired is not. `@2`'s name for it keeps its class.
    expect(STATUS_CLASS_BY_KEY.pre_retirement_leave).toBe('AWAY');
    expect(STATUS_CLASS_BY_KEY.on_retirement).toBe('AWAY');
    expect(STATUS_CLASS_BY_KEY.retired).toBe('SEPARATED');
    expect(statusClassFor('something_new')).toBe('IN_SERVICE');
  });
});

describe('Q7, Q8: the profile', () => {
  it('a staff number is normalised and checked', () => {
    expect(normaliseStaffNumber(' pu/ac/ 0001 ')).toBe('PU/AC/0001');
    expect(staffNumberProblem('PU/AC/0001')).toBeNull();
    expect(staffNumberProblem('A')?.code).toBe('staff.number_invalid');
    expect(staffNumberProblem('/AC1')?.code).toBe('staff.number_invalid');
    expect(staffNumberProblem('A'.repeat(31))?.code).toBe('staff.number_invalid');
  });

  it('the owner’s example: a rank recorded on 10 December, effective 1 December, with another effective 5 December', () => {
    const changes: FieldChange[] = [
      { field: 'rank', after: 'lecturer_ii', effectiveOn: '2024-01-01', seq: 1 },
      { field: 'rank', after: 'senior_lecturer', effectiveOn: '2026-12-05', seq: 2 },
      { field: 'rank', after: 'lecturer_i', effectiveOn: '2026-12-01', seq: 3 },
    ];
    expect(valueAsAt(changes, 'rank', '2026-11-30')).toBe('lecturer_ii');
    expect(valueAsAt(changes, 'rank', '2026-12-03')).toBe('lecturer_i');
    expect(valueAsAt(changes, 'rank', '2026-12-06')).toBe('senior_lecturer');
    expect(valueAsAt(changes, 'rank', '2026-12-10')).toBe('senior_lecturer');
    expect(valueAsAt(changes, 'rank', '2023-12-31')).toBeUndefined();
  });

  it('two changes effective the same day: the later recorded wins', () => {
    const changes: FieldChange[] = [
      { field: 'grade', after: 'a', effectiveOn: '2026-12-01', seq: 5 },
      { field: 'grade', after: 'b', effectiveOn: '2026-12-01', seq: 9 },
    ];
    expect(valueAsAt(changes, 'grade', '2026-12-01')).toBe('b');
  });

  it('an effective date is a real day, today or earlier', () => {
    expect(staffEffectiveDateProblem('2026-12-04', '2026-12-04')).toBeNull();
    expect(staffEffectiveDateProblem('2026-12-05', '2026-12-04')?.code).toBe('staff.effective_date_future');
    expect(staffEffectiveDateProblem('2026-02-30', '2026-12-04')?.code).toBe('staff.effective_date_invalid');
  });
});

describe('Q13: grant rows change by revocation and addition, never by rewriting', () => {
  const d = (s: string) => new Date(s);
  const now = d('2026-12-04T10:00:00Z');

  it('an extension keeps the row and adds one from the old end to the new', () => {
    const rows = [{ id: 'r1', ...periodOf({ startsOn: '2026-08-01', endsOn: '2026-12-31' }) }];
    const r = reconcileGrants(rows, [periodOf({ startsOn: '2026-08-01', endsOn: '2027-07-31' })], now);
    expect(r.revoke).toEqual([]);
    expect(r.add.map((p) => [p.from.toISOString(), p.to?.toISOString()])).toEqual([['2026-12-31T23:00:00.000Z', '2027-07-31T23:00:00.000Z']]);
  });

  it('a future cover revokes the running row now and adds the pieces either side of the cover', () => {
    const rows = [{ id: 'r1', ...periodOf({ startsOn: '2026-08-01', endsOn: null }) }];
    const periods = grantPeriods({ startsOn: '2026-08-01', endsOn: null }, [{ startsOn: '2027-01-01', endsOn: '2027-01-31' }]);
    const r = reconcileGrants(rows, periods, now);
    expect(r.revoke).toEqual(['r1']);
    expect(r.add.map((p) => [p.from.toISOString(), p.to?.toISOString() ?? null])).toEqual([
      ['2026-12-04T10:00:00.000Z', '2026-12-31T23:00:00.000Z'],
      ['2027-01-31T23:00:00.000Z', null],
    ]);
  });

  it('a back-dated end revokes from the effective moment and adds nothing', () => {
    const rows = [{ id: 'r1', ...periodOf({ startsOn: '2026-08-01', endsOn: null }) }];
    const cut = lagosDayStart('2026-12-02');
    const r = reconcileGrants(rows, [periodOf({ startsOn: '2026-08-01', endsOn: '2026-12-01' })], cut);
    expect(r).toEqual({ revoke: ['r1'], add: [] });
  });

  it('a row already over is left alone; a cancelled future appointment’s row is revoked', () => {
    const past = { id: 'p', ...periodOf({ startsOn: '2025-01-01', endsOn: '2025-12-31' }) };
    const future = { id: 'f', ...periodOf({ startsOn: '2027-01-01', endsOn: null }) };
    expect(reconcileGrants([past, future], [], now)).toEqual({ revoke: ['f'], add: [] });
  });

  it('nothing changes when nothing does', () => {
    const p = periodOf({ startsOn: '2026-08-01', endsOn: null });
    expect(reconcileGrants([{ id: 'r1', ...p }], [p], now)).toEqual({ revoke: [], add: [] });
  });
});
