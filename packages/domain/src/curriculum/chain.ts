// Spec 0048 Q16 to Q18: the institution's approval chain for curricula, and how a submission moves through it. Pure.
import type { InstitutionProfile } from '../platform/profiles.js';
import { curriculumProblem, type CurriculumProblem } from './curriculum.js';

/** Q16: a stage is held by an office (by its key: `department_head`, `dean`) or a governance body (by its function). */
export type ChainHolder = { readonly kind: 'OFFICE'; readonly key: string } | { readonly kind: 'BODY'; readonly key: string };

export interface ChainStage {
  readonly holder: ChainHolder;
  /** A stage that's off is skipped (a university's Senate stage starts off, spec 0041). */
  readonly enabled: boolean;
}

export const CHAIN_LIMITS = Object.freeze({ stages: 8 });

/** Spec 0041's default chain, as the institution's own: a conditional stage starts off. */
export function approvalChainProjection(profile: Pick<InstitutionProfile, 'approvalChains'>): ChainStage[] {
  return profile.approvalChains.curriculum.map((s) => ({
    holder: 'office' in s.holder ? { kind: 'OFFICE' as const, key: s.holder.office } : { kind: 'BODY' as const, key: s.holder.function },
    enabled: s.requirement === 'mandatory',
  }));
}

export const holderKey = (h: ChainHolder) => `${h.kind}:${h.key}`;

/**
 * Q16: a chain that can be saved: at least one stage on, no holder twice, every holder one the institution has (an active
 * unit office, or an active governance body with that function), and not too long.
 */
export function chainProblem(stages: readonly ChainStage[], known: { readonly offices: ReadonlySet<string>; readonly functions: ReadonlySet<string> }): CurriculumProblem | null {
  if (stages.length === 0 || stages.length > CHAIN_LIMITS.stages) return curriculumProblem('curriculum.chain.length', `A chain has 1 to ${String(CHAIN_LIMITS.stages)} stages.`);
  if (!stages.some((s) => s.enabled)) return curriculumProblem('curriculum.chain.none_on', 'At least one stage must be on.');
  const seen = new Set<string>();
  for (const s of stages) {
    const k = holderKey(s.holder);
    if (seen.has(k)) return curriculumProblem('curriculum.chain.holder_repeated', 'A stage is listed twice.');
    seen.add(k);
    if (s.holder.kind === 'OFFICE' && !known.offices.has(s.holder.key)) return curriculumProblem('curriculum.chain.office_unknown', 'That office isn’t one of the institution’s unit offices.');
    if (s.holder.kind === 'BODY' && !known.functions.has(s.holder.key)) return curriculumProblem('curriculum.chain.body_unknown', 'No governance body of the institution has that function.');
  }
  return null;
}

/** Q16: what a submission keeps: the stages that are on, in order. */
export const stagesForSubmission = (stages: readonly ChainStage[]): ChainHolder[] => stages.filter((s) => s.enabled).map((s) => s.holder);

/** Q18: after an approval at `stage` (0-based) of `count`, the next stage, or `null` when the last has approved. */
export const nextStage = (stage: number, count: number): number | null => (stage + 1 < count ? stage + 1 : null);
