import { describe, expect, it } from 'vitest';
import {
  choosePool,
  goLiveChecklist,
  maskEmail,
  nextStep,
  PROVISIONING_STEPS,
  SANDBOX_STEPS,
  slugProblem,
  statusBeforeStep,
  stepsFor,
  templateForType,
  templateRef,
  TEMPLATES,
  type GoLiveFacts,
} from './provisioning.js';

describe('spec 0034: provisioning rules', () => {
  it('[Q5] a slug is 3 to 40 lower-case letters, digits and single hyphens, and never a reserved name', () => {
    for (const ok of ['unilag', 'fed-poly-ilaro', 'coe2', 'abc', `a${'b'.repeat(39)}`]) expect([ok, slugProblem(ok)]).toEqual([ok, null]);
    for (const bad of ['ab', 'Unilag', '2poly', '-poly', 'poly-', 'fed--poly', 'uni lag', 'uni_lag', 'uni.lag', '', `a${'b'.repeat(40)}`]) {
      expect([bad, slugProblem(bad)]).toEqual([bad, 'format']);
    }
    expect(slugProblem('console')).toBe('reserved');
    expect(slugProblem('www')).toBe('reserved');
    // Spec 0051 Q3: a training sandbox's endings.
    for (const s of ['fed-poly-training', 'fed-poly-training2', 'fed-poly-training10', 'a-training']) expect([s, slugProblem(s)]).toEqual([s, 'reserved']);
    for (const s of ['training', 'training-college', 'fed-trainings', 'teacher-training-coe', 'pre-training-a']) expect([s, slugProblem(s)]).toEqual([s, null]);
  });

  it('[Q5] eight steps in order; a resumed job starts at the first one not done', () => {
    expect(PROVISIONING_STEPS).toEqual(['place', 'key', 'seed', 'template', 'host', 'products', 'invite', 'done']);
    expect(nextStep(new Set(), 'INSTITUTION')).toBe('place');
    expect(nextStep(new Set(['place', 'key']), 'INSTITUTION')).toBe('seed');
    expect(nextStep(new Set(['place', 'seed']), 'INSTITUTION')).toBe('key');
    expect(nextStep(new Set(PROVISIONING_STEPS), 'INSTITUTION')).toBeNull();
    expect(statusBeforeStep('place')).toBe('REQUESTED');
    for (const s of [...PROVISIONING_STEPS.slice(1), ...SANDBOX_STEPS.slice(1)]) expect(statusBeforeStep(s)).toBe('PROVISIONING');
  });

  it('[0051 Q4] a sandbox runs copy, people and records in place of the template', () => {
    expect(stepsFor('INSTITUTION')).toBe(PROVISIONING_STEPS);
    expect(stepsFor('SANDBOX')).toEqual(['place', 'key', 'seed', 'copy', 'people', 'records', 'host', 'products', 'invite', 'done']);
    expect(nextStep(new Set(['place', 'key', 'seed']), 'SANDBOX')).toBe('copy');
    expect(nextStep(new Set(['place', 'key', 'seed']), 'INSTITUTION')).toBe('template');
    expect(nextStep(new Set(['place', 'key', 'seed', 'copy', 'records']), 'SANDBOX')).toBe('people');
    expect(nextStep(new Set(SANDBOX_STEPS), 'SANDBOX')).toBeNull();
  });

  it('[Q6] each type proposes its own template, versioned', () => {
    expect(templateForType('UNIVERSITY')).toBe('university');
    expect(templateForType('POLYTECHNIC')).toBe('polytechnic');
    expect(templateForType('COLLEGE_OF_EDUCATION')).toBe('college-of-education');
    expect(templateRef(TEMPLATES.polytechnic)).toBe('polytechnic@3');
    for (const t of Object.values(TEMPLATES)) expect(Object.keys(t.settings)).toEqual(['registration.unitLimits']);
  });

  const ready: GoLiveFacts = {
    status: 'ONBOARDING',
    adminReadyAt: new Date(),
    entitled: ['core', 'academics'],
    primaryColor: '#0B3D91',
    state: 'Lagos',
    operatingStatus: 'APPROVED',
    dpaRecorded: true,
  };

  it('[Q9] the checklist passes only when every item does, and only while onboarding', () => {
    expect(goLiveChecklist(ready).ready).toBe(true);
    const failing = (f: Partial<GoLiveFacts>) =>
      goLiveChecklist({ ...ready, ...f })
        .items.filter((i) => !i.passed)
        .map((i) => i.item);
    expect(failing({ adminReadyAt: null })).toEqual(['admin_ready']);
    expect(failing({ entitled: ['core'] })).toEqual(['products']);
    expect(failing({ primaryColor: null })).toEqual(['branding']);
    expect(failing({ state: null })).toEqual(['regulatory']);
    expect(failing({ operatingStatus: 'UNKNOWN' })).toEqual(['regulatory']);
    expect(failing({ dpaRecorded: false })).toEqual(['dpa']);
    expect(goLiveChecklist({ ...ready, primaryColor: null }).ready).toBe(false);
    expect(goLiveChecklist({ ...ready, status: 'ACTIVE' }).ready).toBe(false);
    expect(goLiveChecklist({ ...ready, status: 'PROVISIONING' }).ready).toBe(false);
  });

  it('[Q7] the masked email keeps the first letter and the domain only', () => {
    expect(maskEmail('ngozi.adeyemi@unilag.edu.ng')).toBe('n•••@unilag.edu.ng');
    expect(maskEmail('@x.ng')).toBe('•••');
    expect(maskEmail('nobody')).toBe('•••');
  });
});

describe('spec 0039 Q7: a pooled institution’s pool', () => {
  const pool = (id: string, held: number, capacity = 50) => ({ id, held, capacity });

  it('takes the pool with the fewest institutions', () => {
    expect(choosePool([pool('b', 10), pool('a', 3), pool('c', 7)])).toBe('a');
  });

  it('passes over a full pool, even the emptiest by count', () => {
    expect(choosePool([pool('a', 2, 2), pool('b', 40)])).toBe('b');
  });

  it('takes a pool with exactly one place left', () => {
    expect(choosePool([pool('a', 49)])).toBe('a');
  });

  it('is null when every pool is full, or there is none', () => {
    expect(choosePool([pool('a', 50), pool('b', 51)])).toBeNull();
    expect(choosePool([])).toBeNull();
  });

  it('breaks a tie by the lowest id, whatever the order given', () => {
    expect(choosePool([pool('b', 5), pool('a', 5)])).toBe('a');
    expect(choosePool([pool('a', 5), pool('b', 5)])).toBe('a');
  });
});
