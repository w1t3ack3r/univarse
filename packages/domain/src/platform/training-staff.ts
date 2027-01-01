/**
 * Spec 0051 Q11: a training sandbox's made-up staff. A few people in each unit, and every office and committee filled, so
 * an approval always has somebody to go to. Worked out from the sandbox's own structure and nothing else: names come from
 * the lists below, never from the institution, and the same structure gives the same people every time.
 */

const FIRST_NAMES = [
  'Adaeze', 'Aisha', 'Amina', 'Babatunde', 'Blessing', 'Chidi', 'Chiamaka', 'Danjuma', 'Ebiere', 'Efosa', 'Emeka', 'Fatima', 'Folake', 'Garba', 'Halima', 'Ibrahim', 'Ifeoma',
  'Itoro', 'Kelechi', 'Kunle', 'Maryam', 'Musa', 'Ngozi', 'Nnamdi', 'Osagie', 'Ronke', 'Sadiq', 'Simisola', 'Tamuno', 'Uche', 'Yetunde',
] as const;
const SURNAMES = [
  'Abdullahi', 'Adebayo', 'Adeyemi', 'Akpan', 'Aliyu', 'Amadi', 'Bassey', 'Bello', 'Briggs', 'Danladi', 'Ekong', 'Eze', 'Gambo', 'Idowu', 'Igwe', 'Lawal', 'Mohammed', 'Nwachukwu',
  'Obi', 'Ogunleye', 'Okafor', 'Okeke', 'Okonkwo', 'Olawale', 'Omoregie', 'Osunde', 'Sani', 'Umar', 'Yakubu',
] as const;

/** Every made-up person's staff number starts with this, and their address ends with the other (RFC 2606: it can't exist). */
export const TRAINING_NUMBER_PREFIX = 'TRN';
export const TRAINING_EMAIL_DOMAIN = 'training.invalid';

export interface TrainingUnit {
  readonly id: string;
  readonly name: string;
  /** Null for the institution itself. */
  readonly parentId: string | null;
  readonly typeId: string | null;
  readonly academic: boolean;
}
export interface TrainingOffice {
  readonly id: string;
  readonly scope: 'INSTITUTION' | 'UNIT';
  readonly onProgramme: boolean;
  readonly unitTypeIds: readonly string[];
}
export interface TrainingBody {
  readonly id: string;
  readonly scope: 'INSTITUTION' | 'UNIT';
}
export interface TrainingProgramme {
  readonly id: string;
  readonly name: string;
  readonly ownerId: string;
}

export interface TrainingPerson {
  readonly number: string;
  readonly email: string;
  readonly title: string | null;
  readonly firstName: string;
  readonly surname: string;
  readonly unitId: string;
  readonly academic: boolean;
}
export interface TrainingStaffPlan {
  /** In the order of their numbers. The first two are the Registry's: they prepare and record, and hold no office. */
  readonly people: readonly TrainingPerson[];
  /** `person` is a place in `people`. */
  readonly appointments: readonly { readonly officeId: string; readonly unitId: string | null; readonly programmeId: string | null; readonly person: number }[];
  readonly memberships: readonly { readonly bodyId: string; readonly unitId: string | null; readonly position: 'CHAIR' | 'SECRETARY' | 'MEMBER'; readonly person: number }[];
}

const IN_THE_REGISTRY = 4;
const IN_AN_ACADEMIC_UNIT = 3;
const IN_ANOTHER_UNIT = 2;
const ORDINARY_MEMBERS = 3;

const byName = (a: { readonly name: string; readonly id: string }, b: { readonly name: string; readonly id: string }) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1;

/**
 * The plan for active units, offices, bodies and programmes. Every seat at the institution or at a unit, and every chair
 * and secretary, gets a person of their own, so no stage of an approval falls to somebody who decided another.
 */
