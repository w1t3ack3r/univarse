import { describe, expect, it } from 'vitest';
import { PROFILES, type QualificationFamily } from '../platform/profiles.js';
import { accreditationProblem, isCurrent, standingOn, type AccreditationRef } from './accreditation.js';
import { COURSE_TAG_DEFAULTS, courseLevelKey, ENTRY_MODE_DEFAULTS, FAMILY_KEYS } from './defaults.js';
import {
  activationProblem,
  combinationLabel,
  durationProblem,
  entryModeFamiliesProblem,
  entryRoutesProblem,
  isSessionName,
  levelsNeeded,
  normaliseProgrammeCode,
  optionIdentity,
  optionProblem,
  ownerProblem,
  participantsProblem,
  PROGRAMME_STATUSES,
  programmeCodeProblem,
  progressionProblem,
  statusMoveProblem,
  suggestedMaximum,
  suggestedRouteDuration,
  suggestProgrammeCode,
  type EntryModeRef,
} from './programme.js';
import { catalogueProjection } from './projection.js';

const code = (p: { code: string } | null) => p?.code ?? null;

describe('Q3, Q4: the lists an institution starts with', () => {
  const uni = catalogueProjection(PROFILES.university);
  const poly = catalogueProjection(PROFILES.polytechnic);
  const coe = catalogueProjection(PROFILES['college-of-education']);

  it('every family has at least one entry mode, and no seeded mode breaks its own rule', () => {
    for (const f of FAMILY_KEYS) expect(ENTRY_MODE_DEFAULTS.some((m) => m.families.includes(f)), f).toBe(true);
    for (const m of ENTRY_MODE_DEFAULTS) expect(entryModeFamiliesProblem(m.key, m.families), m.key).toBeNull();
  });

  it('gives each type the modes of the families it has, offered or not', () => {
    expect(uni.entryModes.map((m) => m.key)).toEqual(['utme', 'direct_entry', 'transfer', 'postgraduate', 'direct_application']);
    expect(poly.entryModes.map((m) => m.key)).toEqual(['utme', 'hnd_admission', 'transfer', 'direct_application']);
    // A college's degrees are off, and their Direct Entry is already there for the day they're turned on.
    expect(coe.qualifications.find((q) => q.family === 'bachelor')?.offered).toBe(false);
    expect(coe.entryModes.map((m) => m.key)).toEqual(['utme', 'direct_entry', 'transfer', 'postgraduate', 'direct_application']);
  });

  it('takes course levels from undergraduate, ND, HND, NID and NCE labels, and adds the postgraduate ones', () => {
    expect(uni.courseLevels.map((l) => l.name)).toEqual(['100 Level', '200 Level', '300 Level', '400 Level', '500 Level', '600 Level', '700 Level', '800 Level', '900 Level']);
    expect(poly.courseLevels.map((l) => l.name)).toEqual(['ND1', 'ND2', 'HND1', 'HND2', 'NID1', 'NID2']);
    expect(coe.courseLevels.map((l) => l.name)).toEqual(['NCE 100 Level', 'NCE 200 Level', 'NCE 300 Level', '100 Level', '200 Level', '300 Level', '400 Level', '700 Level']);
  });

  it('gives every list unique keys and names that the tables accept', () => {
    for (const p of [uni, poly, coe]) {
      for (const list of [p.qualifications, p.entryModes, p.courseLevels, p.courseTags]) {
        expect(new Set(list.map((x) => x.key)).size).toBe(list.length);
        expect(new Set(list.map((x) => x.name.toLowerCase())).size).toBe(list.length);
        for (const x of list) expect(x.key).toMatch(/^[a-z][a-z0-9_]{1,39}$/);
      }
      expect(new Set(p.qualifications.map((q) => q.abbreviation.toLowerCase())).size).toBe(p.qualifications.length);
    }
    expect(courseLevelKey('NCE 100 Level')).toBe('level_nce_100_level');
  });

  it('no tag says core, elective or required (Q16)', () => {
    for (const t of COURSE_TAG_DEFAULTS) expect(`${t.key} ${t.name}`).not.toMatch(/core|elective|required|compulsory/i);
  });
});

