// Spec 0047 Q14 (T47): accreditation. A record states what a regulator decided, as the institution entered it. Whether a
// programme is accredited is never stored: it's worked out here, for a day, from the dated records.
import { isCalendarDate } from '../org/tree.js';
import { catalogueProblem as problem, type CatalogueProblem } from './programme.js';

export const ACCREDITATION_DECISIONS = Object.freeze(['APPROVED_TO_RUN', 'FULL', 'INTERIM', 'DENIED', 'WITHDRAWN'] as const);
/** `[VERIFY]` each regulator's own words. */
export type AccreditationDecision = (typeof ACCREDITATION_DECISIONS)[number];
export const ACCREDITATION_STANDINGS = Object.freeze(['NONE_RECORDED', 'NOT_YET_IN_FORCE', 'APPROVED_TO_RUN', 'FULL', 'INTERIM', 'EXPIRED', 'DENIED', 'WITHDRAWN'] as const);
export type AccreditationStanding = (typeof ACCREDITATION_STANDINGS)[number];

/** A record as the rules read it. Days are `YYYY-MM-DD`, which sorts as it reads. */
export interface AccreditationRef {
  /** In the order recorded (a uuidv7): the later of two decisions on one day is the one that stands. */
  readonly id: string;
  readonly regulator: string;
  readonly decision: AccreditationDecision;
  readonly decidedOn: string;
  readonly validFrom: string | null;
  readonly validTo: string | null;
  readonly voided: boolean;
}

const favourable = (d: AccreditationDecision) => d === 'APPROVED_TO_RUN' || d === 'FULL' || d === 'INTERIM';
/** The first day a record says anything: its validity's start, or the day it was decided. */
const startsOn = (r: AccreditationRef) => r.validFrom ?? r.decidedOn;

export interface StandingOn {
  readonly standing: AccreditationStanding;
  /** The record it comes from; null when none is recorded. */
  readonly recordId: string | null;
  readonly validTo: string | null;
}

/**
 * Q14: where one regulator's records leave a programme (or the institution) on `day`. The latest decision that has
 * started stands, whatever an earlier one said; its last valid day is inclusive, and the day after reads Expired.
 */
export function standingOn(records: readonly AccreditationRef[], regulator: string, day: string): StandingOn {
  const own = records
    .filter((r) => r.regulator === regulator && !r.voided)
    .sort((a, b) => (a.decidedOn === b.decidedOn ? (a.id < b.id ? 1 : -1) : a.decidedOn < b.decidedOn ? 1 : -1));
  if (own.length === 0) return { standing: 'NONE_RECORDED', recordId: null, validTo: null };
  const r = own.find((x) => startsOn(x) <= day);
  if (!r) return { standing: 'NOT_YET_IN_FORCE', recordId: own[0]?.id ?? null, validTo: own[0]?.validTo ?? null };
  const expired = favourable(r.decision) && r.validTo !== null && r.validTo < day;
  return { standing: expired ? 'EXPIRED' : r.decision, recordId: r.id, validTo: r.validTo };
}

/** Whether a standing lets a programme run: what an active programme without it is warned about. */
export const isCurrent = (s: AccreditationStanding): boolean => s === 'APPROVED_TO_RUN' || s === 'FULL' || s === 'INTERIM';

export function accreditationProblem(i: {
  readonly regulator: string;
  readonly allowedRegulators: readonly string[];
  readonly decision: AccreditationDecision;
  readonly decidedOn: string;
  readonly validFrom: string | null;
  readonly validTo: string | null;
  readonly reviewOn: string | null;
  readonly today: string;
}): CatalogueProblem | null {
  if (!i.allowedRegulators.includes(i.regulator)) return problem('catalogue.accreditation.regulator', 'That regulator doesn’t accredit this qualification.');
  for (const d of [i.decidedOn, i.validFrom, i.validTo, i.reviewOn]) {
    if (d !== null && !isCalendarDate(d)) return problem('catalogue.accreditation.date_invalid', 'Give the dates as calendar days.');
  }
  if (i.decidedOn > i.today) return problem('catalogue.accreditation.decided_future', 'Record a decision once the regulator has made it.');
  if (i.validTo !== null && !favourable(i.decision)) return problem('catalogue.accreditation.no_end', 'A denial or a withdrawal has no end date.');
  if (i.validTo !== null && i.validTo < (i.validFrom ?? i.decidedOn)) return problem('catalogue.accreditation.dates_order', 'It can’t end before it starts.');
  if (i.reviewOn !== null && i.reviewOn < i.decidedOn) return problem('catalogue.accreditation.review_order', 'A review comes after the decision.');
  return null;
}
