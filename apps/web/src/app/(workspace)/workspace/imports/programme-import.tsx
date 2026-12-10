'use client';

import { SelectField } from '@univarse/ui/client';
import { client, unwrap } from '@/lib/client-api';
import type { BridgeConfig } from './FieldBridge';
import type { Choices } from './HeldValues';
import { duration } from '../programmes/words';
import { PROGRAMME_IMPORTER, type ImportRow } from './words';

const MODES = { FULL_TIME: 'Full-time', PART_TIME: 'Part-time', SANDWICH: 'Sandwich', DISTANCE: 'Distance learning' } as const;
const STATUS = { PLANNED: 'Planned', ACTIVE: 'Active', PHASING_OUT: 'Phasing out', CLOSED: 'Closed' } as const;

/** Spec 0047 Q28: the programme importer's bridge. A programme's name, award, department and duration are needed. */
export const PROGRAMME_BRIDGE: BridgeConfig = {
  importer: PROGRAMME_IMPORTER,
  kind: 'programmes',
  groups: [
    { title: 'The programme', keys: ['name', 'qualification', 'code', 'studyMode', 'status', 'description'] },
    { title: 'Who owns it', keys: ['unit', 'unitOtherwise'] },
    { title: 'How long it takes', keys: ['duration', 'minDuration', 'maxDuration', 'graduationUnits', 'firstSession'] },
    { title: 'The ways in', keys: ['entryMode', 'directEntryDuration'] },
  ],
  hints: {
    name: 'Without the award: “Computer Science”, not “B.Sc. Computer Science”. A name with the award in it is split.',
    qualification: 'B.Sc., ND, HND…: matched to your qualifications.',
    code: 'Suggested from the award and the department when empty.',
    unit: 'The department’s code or name.',
    unitOtherwise: 'Read only where the department is empty.',
    duration: '“4 years”, “8 semesters” or just “4”.',
    entryMode: 'UTME, Direct Entry…: several in one cell, separated by commas.',
    directEntryDuration: 'What’s left for a Direct Entry student, when it isn’t a year less.',
    status: 'Planned unless the file says otherwise.',
  },
  needed: ['name', 'qualification', 'unit', 'duration'],
  missing: 'Choose the columns for the programme, its qualification, its department and its duration.',
  example: 'Academic planning list',
  extras: (v, set) => (
    <SelectField label="A row with no study mode is" value={typeof v.defaultStudyMode === 'string' ? v.defaultStudyMode : 'FULL_TIME'} onChange={(e) => set({ ...v, defaultStudyMode: e.target.value })}>
      {Object.entries(MODES).map(([k, w]) => (
        <option key={k} value={k}>
          {w}
        </option>
      ))}
    </SelectField>
  ),
};

/** The programme importer's list fields, in words: the values a programme import holds. */
export const PROGRAMME_VALUE_FIELDS: Readonly<Record<string, string>> = {
  qualification: 'Qualifications',
  unit: 'Departments',
  unitOtherwise: 'Faculties',
  studyMode: 'Study modes',
  entryMode: 'Entry modes',
  status: 'Statuses',
};

/** Each list field's entries, by name (a unit by its code when it has one: names can repeat). */
export async function programmeChoices(): Promise<Choices> {
  const [s, u] = await Promise.all([unwrap(client.GET('/api/v1/catalogue/settings')), unwrap(client.GET('/api/v1/org/units'))]);
  const units = u.data.filter((x) => x.parentId !== null && x.state === 'ACTIVE').map((x) => ({ value: x.code ?? x.name, label: x.code ? `${x.name} (${x.code})` : x.name }));
  return {
    qualification: s.qualifications.filter((q) => q.offered).map((q) => ({ value: q.name, label: `${q.abbreviation} (${q.name})` })),
    unit: units,
    unitOtherwise: units,
    studyMode: Object.values(MODES).map((w) => ({ value: w, label: w })),
    entryMode: s.entryModes.filter((m) => m.status === 'ACTIVE').map((m) => ({ value: m.name, label: m.name })),
    status: Object.values(STATUS).map((w) => ({ value: w, label: w })),
  };
}

const span = (n: number | null) => (n === null ? null : duration(n));

/** A programme row as the programme it makes: name, award and code; owner, duration and its ways in. */
export function ProgrammeCells({ p }: { p: NonNullable<ImportRow['programme']> }) {
  return (
    <>
      <td role="cell">
        <span className="check__name">
          {p.qualification ? `${p.qualification} ` : ''}
          {p.name}
        </span>
        {p.code ? <span className="check__code">{p.code}</span> : null}
        <span className="check__from"> {STATUS[p.status].toLowerCase()}</span>
      </td>
      <td role="cell">
        {p.owner ? p.owner.name : <span className="check__from">No department</span>}
        <span className="check__note">{[p.studyMode ? MODES[p.studyMode] : null, span(p.normalSemesters)].filter(Boolean).join(' · ')}</span>
        {p.routes.map((r) => (
          <span key={`${r.mode}${r.level}`} className="check__note">
            {r.mode} at {r.level}, {span(r.durationSemesters)}
          </span>
        ))}
      </td>
    </>
  );
}