describe('Q6: the code', () => {
  it('takes 2 to 20 letters, digits and joining hyphens', () => {
    expect(normaliseProgrammeCode('  bsc-csc ')).toBe('BSC-CSC');
    expect(normaliseProgrammeCode('   ')).toBeNull();
    for (const ok of ['CS', 'BSC-CSC', 'ND-COM-2', 'A'.repeat(20)]) expect(programmeCodeProblem(ok), ok).toBeNull();
    for (const bad of ['A', 'A'.repeat(21), '-CSC', 'CSC-', 'A--B', 'B.SC', 'CSC 1', 'bsc']) expect(code(programmeCodeProblem(bad)), bad).toBe('catalogue.programme.code_invalid');
  });

  it('suggests one from the award and the owner’s code', () => {
    expect(suggestProgrammeCode('B.Sc.', 'CSC')).toBe('BSC-CSC');
    expect(suggestProgrammeCode('B.Sc.(Ed.)', 'MTH')).toBe('BSCED-MTH');
    expect(suggestProgrammeCode('B.Sc.', null)).toBeNull();
    expect(suggestProgrammeCode('A very long award name', 'ENGINEERING')).toBeNull();
  });
});

describe('Q8: durations', () => {
  it('needs one level for each year or part of one, and suggests 1.5 times the normal as the maximum', () => {
    expect([1, 2, 3, 8, 12].map(levelsNeeded)).toEqual([1, 1, 2, 4, 6]);
    expect([3, 4, 8, 10].map(suggestedMaximum)).toEqual([5, 6, 12, 15]);
  });

  it('refuses a part semester, a wrong order, and more levels than the qualification has', () => {
    expect(durationProblem({ normal: 8, minimum: 6, maximum: 12 }, 6)).toBeNull();
    expect(durationProblem({ normal: 3, minimum: 3, maximum: 5 }, 2)).toBeNull();
    expect(code(durationProblem({ normal: 7.5, minimum: 6, maximum: 12 }, 6))).toBe('catalogue.programme.duration_invalid');
    expect(code(durationProblem({ normal: 8, minimum: 0, maximum: 12 }, 6))).toBe('catalogue.programme.duration_invalid');
    expect(code(durationProblem({ normal: 8, minimum: 6, maximum: 31 }, 6))).toBe('catalogue.programme.duration_invalid');
    expect(code(durationProblem({ normal: 8, minimum: 9, maximum: 12 }, 6))).toBe('catalogue.programme.duration_order');
    expect(code(durationProblem({ normal: 8, minimum: 6, maximum: 7 }, 6))).toBe('catalogue.programme.duration_order');
    const p = durationProblem({ normal: 5, minimum: 4, maximum: 8 }, 2);
    expect(code(p)).toBe('catalogue.programme.too_few_levels');
    expect(p?.message).toContain('3 levels');
  });
});

