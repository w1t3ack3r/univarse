// Spec 0047 (P2-S4) Q3, Q4, Q16, Q26: what an institution's academic lists start from. Chosen by its qualifications'
// FAMILIES, never by its type (ADR-039): a college with degrees gets both sets. The projection (packages/db) and the
// migration's SQL apply these; the institution edits its copy afterwards.
import type { AwardType, QualificationFamily, RegulatorKey } from '../platform/profiles.js';

/** Every family, with the words a screen shows for it. A rule reads the key (spec 0041). */
export const QUALIFICATION_FAMILIES: Readonly<Record<QualificationFamily, string>> = Object.freeze({
  bachelor: 'Bachelor’s degree',
  postgraduate_diploma: 'Postgraduate diploma',
  master: 'Master’s degree',
  doctorate: 'Doctorate',
  diploma: 'Diploma',
  certificate: 'Certificate',
  nd: 'National Diploma',
  hnd: 'Higher National Diploma',
  nid: 'National Innovation Diploma',
  professional_diploma: 'Professional diploma',
  nce: 'Nigeria Certificate in Education',
  pgde: 'Postgraduate Diploma in Education',
  nsq: 'National Skills Qualification',
});
export const FAMILY_KEYS = Object.freeze(Object.keys(QUALIFICATION_FAMILIES)) as readonly QualificationFamily[];
export const AWARD_KEYS: readonly AwardType[] = Object.freeze(['degree', 'diploma', 'certificate'] as const);
export const REGULATOR_KEYS: readonly RegulatorKey[] = Object.freeze(['nuc', 'nbte', 'ncce'] as const);

export const isFamily = (s: string): s is QualificationFamily => Object.hasOwn(QUALIFICATION_FAMILIES, s);

export interface EntryModeDefault {
  readonly key: string;
  readonly name: string;
  readonly families: readonly QualificationFamily[];
}

/** Q4's table. An institution gets those that apply to a family it has, each with all its families. */
export const ENTRY_MODE_DEFAULTS: readonly EntryModeDefault[] = Object.freeze([
  { key: 'utme', name: 'UTME', families: ['bachelor', 'nd', 'nce'] },
  { key: 'direct_entry', name: 'Direct Entry', families: ['bachelor'] },
  { key: 'hnd_admission', name: 'HND Admission', families: ['hnd'] },
  { key: 'transfer', name: 'Transfer', families: ['bachelor', 'nd', 'hnd', 'nce'] },
  { key: 'postgraduate', name: 'Postgraduate Admission', families: ['postgraduate_diploma', 'master', 'doctorate', 'pgde'] },
  { key: 'direct_application', name: 'Direct Application', families: ['diploma', 'certificate', 'professional_diploma', 'nid', 'nsq'] },
] as const);

/** Q4: the families whose level labels are also their courses' levels. */
export const COURSE_LEVEL_LABEL_FAMILIES: readonly QualificationFamily[] = Object.freeze(['bachelor', 'nd', 'hnd', 'nid', 'nce'] as const);

/** Q4 `[VERIFY]`: a postgraduate student in "Year 1" takes courses at these levels. A PGDE is a postgraduate diploma. */
export const POSTGRADUATE_COURSE_LEVELS: readonly { readonly name: string; readonly families: readonly QualificationFamily[] }[] = Object.freeze([
  { name: '700 Level', families: ['postgraduate_diploma', 'pgde'] },
  { name: '800 Level', families: ['master'] },
  { name: '900 Level', families: ['doctorate'] },
] as const);

/** Q16: what kind of course it is. Never core, elective or required: those belong to a curriculum (S5). */
export const COURSE_TAG_DEFAULTS: readonly { readonly key: string; readonly name: string }[] = Object.freeze([
  { key: 'general_studies', name: 'General Studies' },
  { key: 'entrepreneurship', name: 'Entrepreneurship' },
  { key: 'foundation', name: 'Foundation' },
  { key: 'professional', name: 'Professional' },
  { key: 'practical', name: 'Practical' },
  { key: 'workshop', name: 'Workshop' },
  { key: 'laboratory', name: 'Laboratory' },
  { key: 'project', name: 'Project' },
  { key: 'seminar', name: 'Seminar' },
  { key: 'industrial_training', name: 'Industrial Training (SIWES)' },
  { key: 'teaching_practice', name: 'Teaching Practice' },
] as const);

/** A course level's key, made once from its first name. The migration's SQL makes the same one. */
export const courseLevelKey = (name: string): string =>
  `level_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`.slice(0, 40);
