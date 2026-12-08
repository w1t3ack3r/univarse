import { describe, expect, it } from 'vitest';
import { PROFILES } from '../platform/profiles.js';
import { staffProjection } from './projection.js';

describe('Q2: the staff projection, with the defaults by key', () => {
  it('projects the Programme Coordinator on a programme, and no level office (spec 0047 Q26)', () => {
    for (const p of Object.values(PROFILES)) {
      const offices = staffProjection(p).offices;
      const keys = offices.map((o) => o.key);
      // Stored as a unit office of no unit type, so no existing enum gains a value.
      expect(offices.filter((o) => o.onProgramme)).toEqual([
        { key: 'programme_coordinator', name: 'Programme Coordinator', scope: 'UNIT', onProgramme: true, singleHolder: true, unitTypes: [], role: 'PROGRAMME_COORDINATOR' },
      ]);
      expect(keys).not.toContain('level_coordinator');
      expect(keys).not.toContain('course_adviser');
      expect(keys).toContain('department_head');
    }
  });

  it('a college of education’s Provost heads the institution; a university college’s Provost has a Dean’s role', () => {
    const coe = staffProjection(PROFILES['college-of-education']).offices;
    expect(coe.find((o) => o.key === 'institution_head')).toMatchObject({ name: 'Provost', scope: 'INSTITUTION', role: 'MANAGEMENT_VIEWER', singleHolder: true });
    const uni = staffProjection(PROFILES.university).offices;
    expect(uni.find((o) => o.key === 'college_provost')).toMatchObject({ name: 'Provost', scope: 'UNIT', role: 'DEAN', unitTypes: ['college'] });
    expect(uni.find((o) => o.key === 'dean')?.role).toBe('DEAN');
    for (const k of ['deputy_dean', 'deputy_department_head']) expect(uni.find((o) => o.key === k), k).toMatchObject({ role: null }); // D1
  });

  it('statuses carry their class and finality; ranks their other titles', () => {
    const p = staffProjection(PROFILES.university);
    expect(p.employmentStatuses.find((s) => s.key === 'deceased')).toMatchObject({ statusClass: 'SEPARATED', isFinal: true });
    expect(p.employmentStatuses.find((s) => s.key === 'on_suspension')).toMatchObject({ statusClass: 'SUSPENDED', isFinal: false });
    expect(p.cadres.flatMap((c) => c.ranks).some((r) => r.otherTitles.length > 0)).toBe(true);
    expect(p.governanceBodies.find((b) => b.key === 'unit_board')).toMatchObject({ scope: 'UNIT', kind: 'ACADEMIC' });
  });
});