describe('Q4, Q9: entry routes', () => {
  const mode = (id: string, families: string[], status: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE'): [string, EntryModeRef] => [id, { id, name: id, families, status }];
  const modes = new Map([mode('utme', ['bachelor', 'nd', 'nce']), mode('de', ['bachelor']), mode('hnd', ['hnd']), mode('old', ['bachelor'], 'ARCHIVED')]);
  const base = { modes, kept: new Set<string>(), family: 'bachelor' as QualificationFamily, normal: 8, status: 'PLANNED' as const };
  const route = (entryModeId: string, entryLevel = 1, durationSemesters = 8) => ({ entryModeId, entryLevel, durationSemesters });

  it('suggests what is left from the level entered', () => {
    expect(suggestedRouteDuration(8, 1)).toBe(8);
    expect(suggestedRouteDuration(8, 2)).toBe(6);
    expect(suggestedRouteDuration(3, 2)).toBe(1);
  });

  it('accepts a mode at two levels, and refuses each wrong route', () => {
    expect(entryRoutesProblem({ ...base, routes: [route('utme'), route('de', 2, 6), route('de', 3, 4)] })).toBeNull();
    expect(code(entryRoutesProblem({ ...base, routes: [route('none')] }))).toBe('catalogue.programme.entry_mode_unknown');
    expect(code(entryRoutesProblem({ ...base, routes: [route('hnd')] }))).toBe('catalogue.programme.entry_mode_family');
    expect(code(entryRoutesProblem({ ...base, routes: [route('utme', 5, 2)] }))).toBe('catalogue.programme.entry_level_invalid');
    expect(code(entryRoutesProblem({ ...base, routes: [route('utme', 0)] }))).toBe('catalogue.programme.entry_level_invalid');
    expect(code(entryRoutesProblem({ ...base, routes: [route('utme', 1, 9)] }))).toBe('catalogue.programme.route_duration_invalid');
    expect(code(entryRoutesProblem({ ...base, routes: [route('utme'), route('utme', 1, 6)] }))).toBe('catalogue.programme.route_repeated');
  });

  it('Direct Entry on an HND is refused, and the two modes never stand in for each other', () => {
    expect(code(entryRoutesProblem({ ...base, family: 'hnd', normal: 4, routes: [route('de', 1, 4)] }))).toBe('catalogue.programme.entry_mode_family');
    expect(entryRoutesProblem({ ...base, family: 'hnd', normal: 4, routes: [route('hnd', 1, 4)] })).toBeNull();
    expect(code(entryModeFamiliesProblem('direct_entry', ['bachelor', 'hnd']))).toBe('catalogue.settings.direct_entry_hnd');
    expect(entryModeFamiliesProblem('direct_entry', ['bachelor', 'nce'])).toBeNull();
    expect(code(entryModeFamiliesProblem('hnd_admission', ['hnd', 'nd']))).toBe('catalogue.settings.hnd_admission_fixed');
    expect(code(entryModeFamiliesProblem('hnd_admission', ['nd']))).toBe('catalogue.settings.hnd_admission_fixed');
    expect(code(entryModeFamiliesProblem('own', []))).toBe('catalogue.settings.families_required');
  });

  it('an archived mode stays where it is and is added nowhere; an active programme keeps a route', () => {
    expect(code(entryRoutesProblem({ ...base, routes: [route('old')] }))).toBe('catalogue.programme.entry_mode_archived');
    expect(entryRoutesProblem({ ...base, routes: [route('old')], kept: new Set(['old']) })).toBeNull();
    expect(code(entryRoutesProblem({ ...base, routes: [], status: 'ACTIVE' }))).toBe('catalogue.programme.needs_route');
    expect(entryRoutesProblem({ ...base, routes: [] })).toBeNull();
  });
});

describe('Q7: owners and participants', () => {
  const unit = (id: string, kind: 'ACADEMIC' | 'ADMINISTRATIVE' | 'RESEARCH' | null = 'ACADEMIC', state: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED' = 'ACTIVE') => ({ id, kind, state });

  it('an active academic or research unit owns a programme; the root and a directorate never do', () => {
    expect(ownerProblem(unit('law'))).toBeNull();
    expect(ownerProblem(unit('institute', 'RESEARCH'))).toBeNull();
    expect(code(ownerProblem(unit('registry', 'ADMINISTRATIVE')))).toBe('catalogue.programme.owner_kind');
    expect(code(ownerProblem(unit('root', null)))).toBe('catalogue.programme.owner_kind');
    expect(code(ownerProblem(unit('old', 'ACADEMIC', 'INACTIVE')))).toBe('catalogue.programme.owner_inactive');
  });

  it('participants are active academic units that aren’t the owner; one made inactive since stays', () => {
    expect(participantsProblem('a', [unit('b'), unit('c')], new Set())).toBeNull();
    expect(code(participantsProblem('a', [unit('a')], new Set()))).toBe('catalogue.programme.participant_is_owner');
    expect(code(participantsProblem('a', [unit('b', 'ADMINISTRATIVE')], new Set()))).toBe('catalogue.programme.participant_kind');
    expect(code(participantsProblem('a', [unit('b', 'ACADEMIC', 'INACTIVE')], new Set()))).toBe('catalogue.programme.participant_inactive');
    expect(participantsProblem('a', [unit('b', 'ACADEMIC', 'INACTIVE')], new Set(['b']))).toBeNull();
  });
});

describe('Q10: statuses', () => {
  const ready = { code: 'BSC-CSC', qualificationOffered: true, owner: { id: 'o', state: 'ACTIVE' as const, kind: 'ACADEMIC' as const }, routes: 1 };

  it('allows exactly the moves the spec lists', () => {
    const allowed = new Set(['PLANNED>ACTIVE', 'PLANNED>CLOSED', 'ACTIVE>PHASING_OUT', 'PHASING_OUT>ACTIVE', 'PHASING_OUT>CLOSED', 'CLOSED>PLANNED']);
    for (const from of PROGRAMME_STATUSES) {
      for (const to of PROGRAMME_STATUSES) {
        const expected = from === to ? 'catalogue.programme.same_status' : allowed.has(`${from}>${to}`) ? null : 'catalogue.programme.status_move';
        expect(code(statusMoveProblem(from, to, ready)), `${from}>${to}`).toBe(expected);
      }
    }
  });

  it('names everything missing before a programme becomes active, and asks for none of it on another move', () => {
    const bare = { code: null, qualificationOffered: false, owner: { id: 'o', state: 'INACTIVE' as const, kind: 'ACADEMIC' as const }, routes: 0 };
    const p = activationProblem(bare);
    expect(code(p)).toBe('catalogue.programme.not_ready');
    expect(p?.message).toBe('To become active, the programme needs a code, a qualification the institution offers, an active academic or research unit as its owner and an entry route.');
    for (const [k, v] of Object.entries(bare)) expect(code(statusMoveProblem('PLANNED', 'ACTIVE', { ...ready, [k]: v })), k).toBe('catalogue.programme.not_ready');
    expect(statusMoveProblem('PLANNED', 'CLOSED', bare)).toBeNull();
  });
});

describe('Q12: options and combinations', () => {
  const o = (x: Partial<{ name: string; firstSubjectId: string; secondSubjectId: string; doubleMajor: boolean }>) => ({ name: null, firstSubjectId: null, secondSubjectId: null, doubleMajor: false, ...x });

  it('an NCE programme takes only combinations, and any other only named options', () => {
    expect(optionProblem('nce', o({ firstSubjectId: 'm', secondSubjectId: 'p' }))).toBeNull();
    expect(optionProblem('nce', o({ firstSubjectId: 'm', doubleMajor: true }))).toBeNull();
    expect(optionProblem('bachelor', o({ name: 'Networking' }))).toBeNull();
    expect(code(optionProblem('nce', o({ name: 'Networking' })))).toBe('catalogue.programme.combination_required');
    expect(code(optionProblem('nce', o({ name: 'Both', firstSubjectId: 'm', secondSubjectId: 'p' })))).toBe('catalogue.programme.combination_required');
    expect(code(optionProblem('nce', o({ firstSubjectId: 'm' })))).toBe('catalogue.programme.combination_shape');
    expect(code(optionProblem('nce', o({ firstSubjectId: 'm', secondSubjectId: 'p', doubleMajor: true })))).toBe('catalogue.programme.combination_shape');
    expect(code(optionProblem('nce', o({ firstSubjectId: 'm', secondSubjectId: 'm' })))).toBe('catalogue.programme.combination_same');
    expect(code(optionProblem('bachelor', o({ firstSubjectId: 'm', secondSubjectId: 'p' })))).toBe('catalogue.programme.option_not_combination');
    expect(code(optionProblem('bachelor', o({})))).toBe('catalogue.programme.option_name_required');
  });

  it('the order of a combination counts', () => {
    const mp = optionIdentity(o({ firstSubjectId: 'm', secondSubjectId: 'p' }));
    const pm = optionIdentity(o({ firstSubjectId: 'p', secondSubjectId: 'm' }));
    const mm = optionIdentity(o({ firstSubjectId: 'm', doubleMajor: true }));
    expect(new Set([mp, pm, mm]).size).toBe(3);
    expect(optionIdentity(o({ name: 'Networking' }))).toBe(optionIdentity(o({ name: 'NETWORKING' })));
    expect(combinationLabel('Mathematics', 'Physics')).toBe('Mathematics/Physics');
    expect(combinationLabel('Mathematics', null)).toBe('Mathematics (Double Major)');
  });
});

describe('Q13, Q21', () => {
  it('only ND leads to HND', () => {
    for (const a of FAMILY_KEYS) {
      for (const b of FAMILY_KEYS) expect(progressionProblem({ id: 'a', family: a }, { id: 'b', family: b }) === null, `${a}>${b}`).toBe(a === 'nd' && b === 'hnd');
    }
  });

  it('a session is two years in a row', () => {
    expect(isSessionName('2025/2026')).toBe(true);
    for (const bad of ['2025/2027', '2026/2025', '2025-2026', '25/26', '2025/2026 ', '0001/0002', '']) expect(isSessionName(bad), bad).toBe(false);
  });
});

describe('Q14: accreditation, worked out for a day', () => {
  const rec = (x: Partial<AccreditationRef> & Pick<AccreditationRef, 'id'>): AccreditationRef => ({ regulator: 'nuc', decision: 'FULL', decidedOn: '2020-03-01', validFrom: null, validTo: null, voided: false, ...x });

  it('none reads None recorded; a record reads its decision through its last day, and Expired the day after', () => {
    expect(standingOn([], 'nuc', '2026-01-01').standing).toBe('NONE_RECORDED');
    const r = [rec({ id: '1', validTo: '2025-12-31' })];
    expect(standingOn(r, 'nuc', '2025-12-31')).toEqual({ standing: 'FULL', recordId: '1', validTo: '2025-12-31' });
    expect(standingOn(r, 'nuc', '2026-01-01').standing).toBe('EXPIRED');
    expect(standingOn(r, 'ncce', '2025-12-31').standing).toBe('NONE_RECORDED');
  });

  it('the latest decision that has started stands, and a voided one never counts', () => {
    const full = rec({ id: '1', validTo: '2030-12-31' });
    const withdrawn = rec({ id: '2', decision: 'WITHDRAWN', decidedOn: '2024-06-01' });
    expect(standingOn([full, withdrawn], 'nuc', '2024-06-01').standing).toBe('WITHDRAWN');
    expect(standingOn([full, { ...withdrawn, voided: true }], 'nuc', '2024-06-01').standing).toBe('FULL');
    const next = rec({ id: '3', decision: 'INTERIM', decidedOn: '2024-06-01', validFrom: '2025-01-01' });
    expect(standingOn([full, next], 'nuc', '2024-12-31').standing).toBe('FULL');
    expect(standingOn([next, full], 'nuc', '2025-01-01').standing).toBe('INTERIM');
    expect(standingOn([next], 'nuc', '2024-12-31').standing).toBe('NOT_YET_IN_FORCE');
  });

  it('of two decisions on one day, the one recorded later stands', () => {
    const a = rec({ id: '01', decision: 'DENIED' });
    const b = rec({ id: '02', decision: 'INTERIM' });
    expect(standingOn([a, b], 'nuc', '2026-01-01').standing).toBe('INTERIM');
    expect(standingOn([b, a], 'nuc', '2026-01-01').standing).toBe('INTERIM');
  });

  it('only a favourable, unexpired standing is current', () => {
    expect((['APPROVED_TO_RUN', 'FULL', 'INTERIM'] as const).every(isCurrent)).toBe(true);
    expect((['NONE_RECORDED', 'NOT_YET_IN_FORCE', 'EXPIRED', 'DENIED', 'WITHDRAWN'] as const).some(isCurrent)).toBe(false);
  });

  it('refuses each wrong record', () => {
    const ok = { regulator: 'nuc', allowedRegulators: ['nuc', 'ncce'], decision: 'FULL' as const, decidedOn: '2025-01-10', validFrom: null, validTo: '2030-01-09', reviewOn: '2029-01-10', today: '2026-01-01' };
    expect(accreditationProblem(ok)).toBeNull();
    const refused = (x: Partial<Parameters<typeof accreditationProblem>[0]>) => code(accreditationProblem({ ...ok, ...x }));
    expect(refused({ regulator: 'nbte' })).toBe('catalogue.accreditation.regulator');
    expect(refused({ decidedOn: '2025-02-30' })).toBe('catalogue.accreditation.date_invalid');
    expect(refused({ decidedOn: '2026-01-02' })).toBe('catalogue.accreditation.decided_future');
    expect(refused({ validTo: '2025-01-09' })).toBe('catalogue.accreditation.dates_order');
    expect(refused({ validFrom: '2031-01-01' })).toBe('catalogue.accreditation.dates_order');
    expect(refused({ decision: 'DENIED' })).toBe('catalogue.accreditation.no_end');
    expect(refused({ decision: 'WITHDRAWN', validTo: null, reviewOn: null })).toBeNull();
    expect(refused({ reviewOn: '2024-01-01' })).toBe('catalogue.accreditation.review_order');
  });
});
