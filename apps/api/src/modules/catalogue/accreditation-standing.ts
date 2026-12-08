// Spec 0047 Q14 (T47): each regulator's standing for a programme, or the institution, worked out for a day.
import { REGULATOR_NAMES, standingOn, type AccreditationDecision, type RegulatorKey } from '@univarse/domain';
import { dayOf, dayOrNull } from './catalogue-support.js';

export const STANDING_SELECT = { id: true, programmeId: true, regulator: true, decision: true, decidedOn: true, validFrom: true, validTo: true, voidedAt: true } as const;

export interface StandingRow {
  readonly id: string;
  readonly programmeId: string | null;
  readonly regulator: string;
  readonly decision: AccreditationDecision;
  readonly decidedOn: Date;
  readonly validFrom: Date | null;
  readonly validTo: Date | null;
  readonly voidedAt: Date | null;
}

/** One standing for each regulator that accredits it, in the order they're listed. */
export function standings(records: readonly StandingRow[], regulators: readonly string[], day: string) {
  const refs = records.map((r) => ({
    id: r.id,
    regulator: r.regulator,
    decision: r.decision,
    decidedOn: dayOf(r.decidedOn),
    validFrom: dayOrNull(r.validFrom),
    validTo: dayOrNull(r.validTo),
    voided: r.voidedAt !== null,
  }));
  return (regulators as readonly RegulatorKey[]).map((regulator) => ({ regulator, name: REGULATOR_NAMES[regulator], ...standingOn(refs, regulator, day) }));
}
