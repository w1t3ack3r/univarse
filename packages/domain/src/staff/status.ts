// Spec 0044 Q5: what moving between status classes does, and how account holds decide an account's status. Pure: the
// staff use case reads these and writes what they say in one transaction.
import type { StatusClass } from './defaults.js';

/** A refused staff change: a stable code (docs/06 §4) and the words for the person who tried. */
export interface StaffProblem {
  readonly code: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, number | string>>;
}

export const staffProblem = (code: string, message: string, details?: Readonly<Record<string, number | string>>): StaffProblem =>
  details ? { code, message, details } : { code, message };

export type HoldReason = 'EMPLOYMENT_SUSPENDED' | 'EMPLOYMENT_SEPARATED' | 'ADMINISTRATIVE';
export type LiftReason = 'status_changed' | 'superseded_by_separation' | 're_employed' | 'administrative';
/** The account statuses a hold may restore. `DISABLED` itself is never restored to (Q5). */
export type RestorableStatus = 'ACTIVE' | 'LOCKED' | 'PENDING_ACTIVATION';
export type AccountStatus = RestorableStatus | 'DISABLED';

/** Q5's transition table, one row: what the change does besides recording the new status. */
export interface TransitionEffects {
  /** The employment hold to place, if any. */
  readonly placeHold: 'EMPLOYMENT_SUSPENDED' | 'EMPLOYMENT_SEPARATED' | null;
  /** The employment holds to lift, each with its reason. Never `ADMINISTRATIVE`. */
  readonly liftHolds: readonly { readonly reason: 'EMPLOYMENT_SUSPENDED' | 'EMPLOYMENT_SEPARATED'; readonly why: LiftReason }[];
  /** End the person's sessions at once. */
  readonly endSessions: boolean;
  /** End every current and future appointment, direct grant and membership on the effective date. */
  readonly endAuthority: boolean;
  /** End every acting cover of their appointments: the holder has returned to service (Q12). */
  readonly endCoversOfThem: boolean;
  readonly stepUp: boolean;
}

const NONE: TransitionEffects = Object.freeze({ placeHold: null, liftHolds: [], endSessions: false, endAuthority: false, endCoversOfThem: false, stepUp: false });

/**
 * Q5: the effects of a status change from one class to another, or the problem refusing it. `final` is the old status's
 * finality (Deceased); `correction` says the change corrects a mistaken record, which a final status needs.
 */
export function transition(from: StatusClass, to: StatusClass, opts: { final: boolean; correction: boolean }): TransitionEffects | StaffProblem {
  if (opts.final && !opts.correction) {
    return staffProblem('staff.status.final', 'This status is final. Change it only to correct a mistaken record, with a reason.');
  }
  if (from === to) return from === 'SUSPENDED' || from === 'SEPARATED' ? { ...NONE, stepUp: true } : NONE;
  switch (to) {
    case 'IN_SERVICE':
      if (from === 'AWAY') return { ...NONE, endCoversOfThem: true };
      if (from === 'SUSPENDED') return { ...NONE, liftHolds: [{ reason: 'EMPLOYMENT_SUSPENDED', why: 'status_changed' }], endCoversOfThem: true, stepUp: true };
      // Re-employment (from SEPARATED): nothing is restored but the account (Q5).
      return { ...NONE, liftHolds: [{ reason: 'EMPLOYMENT_SEPARATED', why: 're_employed' }], stepUp: true };
    case 'AWAY':
      if (from === 'IN_SERVICE') return NONE;
      // The owner's third review: lifted into AWAY, the holder is still away, so a cover of them stays.
      if (from === 'SUSPENDED') return { ...NONE, liftHolds: [{ reason: 'EMPLOYMENT_SUSPENDED', why: 'status_changed' }], stepUp: true };
      return staffProblem('staff.status.reemploy_in_service', 'Someone separated is re-employed into service first.');
    case 'SUSPENDED':
      if (from === 'SEPARATED') return staffProblem('staff.status.reemploy_in_service', 'Someone separated is re-employed into service first.');
      return { ...NONE, placeHold: 'EMPLOYMENT_SUSPENDED', endSessions: true, stepUp: true };
    case 'SEPARATED':
      return {
        ...NONE,
        placeHold: 'EMPLOYMENT_SEPARATED',
        // Q5 (the owner's second review): the separation supersedes the suspension, which is lifted.
        liftHolds: from === 'SUSPENDED' ? [{ reason: 'EMPLOYMENT_SUSPENDED', why: 'superseded_by_separation' }] : [],
        endSessions: true,
        endAuthority: true,
        endCoversOfThem: false,
        stepUp: true,
      };
  }
}

export const isProblem = (x: object): x is StaffProblem => 'code' in x && 'message' in x;

/** An unlifted hold, as the use case reads it. */
export interface OpenHold {
  readonly reason: HoldReason;
  readonly restoreTo: AccountStatus;
}

/**
 * Q5: the `restore_to` a new hold records. The first unlifted hold records the account's status as it was; a hold
 * placed while another is unlifted inherits that one's, so the last lift restores what was there before any.
 */
export function restoreToFor(open: readonly OpenHold[], current: AccountStatus): AccountStatus {
  return open[0]?.restoreTo ?? current;
}

/**
 * Q5: the account's status once the given holds are lifted. Still `DISABLED` while any hold stays; otherwise what the
 * holds recorded, so a `LOCKED` account comes back `LOCKED`, its lock untouched.
 */
export function statusAfterLift(remaining: readonly OpenHold[], restoreTo: AccountStatus): AccountStatus {
  return remaining.length > 0 ? 'DISABLED' : restoreTo;
}
