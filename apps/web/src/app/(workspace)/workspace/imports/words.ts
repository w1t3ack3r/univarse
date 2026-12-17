// Spec 0043: the words the import screens use for states, outcomes and counts. Codes come from the API; the
// messages for a row's notes are the contract's (IMPORT_NOTE_MESSAGES), so the screen and the report agree.
import type { ResponseBody } from '@/lib/client-api';

export type ImportView = ResponseBody<'/api/v1/imports/{id}', 'get'>;
export type ImportState = ImportView['state'];
export type SheetView = ResponseBody<'/api/v1/imports/{id}/sheets/{sheet}', 'get'>;
export type RowPage = ResponseBody<'/api/v1/imports/{id}/rows', 'get'>;
export type ImportRow = RowPage['data'][number];
export type Importer = ResponseBody<'/api/v1/importers', 'get'>['data'][number];
export type Mapping = NonNullable<ImportView['mapping']>;
export type Layout = Mapping['layout'];

/** The four steps the strip shows, and where each state sits on it. */
export const STEPS = ['Upload', 'Match columns', 'Check', 'Add'] as const;
export const stepOf = (s: ImportState): number => {
  switch (s) {
    case 'READING':
      return 0;
    case 'MAPPING':
      return 1;
    case 'VALIDATING':
    case 'PREVIEW_READY':
      return 2;
    default:
      return 3;
  }
};

export const STATE_WORDS: Record<ImportState, string> = {
  READING: 'Reading the file',
  MAPPING: 'Columns to match',
  VALIDATING: 'Checking the rows',
  PREVIEW_READY: 'Ready to add',
  COMMITTING: 'Adding',
  DONE: 'Added',
  FAILED: 'Stopped',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
};

/** The states the worker is busy in: the screen polls while it's in one. */
export const BUSY: ReadonlySet<ImportState> = new Set(['READING', 'VALIDATING', 'COMMITTING']);
export const FINISHED: ReadonlySet<ImportState> = new Set(['DONE', 'FAILED', 'CANCELLED', 'EXPIRED']);

export type Outcome = ImportRow['outcome'];
export const OUTCOME_WORDS: Record<Outcome, string> = { CREATE: 'New', EXISTS: 'Already there', SKIPPED: 'Skipped', ERROR: 'Can’t import' };

/** Counted nouns: "1 unit", "24 units". */
export const units = (n: number) => `${n.toLocaleString('en-NG')} ${n === 1 ? 'unit' : 'units'}`;
/** Spec 0044: "1 staff member", "177 staff". */
export const staff = (n: number) => `${n.toLocaleString('en-NG')} ${n === 1 ? 'staff member' : 'staff'}`;

/** The staff importer's key (the API's `StaffImporter.key`). */
export const STAFF_IMPORTER = 'staff.profiles';
/** Spec 0047: the programme importer's key (the API's `ProgrammeImporter.key`). */
export const PROGRAMME_IMPORTER = 'catalogue.programmes';
/** Spec 0047 PR D2: the course importer's key (the API's `CoursesImporter.key`). */
export const COURSE_IMPORTER = 'catalogue.courses';
/** Spec 0048 PR D2b: the curriculum importer's key (the API's `CurriculumImporter.key`, Academics'). */
export const CURRICULUM_IMPORTER = 'curriculum.versions';
/** The importers these screens know. */
export const hasScreens = (importer: string): boolean =>
  importer === 'org.units' || importer === STAFF_IMPORTER || importer === PROGRAMME_IMPORTER || importer === COURSE_IMPORTER || importer === CURRICULUM_IMPORTER;
/** Spec 0047: "1 programme", "40 programmes". */
export const programmes = (n: number) => `${n.toLocaleString('en-NG')} ${n === 1 ? 'programme' : 'programmes'}`;
/** Spec 0047 PR D2: "1 course", "640 courses". */
export const courses = (n: number) => `${n.toLocaleString('en-NG')} ${n === 1 ? 'course' : 'courses'}`;

/** Spec 0048: one sheet makes at most one draft, whatever its rows: the count an import reports is of the rows written. */
export const drafts = (n: number) => (n === 0 ? 'No draft curriculum' : 'A draft curriculum');

/** What an importer brings in, in words: its title, its counted noun, where its records live afterwards. */
export function recordsOf(importer: string) {
  if (importer === CURRICULUM_IMPORTER)
    return {
      title: 'Import a curriculum',
      count: drafts,
      all: 'the draft',
      where: 'See it on the programme’s page',
      href: '/workspace/programmes',
      adding: 'Making the draft…',
      checking: 'Checking every course against the catalogue and the programme’s levels…',
      since: 'Made',
    };
  if (importer === COURSE_IMPORTER)
    return {
      title: 'Import courses',
      count: courses,
      all: 'the courses',
      where: 'See them in Courses',
      href: '/workspace/courses',
      adding: 'Adding the courses…',
      checking: 'Checking every row against your units, levels and tags…',
      since: 'They’re in the catalogue from',
    };
  if (importer === PROGRAMME_IMPORTER)
    return {
      title: 'Import programmes',
      count: programmes,
      all: 'the programmes',
      where: 'See them in Programmes',
      href: '/workspace/programmes',
      adding: 'Adding the programmes…',
      checking: 'Checking every row against your qualifications, units and entry modes…',
      since: 'They’re in the catalogue from',
    };
  return importer === STAFF_IMPORTER
    ? { title: 'Import staff', count: staff, all: 'the staff', where: 'See them in Staff', href: '/workspace/staff', adding: 'Adding the staff…', checking: 'Checking every row against your units, ranks and offices…', since: 'They’re on the staff from' }
    : { title: 'Import units', count: units, all: 'the units', where: 'See them in the Structure', href: '/workspace/structure', adding: 'Adding the units…', checking: 'Checking every row against the structure…', since: 'They’re part of the structure from' };
}
export const rows = (n: number) => `${n.toLocaleString('en-NG')} ${n === 1 ? 'row' : 'rows'}`;

/** A 0-based column's letters, as the spreadsheet shows them: 0 → A, 26 → AA. */
export function columnName(i: number): string {
  let n = i + 1;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const when = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });
export const at = (iso: string) => when.format(new Date(iso));

/** Today in Lagos, as YYYY-MM-DD (the latest day an import may take effect). */
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());

/** A heading's key for matching it to a field: lower case, letters and digits, single spaces. */
export const headingKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