export function planTrainingStaff(s: {
  readonly units: readonly TrainingUnit[];
  readonly offices: readonly TrainingOffice[];
  readonly bodies: readonly TrainingBody[];
  readonly programmes: readonly TrainingProgramme[];
}): TrainingStaffPlan {
  const root = s.units.find((u) => u.parentId === null);
  if (!root) throw new Error('a structure starts with the institution itself');
  const units = s.units.filter((u) => u.parentId !== null).sort(byName);
  const people: TrainingPerson[] = [];
  const appointments: TrainingStaffPlan['appointments'][number][] = [];
  const memberships: TrainingStaffPlan['memberships'][number][] = [];

  const person = (unitId: string, academic: boolean, senior = false): number => {
    const i = people.length;
    const number = `${TRAINING_NUMBER_PREFIX}${String(i + 1).padStart(4, '0')}`;
    people.push({
      number,
      email: `${number.toLowerCase()}@${TRAINING_EMAIL_DOMAIN}`,
      title: academic ? (senior ? 'Prof.' : 'Dr') : null,
      // The lists' lengths share no factor, so nobody has another's full name until every pair is used.
      firstName: FIRST_NAMES[i % FIRST_NAMES.length] ?? '',
      surname: SURNAMES[i % SURNAMES.length] ?? '',
      unitId,
      academic,
    });
    return i;
  };

  // The ordinary staff first: no office, no chair.
  const ordinary = new Map<string, number[]>();
  ordinary.set(root.id, Array.from({ length: IN_THE_REGISTRY }, () => person(root.id, false)));
  for (const u of units) ordinary.set(u.id, Array.from({ length: u.academic ? IN_AN_ACADEMIC_UNIT : IN_ANOTHER_UNIT }, () => person(u.id, u.academic)));
  const staffOf = (unitId: string): readonly number[] => ordinary.get(unitId) ?? ordinary.get(root.id) ?? [];

  for (const o of s.offices) {
    if (o.onProgramme) continue;
    if (o.scope === 'INSTITUTION') appointments.push({ officeId: o.id, unitId: null, programmeId: null, person: person(root.id, false, true) });
    else for (const u of units) if (u.typeId !== null && o.unitTypeIds.includes(u.typeId)) appointments.push({ officeId: o.id, unitId: u.id, programmeId: null, person: person(u.id, u.academic, true) });
  }
  // A programme's office goes to one of its department's own staff, in turn.
  const turn = new Map<string, number>();
  for (const o of s.offices.filter((x) => x.onProgramme)) {
    for (const p of [...s.programmes].sort(byName)) {
      const from = staffOf(p.ownerId);
      const t = turn.get(p.ownerId) ?? 0;
      turn.set(p.ownerId, t + 1);
      appointments.push({ officeId: o.id, unitId: null, programmeId: p.id, person: from[t % from.length] ?? 0 });
    }
  }

  const below = (id: string) => units.filter((u) => u.parentId === id);
  const everyone = units.filter((u) => u.academic).flatMap((u) => staffOf(u.id));
  const seat = (bodyId: string, unitId: string | null, at: string, academic: boolean, members: readonly number[], from: number) => {
    memberships.push({ bodyId, unitId, position: 'CHAIR', person: person(at, academic, true) }, { bodyId, unitId, position: 'SECRETARY', person: person(at, false) });
    const chosen = new Set(Array.from({ length: Math.min(ORDINARY_MEMBERS, members.length) }, (_, i) => members[(from + i) % members.length] ?? 0));
    for (const m of chosen) memberships.push({ bodyId, unitId, position: 'MEMBER', person: m });
  };
  for (const [i, b] of s.bodies.entries()) {
    if (b.scope === 'INSTITUTION') {
      seat(b.id, null, root.id, false, everyone.length > 0 ? everyone : staffOf(root.id), i * ORDINARY_MEMBERS);
      continue;
    }
    // A board of a unit sits above departments: one for each academic unit with others in it, or each that stands alone.
    const over = units.filter((u) => u.academic && (below(u.id).some((c) => c.academic) || u.parentId === root.id));
    for (const u of over) seat(b.id, u.id, u.id, true, [...staffOf(u.id), ...below(u.id).flatMap((c) => staffOf(c.id))], i);
  }
  return { people, appointments, memberships };
}
