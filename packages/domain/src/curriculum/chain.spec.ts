import { describe, expect, it } from 'vitest';
import { TEMPLATES } from '../platform/provisioning.js';
import { approvalChainProjection, chainProblem, nextStage, stagesForSubmission, type ChainStage } from './chain.js';

const office = (key: string, enabled = true): ChainStage => ({ holder: { kind: 'OFFICE', key }, enabled });
const body = (key: string, enabled = true): ChainStage => ({ holder: { kind: 'BODY', key }, enabled });
const known = { offices: new Set(['department_head', 'dean']), functions: new Set(['academic_governing_body']) };

describe('[S5 PR B] the approval chain (Q16 to Q18)', () => {
  it('projects each type’s default chain, a university’s Senate off and the others’ Academic Board on', () => {
    expect(approvalChainProjection(TEMPLATES.university.profile)).toEqual([office('department_head'), office('dean'), body('academic_governing_body', false)]);
    expect(approvalChainProjection(TEMPLATES.polytechnic.profile)).toEqual([office('department_head'), office('dean'), body('academic_governing_body')]);
    expect(approvalChainProjection(TEMPLATES['college-of-education'].profile)).toEqual([office('department_head'), office('dean'), body('academic_governing_body')]);
  });

  it('saves a chain with a stage on, each holder once and known; refuses the rest', () => {
    expect(chainProblem([office('department_head'), office('dean'), body('academic_governing_body', false)], known)).toBeNull();
    expect(chainProblem([], known)?.code).toBe('curriculum.chain.length');
    expect(chainProblem([office('dean', false)], known)?.code).toBe('curriculum.chain.none_on');
    expect(chainProblem([office('dean'), office('dean')], known)?.code).toBe('curriculum.chain.holder_repeated');
    expect(chainProblem([office('provost')], known)?.code).toBe('curriculum.chain.office_unknown');
    expect(chainProblem([body('senate')], known)?.code).toBe('curriculum.chain.body_unknown');
  });

  it('keeps the stages that are on, in order, and moves to the next until the last', () => {
    expect(stagesForSubmission([office('department_head'), body('academic_governing_body', false), office('dean')])).toEqual([
      { kind: 'OFFICE', key: 'department_head' },
      { kind: 'OFFICE', key: 'dean' },
    ]);
    expect([nextStage(0, 3), nextStage(1, 3), nextStage(2, 3)]).toEqual([1, 2, null]);
  });
});
