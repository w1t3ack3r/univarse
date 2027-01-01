import { describe, expect, it } from 'vitest';
import { planTrainingStaff, type TrainingStaffPlan } from './training-staff.js';

const STRUCTURE = {
  units: [
    { id: 'root', name: 'Uni', parentId: null, typeId: null, academic: false },
    { id: 'fac', name: 'Faculty of Science', parentId: 'root', typeId: 'faculty', academic: true },
    { id: 'phy', name: 'Physics', parentId: 'fac', typeId: 'department', academic: true },
    { id: 'che', name: 'Chemistry', parentId: 'fac', typeId: 'department', academic: true },
    { id: 'lib', name: 'Library', parentId: 'root', typeId: 'office', academic: false },
  ],
  offices: [
    { id: 'registrar', scope: 'INSTITUTION' as const, onProgramme: false, unitTypeIds: [] },
    { id: 'dean', scope: 'UNIT' as const, onProgramme: false, unitTypeIds: ['faculty'] },
    { id: 'hod', scope: 'UNIT' as const, onProgramme: false, unitTypeIds: ['department'] },
    { id: 'coordinator', scope: 'UNIT' as const, onProgramme: true, unitTypeIds: [] },
  ],
  bodies: [
    { id: 'senate', scope: 'INSTITUTION' as const },
    { id: 'board', scope: 'UNIT' as const },
  ],
  programmes: [
    { id: 'bsc-phy', name: 'Physics', ownerId: 'phy' },
    { id: 'bsc-geo', name: 'Geophysics', ownerId: 'phy' },
  ],
};
const seats = (p: TrainingStaffPlan) => p.appointments.map((a) => `${a.officeId}@${a.unitId ?? a.programmeId ?? 'institution'}`).sort();

describe('spec 0051 Q11: the made-up staff', () => {
  const plan = planTrainingStaff(STRUCTURE);

  it('fills every office, at every place it’s held, once', () => {
    expect(seats(plan)).toEqual(['coordinator@bsc-geo', 'coordinator@bsc-phy', 'dean@fac', 'hod@che', 'hod@phy', 'registrar@institution']);
  });

  it('gives every committee a chair, a secretary and members, a unit’s board at the unit above departments', () => {
    const at = (body: string, unit: string | null) => plan.memberships.filter((m) => m.bodyId === body && m.unitId === unit).map((m) => m.position);
    expect(at('senate', null)).toEqual(['CHAIR', 'SECRETARY', 'MEMBER', 'MEMBER', 'MEMBER']);
    expect(at('board', 'fac')).toEqual(['CHAIR', 'SECRETARY', 'MEMBER', 'MEMBER', 'MEMBER']);
    expect(plan.memberships.every((m) => m.unitId === null || m.unitId === 'fac')).toBe(true);
    // Nobody sits twice on one committee.
    const places = plan.memberships.map((m) => `${m.bodyId}:${String(m.person)}`);
    expect(new Set(places).size).toBe(places.length);
  });

  it('puts a few people in each unit, and a deciding seat never falls to somebody with another', () => {
    for (const [unit, least] of [['root', 4], ['fac', 3], ['phy', 3], ['che', 3], ['lib', 2]] as const) expect([unit, plan.people.filter((p) => p.unitId === unit).length >= least]).toEqual([unit, true]);
    const deciding = [...plan.appointments.filter((a) => a.programmeId === null).map((a) => a.person), ...plan.memberships.filter((m) => m.position !== 'MEMBER').map((m) => m.person)];
    expect(new Set(deciding).size).toBe(deciding.length);
    // The Registry's first two hold nothing: one submits, the other records.
    expect(deciding.filter((p) => p < 2)).toEqual([]);
    // A department's two programmes go to two of its own.
    const coordinators = plan.appointments.filter((a) => a.officeId === 'coordinator').map((a) => a.person);
    expect(new Set(coordinators).size).toBe(2);
    expect(coordinators.map((c) => plan.people[c]?.unitId)).toEqual(['phy', 'phy']);
  });

  it('numbers them TRN…, at addresses that can’t exist, and comes out the same each time', () => {
    for (const [i, p] of plan.people.entries()) {
      expect(p.number).toBe(`TRN${String(i + 1).padStart(4, '0')}`);
      expect(p.email).toMatch(/^trn\d{4}@training\.invalid$/);
      expect(p.firstName && p.surname).toBeTruthy();
    }
    expect(planTrainingStaff({ ...STRUCTURE, units: [...STRUCTURE.units].reverse(), programmes: [...STRUCTURE.programmes].reverse() })).toEqual(plan);
  });

  it('has nobody with another’s full name among 800', () => {
    const big = planTrainingStaff({ ...STRUCTURE, units: [...STRUCTURE.units, ...Array.from({ length: 270 }, (_, i) => ({ id: `d${String(i)}`, name: `Department ${String(i)}`, parentId: 'fac', typeId: 'section', academic: true }))] });
    const names = big.people.slice(0, 800).map((p) => `${p.firstName} ${p.surname}`);
    expect([names.length, new Set(names).size]).toEqual([800, 800]);
  });

  it('refuses a structure without the institution', () => {
    expect(() => planTrainingStaff({ ...STRUCTURE, units: [] })).toThrow();
  });
});
