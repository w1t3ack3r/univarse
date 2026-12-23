// Spec 0043 (P2-S2): the import framework's contract. An import is read, mapped, checked, previewed and committed;
// every row's outcome is shown before anything is written. Bodies are strict; what a mapping or a commit may not do is
// the use case's, answered with a stable code. Row notes are codes, with words in IMPORT_NOTE_MESSAGES.
import { z } from 'zod';
import { CurriculumEntryKind, CurriculumPeriod } from './curricula.js';
import { defineOperations, type PathParam } from './operation.js';
import { paged, PageQuery } from './pagination.js';

const Uuid = z.string().meta({ format: 'uuid' });
const Instant = z.string().meta({ format: 'date-time' });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).meta({ description: 'A calendar day, YYYY-MM-DD.' });
const ImporterKey = z.string().regex(/^[a-z][a-z0-9_]{1,30}(\.[a-z][a-z0-9_]{1,30})?$/);
const Column = z.number().int().min(0).max(255);

export const IMPORT_STATES = ['READING', 'MAPPING', 'VALIDATING', 'PREVIEW_READY', 'COMMITTING', 'DONE', 'FAILED', 'CANCELLED', 'EXPIRED'] as const;
export const ImportState = z.enum(IMPORT_STATES);
export const ImportRowOutcome = z.enum(['CREATE', 'EXISTS', 'SKIPPED', 'ERROR']);

// ─── The mapping (Q6, Q7): columns, the fixed clean-ups, value maps, and the org tree's two layouts.

export const Cleanup = z.enum(['collapse_spaces', 'upper_case', 'tidy_code']);
export const ValueMapEntry = z.object({ from: z.string().max(200), to: z.string().max(200).nullable() }).strict();
export const FieldMap = z
  .object({ column: Column, cleanups: z.array(Cleanup).max(3).optional(), values: z.array(ValueMapEntry).max(200).optional() })
  .strict();

const OrgListLayout = z
  .object({
    kind: z.literal('list'),
    name: FieldMap,
    code: FieldMap.optional(),
    parent: FieldMap.optional(),
    type: FieldMap.optional(),
    description: FieldMap.optional(),
    /** The type a unit takes when neither its type column nor its name gives one; without it, such a row is in error. */
    defaultTypeId: Uuid.optional(),
  })
  .strict();
const OrgLevelsLayout = z
  .object({
    kind: z.literal('levels'),
    levels: z
      .array(
        z
          .object({
            name: FieldMap,
            code: FieldMap.optional(),
            codeInName: z.boolean().optional(),
            typeId: Uuid,
          })
          .strict(),
      )
      .min(1)
      .max(8),
    type: FieldMap.optional(),
    description: FieldMap.optional(),
    fillDown: z.boolean().optional(),
  })
  .strict();
export const OrgImportLayout = z.discriminatedUnion('kind', [OrgListLayout, OrgLevelsLayout]);

/**
 * Spec 0044 Q23: the staff importer's columns. The staff number and the unit are needed; the name comes from its parts
 * (surname and first name) or from one full-name column, split as Q23 says. One column may feed more than one field, each
 * with its own value map (a roll's "Status" column mixing employment terms and leave).
 */
export const StaffImportLayout = z
  .object({
    kind: z.literal('staff'),
    staffNumber: FieldMap,
    title: FieldMap.optional(),
    surname: FieldMap.optional(),
    firstName: FieldMap.optional(),
    otherNames: FieldMap.optional(),
    fullName: FieldMap.optional(),
    email: FieldMap.optional(),
    phone: FieldMap.optional(),
    unit: FieldMap,
    category: FieldMap.optional(),
    cadre: FieldMap.optional(),
    rank: FieldMap.optional(),
    grade: FieldMap.optional(),
    employmentType: FieldMap.optional(),
    status: FieldMap.optional(),
    office: FieldMap.optional(),
    appointedFrom: FieldMap.optional(),
  })
  .strict();

/** Spec 0047 Q28: the programme importer's columns. `unitOtherwise` is read only where `unit` is empty. */
export const ProgrammeImportLayout = z
  .object({
    kind: z.literal('programmes'),
    name: FieldMap,
    qualification: FieldMap,
    unit: FieldMap,
    unitOtherwise: FieldMap.optional(),
    code: FieldMap.optional(),
    studyMode: FieldMap.optional(),
    /** The study mode of a row that gives none; full-time without it. */
    defaultStudyMode: z.enum(['FULL_TIME', 'PART_TIME', 'SANDWICH', 'DISTANCE']).optional(),
    duration: FieldMap,
    minDuration: FieldMap.optional(),
    maxDuration: FieldMap.optional(),
    entryMode: FieldMap.optional(),
    directEntryDuration: FieldMap.optional(),
    graduationUnits: FieldMap.optional(),
    firstSession: FieldMap.optional(),
    status: FieldMap.optional(),
    description: FieldMap.optional(),
  })
  .strict();

/** Spec 0047 Q28: the course importer's columns, for one sheet. */
export const CourseImportLayout = z
  .object({
    kind: z.literal('courses'),
    code: FieldMap,
    title: FieldMap,
    creditUnits: FieldMap,
    unit: FieldMap,
    unitOtherwise: FieldMap.optional(),
    level: FieldMap.optional(),
    semester: FieldMap.optional(),
    tag: FieldMap.optional(),
    status: FieldMap.optional(),
    description: FieldMap.optional(),
    /** Whether the sheet's struck-through rows are retired courses. While it has some and this isn't set, the commit waits. */
    struckRetired: z.boolean().optional(),
  })
  .strict();

/** Spec 0048 Q24: one block of a curriculum sheet's columns. Two blocks are two semesters side by side. */
const CurriculumBlock = z
  .object({ code: FieldMap, title: FieldMap.optional(), units: FieldMap.optional(), status: FieldMap.optional(), prerequisites: FieldMap.optional() })
  .strict();
const EntryKind = CurriculumEntryKind;

/**
 * Spec 0048 Q24: one sheet is one programme's draft, for a cohort. A course's level and semester come from a column (merged
 * down) or from the heading rows above it ("200 LEVEL — FIRST SEMESTER"); a heading inside a block's columns is that block's.
 */
export const CurriculumImportLayout = z
  .object({
    kind: z.literal('curriculum'),
    programmeId: Uuid,
    cohort: z.string().max(20).meta({ description: 'The first admission cohort it applies to: 2025/2026.' }),
    label: z.string().trim().min(1).max(20).optional().meta({ description: 'Left out: the next free for the cohort’s year.' }),
    blocks: z.array(CurriculumBlock).min(1).max(2),
    level: FieldMap.optional(),
    semester: FieldMap.optional(),
    /** Prerequisites listed on another sheet of the same file: a course's code and its prerequisites, below a header row. */
    prerequisiteSheet: z
      .object({ sheet: z.number().int().min(0).max(255), headerRow: z.number().int().min(1).max(1_000_000), code: Column, prerequisites: Column })
      .strict()
      .optional(),
    /** `/` between two codes: both (the default), or either. */
    slash: z.enum(['ALL', 'ONE_OF']).optional(),
    /** What the sheet's footnote says an asterisk on a code means. While some code has one and this isn't set, the commit waits. */
    asterisk: EntryKind.optional(),
    /** A course with no status: compulsory unless this says otherwise. */
    withoutStatus: EntryKind.optional(),
    /** Q10: where the file's units differ from the catalogue's, the person accepts the catalogue's. Until then, the commit waits. */
    catalogueUnits: z.literal(true).optional(),
    /** Q24: each level and period's elective bounds, stated before the draft is made. Until each has one, the commit waits. */
    electives: z
      .array(
        z
          .object({
            level: z.number().int().min(1).max(20),
            period: CurriculumPeriod,
            minCourses: z.number().int().min(0).max(60).nullable(),
            maxCourses: z.number().int().min(0).max(60).nullable(),
            minUnits: z.number().int().min(0).max(600).nullable(),
            maxUnits: z.number().int().min(0).max(600).nullable(),
          })
          .strict(),
      )
      .max(120)
      .optional(),
  })
  .strict();

/** Every importer's layout; each importer parses only its own kinds. */
export const ImportLayout = z.discriminatedUnion('kind', [
  OrgListLayout,
  OrgLevelsLayout,
  StaffImportLayout,
  ProgrammeImportLayout,
  CourseImportLayout,
  CurriculumImportLayout,
]);
export const IMPORT_LAYOUT_KINDS = ['list', 'levels', 'staff', 'programmes', 'courses', 'curriculum'] as const;

export const ImportMappingBody = z
  .object({
    /** The sheet's place in the file (0-based). */
    sheet: z.number().int().min(0).max(255),
    /** The header row's own number; data starts below it. */
    headerRow: z.number().int().min(1).max(1_000_000),
    layout: ImportLayout,
    /** Q6: keep this mapping for the next file with the same headers, under this name. */
    saveAs: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export const CreateImportBody = z.object({ importer: ImporterKey, fileId: Uuid }).strict();

export const CommitImportBody = z
  .object({
    /** Q10: when the import's records take effect; never later than today. */
    takesEffect: Day,
    /** Q10: skip the rows in error, and the rows that depend on them. */
    skipRowsInError: z.boolean(),
  })
  .strict();

export const ImportsQuery = z
  .object({ importer: ImporterKey.optional(), cursor: PageQuery.shape.cursor, limit: PageQuery.shape.limit })
  .strict();

export const ImporterTemplateQuery = z
  .object({ format: z.enum(['xlsx', 'csv']).optional().meta({ description: 'UniVarse’s own workbook (the default), or the headings alone as a CSV.' }) })
  .strict();

export const ImportRowsQuery = z
  .object({ outcome: ImportRowOutcome.optional(), cursor: PageQuery.shape.cursor, limit: PageQuery.shape.limit })
  .strict();

/** Spec 0044 Q23: confirm the proposed name splits, every one or the rows given. */
export const ConfirmImportNamesBody = z.union([
  z.object({ all: z.literal(true) }).strict(),
  z.object({ rows: z.array(z.number().int().min(1).max(1_000_000)).min(1).max(1000) }).strict(),
]);

// ─── Responses (as serialized)

const Counts = z
  .object({ rows: z.number().int(), toCreate: z.number().int(), existing: z.number().int(), skipped: z.number().int(), errors: z.number().int() })
  .strict();

export const ImportSheetInfo = z
  .object({ index: z.number().int(), name: z.string(), hidden: z.boolean(), rows: z.number().int(), formulasWithoutValue: z.number().int() })
  .strict();

export const ImporterField = z
  .object({ key: z.string(), label: z.string(), required: z.boolean(), synonyms: z.array(z.string()) })
  .strict();

export const ImporterView = z
  .object({
    key: ImporterKey,
    title: z.string(),
    maxRows: z.number().int(),
    fields: z.array(ImporterField),
    layouts: z.array(z.enum(IMPORT_LAYOUT_KINDS)),
  })
  .strict();
export const ImporterList = z.object({ data: z.array(ImporterView) }).strict();

export const ImportView = z
  .object({
    id: Uuid,
    importer: ImporterKey,
    state: ImportState,
    /** The file, for another import of it once this one has ended (a workbook's next sheet, spec 0047 Q28). */
    fileId: Uuid,
    fileName: z.string(),
    createdAt: Instant,
    createdBy: z.object({ id: Uuid, displayName: z.string() }).strict(),
    sheets: z.array(ImportSheetInfo).nullable(),
    /** `fromTemplate`: the file was the importer's own template filled in, so it was checked without a mapping step (Q-B2). */
    mapping: ImportMappingBody.omit({ saveAs: true }).extend({ fromTemplate: z.boolean().optional() }).nullable(),
    counts: Counts.nullable(),
    /** Q9: the same file was imported before, for the same importer. */
    sameFileBefore: z.object({ id: Uuid, at: Instant }).strict().nullable(),
    takesEffect: Day.nullable(),
    committedAt: Instant.nullable(),
    createdCount: z.number().int().nullable(),
    /** A code (Q15); its words are in ERROR_MESSAGES. */
    failure: z.string().nullable(),
    expiresAt: Instant,
    version: z.number().int(),
    /**
     * What holds the commit back, as counts: values not yet mapped and name splits not yet confirmed (spec 0044 Q23), and
     * struck-through rows nobody has said the meaning of (spec 0047 Q28). Null when nothing does.
     */
    held: z
      .object({
        values: z.number().int(),
        names: z.number().int(),
        struck: z.number().int(),
        /** Spec 0048 Q24: courses whose units differ from the catalogue's, codes marked with an asterisk, and elective groups without bounds. */
        units: z.number().int(),
        asterisk: z.number().int(),
        electives: z.number().int(),
        /** Spec 0048 Q24: the levels and periods whose electives wait for bounds, with their courses and units. Present while some do. */
        electiveGroups: z
          .array(z.object({ level: z.number().int(), period: CurriculumPeriod, courses: z.number().int(), units: z.number().int() }).strict())
          .optional(),
      })
      .strict()
      .nullable(),
    /** Spec 0044 Q24: a batched commit's progress. Null until one is planned. */
    batches: z.object({ total: z.number().int(), done: z.number().int() }).strict().nullable(),
  })
  .strict();
export const ImportList = paged(ImportView.omit({ sheets: true, mapping: true }));

export const ImportSheetView = z
  .object({
    sheet: ImportSheetInfo,
    /** The first 50 rows, as read: what the mapping screen shows. */
    rows: z.array(z.object({ n: z.number().int(), cells: z.array(z.string()) }).strict()),
    /** Q5: the suggested header row, or null when none looks like one. */
    suggestedHeaderRow: z.number().int().nullable(),
    /** Q6: the institution's saved mapping for these headers, when there is one. */
    savedMapping: z.object({ id: Uuid, name: z.string(), mapping: ImportMappingBody.omit({ saveAs: true }) }).strict().nullable(),
  })
  .strict();

export const ImportNote = z.object({ code: z.string(), detail: z.string().optional() }).strict();

/** Spec 0044 Q23, Q24: a staff row as it would be written. Contact details stay in the row's cells, never here. */
export const StaffRowPreview = z
  .object({
    staffNumber: z.string(),
    title: z.string().nullable(),
    surname: z.string().nullable(),
    firstName: z.string().nullable(),
    otherNames: z.string().nullable(),
    /** Where the name parts came from; `proposed` is a split the person confirms (`confirmed`). */
    nameFrom: z.enum(['columns', 'comma', 'capitals', 'proposed']).nullable(),
    confirmed: z.boolean(),
    unit: z.object({ id: Uuid, name: z.string() }).strict().nullable(),
    /** The first row of a person's group is their primary unit; a later one is a joint appointment. */
    primary: z.boolean(),
    rank: z.string().nullable(),
    cadre: z.string().nullable(),
    category: z.string().nullable(),
    employmentType: z.string().nullable(),
    status: z.string().nullable(),
    offices: z.array(
      z
        .object({
          office: z.string(),
          unit: z.object({ id: Uuid, name: z.string() }).strict().nullable(),
        })
        .strict(),
    ),
  })
  .strict();

/** Spec 0047 Q28: a programme as it would be written. */
export const ProgrammeRowPreview = z
  .object({
    code: z.string().nullable(),
    name: z.string(),
    qualification: z.string().nullable(),
    studyMode: z.enum(['FULL_TIME', 'PART_TIME', 'SANDWICH', 'DISTANCE']).nullable(),
    owner: z.object({ id: Uuid, name: z.string() }).strict().nullable(),
    normalSemesters: z.number().int().nullable(),
    minSemesters: z.number().int().nullable(),
    maxSemesters: z.number().int().nullable(),
    routes: z.array(z.object({ mode: z.string(), level: z.string(), durationSemesters: z.number().int() }).strict()),
    graduationUnits: z.number().int().nullable(),
    firstSession: z.string().nullable(),
    status: z.enum(['PLANNED', 'ACTIVE', 'PHASING_OUT', 'CLOSED']),
  })
  .strict();

/** Spec 0047 Q28: a course as it would be written. `struck`: its code or title is struck through in the file. */
export const CourseRowPreview = z
  .object({
    code: z.string(),
    title: z.string().nullable(),
    creditUnits: z.number().int().nullable(),
    level: z.string().nullable(),
    semester: z.number().int().nullable(),
    owner: z.object({ id: Uuid, name: z.string() }).strict().nullable(),
    tags: z.array(z.string()),
    status: z.enum(['ACTIVE', 'RETIRED']),
    struck: z.boolean(),
  })
  .strict();

/** Spec 0048 Q24: a curriculum row's courses as they would be entered (two, side by side), or the heading it is. */
export const CurriculumRowPreview = z
  .object({
    entries: z.array(
      z
        .object({
          code: z.string(),
          title: z.string().nullable(),
          units: z.number().int().nullable(),
          level: z.number().int().nullable(),
          period: CurriculumPeriod.nullable(),
          kind: EntryKind.nullable(),
          asterisk: z.boolean(),
          prerequisites: z.array(z.string()),
        })
        .strict(),
    ),
    heading: z.object({ level: z.number().int().nullable(), period: CurriculumPeriod.nullable() }).strict().nullable(),
  })
  .strict();

export const ImportRowView = z
  .object({
    n: z.number().int(),
    outcome: ImportRowOutcome,
    cells: z.array(z.string()),
    unit: z
      .object({ name: z.string(), code: z.string().nullable(), typeId: Uuid.nullable(), typeFrom: z.enum(['column', 'name', 'level', 'default']).nullable() })
      .strict()
      .nullable(),
    /** Spec 0044: a staff row's preview (null for another importer's row). */
    staff: StaffRowPreview.nullable(),
    /** Spec 0047: a programme's row, or a course's (null for another importer's row). */
    programme: ProgrammeRowPreview.nullable(),
    course: CourseRowPreview.nullable(),
    /** Spec 0048: a curriculum sheet's row (null for another importer's row). */
    curriculum: CurriculumRowPreview.nullable(),
    errors: z.array(ImportNote),
    warnings: z.array(ImportNote),
  })
  .strict();
export const ImportRowPage = paged(ImportRowView);

/**
 * Spec 0044 Q23: each distinct value of a mapped catalogue field, as the bridge lists it. `exact`: one of the
 * institution's entries as written; `mapped`: a value map makes it one (or empties it: `to` null); `suggested`: not an
 * entry, and UniVarse is certain which one is meant (a rank's other title or abbreviation): the person accepts it;
 * `unknown`: the person maps it. A `suggested` or `unknown` value holds the commit.
 */
export const IMPORT_VALUE_FIELDS = [
  'unit',
  'category',
  'cadre',
  'rank',
  'grade',
  'employmentType',
  'status',
  'office',
  // Spec 0047: the programme and course importers' lists.
  'unitOtherwise',
  'qualification',
  'studyMode',
  'entryMode',
  'level',
  'semester',
  'tag',
] as const;
export const ImportValueRow = z
  .object({
    field: z.enum(IMPORT_VALUE_FIELDS),
    value: z.string(),
    rows: z.number().int(),
    status: z.enum(['exact', 'mapped', 'suggested', 'unknown']),
    /** What it resolves to (the entry's name, or the unit's), or null. */
    to: z.string().nullable(),
    suggestion: z.string().nullable(),
  })
  .strict();
export const ImportValueList = z.object({ data: z.array(ImportValueRow) }).strict();

export const ImportMappingRow = z
  .object({ id: Uuid, importer: ImporterKey, name: z.string(), savedAt: Instant, savedBy: z.object({ id: Uuid, displayName: z.string() }).strict() })
  .strict();
export const ImportMappingList = z.object({ data: z.array(ImportMappingRow) }).strict();

// ─── The words for a row's notes (Q15: the report and the screens build them from the code).

export const IMPORT_NOTE_MESSAGES = {
  'import.row.no_name': 'No name: a title, a note or a total row, not a unit.',
  'import.org.exists_named': 'Already in UniVarse under another name; the import leaves it as it is.',
  'import.org.exists_elsewhere': 'Already in UniVarse under another unit; the import doesn’t move it.',
  'import.org.exists_typed': 'Already in UniVarse as another type; the import doesn’t change it.',
  'import.org.exists_archived': 'Already in UniVarse, archived; the import doesn’t restore it.',
  'import.org.type_unknown': 'Not one of the institution’s unit types.',
  'import.org.type_missing': 'No type: choose one from the Type list.',
  'import.org.code_twice': 'This code is given to another unit earlier in the file.',
  'import.org.parent_unknown': 'The unit it sits under isn’t in the file or in UniVarse.',
  'import.org.parent_ambiguous': 'More than one unit has that name; give its code instead.',
  'import.org.parent_cycle': 'The units named as each other’s parents go round in a circle.',
  'import.org.parent_in_error': 'The unit it sits under can’t be imported.',
  'import.org.out_of_scope': 'Not in your part of the structure.',
  'org.unit.type_archived': 'That unit type is archived.',
  'org.unit.parent_not_active': 'It would sit under a unit that isn’t active.',
  'org.unit.type_not_allowed': 'That type of unit can’t sit there.',
  'org.unit.too_deep': 'The tree can’t go that many levels below the institution.',
  'org.unit.too_many': 'The institution would pass its limit of units.',
  'org.unit.code_invalid': 'A code is 2 to 12 letters and digits, starting with a letter.',
  'import.row.changed_meanwhile':
    'Changed since the check: someone else added this record, or a rule now refuses the row.',
  // Spec 0044 (P2-S3): the staff importer's notes.
  'import.staff.no_number':
    'No staff number: a heading, a vacancy, a note or a total row, not a person.',
  'import.staff.number_invalid':
    'A staff number has 2 to 30 letters, digits, slashes, dots or hyphens.',
  'import.staff.number_used':
    'That staff number was someone else’s; a staff number is never reused.',
  'import.staff.exists':
    'Already in UniVarse; the import leaves them as they are. Changes are made on their staff page.',
  'import.staff.exists_differs':
    'Already in UniVarse with different details; the import doesn’t change them.',
  'import.staff.group_disagrees':
    'Listed more than once with different details: only the unit and the office may differ.',
  'import.staff.group_in_error':
    'Another row for the same person can’t be imported, so neither can this one.',
  'import.staff.listed_twice': 'Listed twice in the same unit; it’s read once.',
  'import.staff.name_missing': 'No name.',
  'import.staff.name_one_word': 'A name needs a surname and a first name.',
  'import.staff.name_to_confirm':
    'UniVarse isn’t sure which part is the surname: confirm the proposed split.',
  'import.staff.name_long': 'A name part is longer than 80 characters.',
  'import.staff.title_long': 'A title is at most 30 characters.',
  'import.staff.unit_missing': 'No unit.',
  'import.staff.unit_unknown': 'Not a unit in UniVarse, by code or by name.',
  'import.staff.unit_ambiguous': 'More than one unit has that name; give its code instead.',
  'import.staff.unit_root':
    'A staff member belongs to a unit within the institution, not the institution itself.',
  'import.staff.unit_inactive': 'That unit isn’t active.',
  'import.staff.value_unmapped':
    'A value that isn’t one of the institution’s entries: map it, or map it to nothing.',
  'import.staff.catalogue_archived': 'That entry is archived.',
  'import.staff.rank_cadre': 'That rank isn’t in that cadre.',
  'import.staff.cadre_category': 'That cadre isn’t in that category.',
  'import.staff.email_invalid': 'Not an email address.',
  'import.staff.email_twice': 'Another person in the file has this email address.',
  'import.staff.email_taken': 'Someone in UniVarse already uses this email address.',
  'import.staff.phone_invalid':
    'Not a phone number: give it with its country code, or as a Nigerian number starting with 0.',
  'import.staff.date_invalid': 'Not a date: give it as YYYY-MM-DD.',
  'import.staff.office_unplaced':
    'This office can’t be held at that unit, or at any unit above it.',
  'import.staff.out_of_scope': 'Not in your part of the structure.',
  'import.staff.office_not_permitted': 'You can’t make appointments there.',
  'staff.appointment.office_held': 'Someone else holds this office there on those dates.',
  'staff.appointment.office_archived': 'That office is archived.',
  'staff.appointment.too_far': 'An appointment starts within a year.',
  'staff.appointment.self':
    'Nobody appoints themselves: ask another person who can make appointments.',
  'staff.appointment.separated': 'Someone separated from the institution can’t be appointed.',
  'staff.appointment.unit_type': 'This office isn’t held in that kind of unit.',
  'staff.appointment.unit_inactive': 'That unit isn’t active.',
  // Spec 0047 (P2-S4): the programme and course importers' notes.
  'import.catalogue.unit_missing': 'No department or other unit to own it.',
  'import.catalogue.unit_unknown': 'Not a unit in UniVarse, by code or by name.',
  'import.catalogue.unit_ambiguous': 'More than one unit has that name; give its code instead.',
  'import.catalogue.out_of_scope': 'Not in your part of the structure.',
  'import.catalogue.value_unmapped': 'A value that isn’t one of the institution’s entries: map it, or map it to nothing.',
  'import.catalogue.entry_archived': 'That entry is archived.',
  'import.catalogue.description_long': 'The description is too long.',
  'import.catalogue.listed_twice': 'Listed more than once with the same details; it’s added once.',
  'import.catalogue.listed_differs': 'Listed more than once with different details. Correct the file, so the rows agree.',
  'import.programme.no_name': 'No programme name, or nothing else in the row: a heading, a note or a total row.',
  'import.programme.no_qualification': 'No qualification.',
  'import.programme.name_long': 'A programme’s name is at most 160 characters.',
  'import.programme.award_differs': 'The name starts with another qualification than the row’s own.',
  'import.programme.no_duration': 'No duration.',
  'import.programme.duration_unread': 'Not a duration: write 4 years, 18 months or 3 semesters.',
  'import.programme.units_invalid': 'The units to graduate are a whole number from 1 to 999.',
  'import.programme.entry_level_assumed': 'The file doesn’t give this entry mode’s level. Check the level UniVarse will use.',
  'import.programme.exists': 'Already in UniVarse; the import leaves it as it is. Changes are made on its page.',
  'import.programme.exists_differs': 'Already in UniVarse with different details; the import doesn’t change it.',
  'import.programme.code_used': 'That code was another programme’s; a code is never reused.',
  'import.course.no_code': 'No course code: a heading, a note or a total row, not a course.',
  'import.course.code_missing': 'No course code.',
  'import.course.no_title': 'No course title.',
  'import.course.title_long': 'A course’s title is at most 200 characters.',
  'import.course.no_units': 'No credit units.',
  'import.course.too_many_tags': 'A course has at most 20 tags.',
  'import.course.struck': 'Struck through in the file: say whether that means a retired course.',
  'import.course.struck_retired': 'Struck through in the file; added as a retired course.',
  'import.course.struck_ignored': 'Struck through in the file; added as any other course.',
  'import.course.exists': 'Already in UniVarse; the import leaves it as it is. Changes are made on its page.',
  'import.course.exists_differs': 'Already in UniVarse with different details; the import doesn’t change it.',
  // Spec 0048 Q24: a curriculum sheet.
  'import.curriculum.heading': 'A heading: the level or semester of the courses below it.',
  'import.curriculum.not_a_course': 'No course code: a column heading, a note or a total row, not a course.',
  'import.curriculum.code_invalid': 'Not a course code. A code is letters, then digits, such as CSC 101.',
  'import.curriculum.course_unknown': 'Not in the course catalogue. Add the course there first, or skip this row.',
  'import.curriculum.course_retired': 'A retired course: a curriculum names only current courses.',
  'import.curriculum.course_twice': 'Already listed above: a course is in a curriculum once.',
  'import.curriculum.no_level': 'No level: neither a column nor a heading above says which.',
  'import.curriculum.level_unread': 'Not one of the programme’s levels. Map the value, or check the heading above.',
  'import.curriculum.no_semester': 'No semester: neither a column nor a heading above says which.',
  'import.curriculum.semester_unread': 'Not a semester, nor one of the institution’s special periods. Map the value.',
  'import.curriculum.status_unread': 'Not a status UniVarse knows (compulsory, required or elective). Map the value.',
  'import.curriculum.units_differ': 'The file’s units differ from the catalogue’s. The curriculum takes the catalogue’s; say you accept that.',
  'import.curriculum.title_differs': 'The file’s title differs from the catalogue’s. The catalogue’s is used.',
  'import.curriculum.asterisk': 'Marked with an asterisk: say what the sheet’s asterisk means.',
  'import.curriculum.prerequisite_unread': 'A prerequisite that isn’t a course code. It’s left out; add it on the version’s page.',
  'import.curriculum.prerequisite_unknown': 'A prerequisite that isn’t in the course catalogue. It’s left out.',
  'import.curriculum.prerequisite_cycle': 'Its prerequisites lead back to itself.',
  'import.curriculum.electives_unbounded': 'Electives: say how many courses or units a student takes in this level and semester.',
  'import.curriculum.electives_unreachable': 'The electives here can’t meet the bounds given for them.',
  'import.curriculum.contents_invalid': 'The draft these rows make isn’t valid.',
  'import.curriculum.exists': 'A version of this programme for this cohort already holds these courses; nothing new is made.',
  'catalogue.session_invalid': 'Write a session as two years in a row, such as 2025/2026.',
  'catalogue.programme.code_invalid': 'A programme code is 2 to 20 letters, digits and hyphens, such as BSC-CSC.',
  'catalogue.programme.owner_kind': 'A programme belongs to an academic or research unit, usually a department.',
  'catalogue.programme.owner_inactive': 'That unit isn’t active.',
  'catalogue.programme.duration_invalid': 'A duration is from 1 to 30 semesters.',
  'catalogue.programme.duration_order': 'The minimum can’t be longer than the normal duration, nor the normal longer than the maximum.',
  'catalogue.programme.too_few_levels': 'The qualification doesn’t have enough levels for that duration.',
  'catalogue.programme.entry_mode_family': 'That entry mode isn’t for this qualification.',
  'catalogue.programme.entry_level_invalid': 'That entry mode would enter at a level the programme doesn’t have.',
  'catalogue.programme.route_duration_invalid': 'An entry mode takes from 1 semester to the programme’s normal duration.',
  'catalogue.programme.not_ready': 'It can’t start as an active programme.',
  'catalogue.programme.limit_reached': 'The institution would pass its limit of programmes.',
  'catalogue.course.code_invalid': 'A course code is 2 to 6 letters, then 2 to 4 digits, and a last letter if it has one, such as CSC 101.',
  'catalogue.course.units_invalid': 'Credit units are a whole number from 0 to 60.',
  'catalogue.course.owner_root': 'A course belongs to a unit, not to the institution as a whole.',
  'catalogue.course.owner_inactive': 'That unit isn’t active.',
  'catalogue.course.limit_reached': 'The institution would pass its limit of courses.',
} as const;
export type ImportNoteCode = keyof typeof IMPORT_NOTE_MESSAGES;
export const importNoteMessage = (code: string): string =>
  Object.hasOwn(IMPORT_NOTE_MESSAGES, code) ? IMPORT_NOTE_MESSAGES[code as ImportNoteCode] : 'This row can’t be imported.';

// ─── Operations

const importId: PathParam = {
  schema: z.string().meta({ format: 'uuid' }),
  description: 'The import’s id. A malformed id, an unknown one, or another person’s import you can’t see is 404.',
  invalid: { status: 404, code: 'resource.not_found' },
};
const importerKey: PathParam = {
  schema: ImporterKey,
  description: 'The importer’s key (`org.units`). An unknown one, or one you may not use, is 404.',
  invalid: { status: 404, code: 'resource.not_found' },
};
const mappingId: PathParam = {
  schema: z.string().meta({ format: 'uuid' }),
  description: 'The saved mapping’s id. An unknown one is 404.',
  invalid: { status: 404, code: 'resource.not_found' },
};
const sheetIndex: PathParam = {
  schema: z.string().regex(/^\d{1,3}$/),
  description: 'The sheet’s place in the file (0-based). One the file doesn’t have is 404.',
  invalid: { status: 404, code: 'resource.not_found' },
};

export const ImportOps = defineOperations({
  listImporters: { operationId: 'listImporters', summary: 'The importers you may use, with their fields', tag: 'imports', success: 200, response: ImporterList },
  getImporterTemplate: {
    operationId: 'getImporterTemplate',
    summary: 'The importer’s template to fill in: UniVarse’s workbook for this institution, or its headings as a CSV',
    tag: 'imports',
    params: { key: importerKey },
    query: ImporterTemplateQuery,
    success: 200,
    binary: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv'],
  },
  createImport: {
    operationId: 'createImport',
    summary: 'Start an import from an uploaded file (clean, yours, uploaded for an import)',
    tag: 'imports',
    body: CreateImportBody,
    success: 202,
    response: ImportView,
    etag: true,
    rateLimit: 'import',
    errors: { 404: ['import.importer_unknown', 'import.file_not_found'], 409: ['import.file_not_ready', 'import.file_in_use'], 422: ['import.file_not_import'] },
  },
  listImports: { operationId: 'listImports', summary: 'Imports you made, or every import of an importer you may use across the institution', tag: 'imports', query: ImportsQuery, success: 200, response: ImportList },
  getImport: { operationId: 'getImport', summary: 'One import, with its ETag', tag: 'imports', params: { id: importId }, success: 200, response: ImportView, etag: true },
  getImportSheet: {
    operationId: 'getImportSheet',
    summary: 'A sheet’s first 50 rows, the suggested header row and any saved mapping for its headers',
    tag: 'imports',
    params: { id: importId, sheet: sheetIndex },
    success: 200,
    response: ImportSheetView,
    errors: { 409: ['import.wrong_state'] },
  },
  mapImport: {
    operationId: 'mapImport',
    summary: 'Set the mapping and check every row (If-Match required)',
    tag: 'imports',
    params: { id: importId },
    body: ImportMappingBody,
    success: 202,
    response: ImportView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['import.wrong_state'], 422: ['import.mapping_invalid'] },
  },
  listImportRows: {
    operationId: 'listImportRows',
    summary: 'The preview: each row’s outcome, by outcome',
    tag: 'imports',
    params: { id: importId },
    query: ImportRowsQuery,
    success: 200,
    response: ImportRowPage,
    errors: { 409: ['import.wrong_state'] },
  },
  getImportReport: {
    operationId: 'getImportReport',
    summary: 'The rows in error and their messages, as a CSV (formulas neutralised)',
    tag: 'imports',
    params: { id: importId },
    success: 200,
    binary: ['text/csv'],
    errors: { 409: ['import.wrong_state'] },
  },
  listImportValues: {
    operationId: 'listImportValues',
    summary:
      'Each distinct value of the mapped catalogue fields, and what it resolves to (spec 0044 Q23)',
    tag: 'imports',
    params: { id: importId },
    success: 200,
    response: ImportValueList,
    errors: { 409: ['import.wrong_state'] },
  },
  confirmImportNames: {
    operationId: 'confirmImportNames',
    summary:
      'Confirm the proposed name splits, every one or the rows given (If-Match required; spec 0044 Q23)',
    tag: 'imports',
    params: { id: importId },
    body: ConfirmImportNamesBody,
    success: 200,
    response: ImportView,
    etag: true,
    ifMatch: true,
    errors: { 409: ['import.wrong_state'] },
  },
  commitImport: {
    operationId: 'commitImport',
    summary: 'Write the preview (Idempotency-Key and If-Match required; step-up)',
    tag: 'imports',
    params: { id: importId },
    body: CommitImportBody,
    success: 202,
    response: ImportView,
    etag: true,
    ifMatch: true,
    rateLimit: 'import',
    errors: {
      409: ['import.wrong_state', 'import.commit_busy', 'import.key_reused'],
      422: [
        'import.has_errors',
        'import.nothing_to_commit',
        'import.values_unmapped',
        'import.names_unconfirmed',
        'import.struck_unanswered',
        'import.units_unanswered',
        'import.asterisk_unanswered',
        'import.electives_unbounded',
        'org.unit.effective_date_invalid',
        'org.unit.effective_date_future',
      ],
    },
  },
  cancelImport: {
    operationId: 'cancelImport',
    summary:
      'Cancel an import before it’s committed, or a batched commit between two batches (the batches written stay)',
    tag: 'imports',
    params: { id: importId },
    success: 200,
    response: ImportView,
    etag: true,
    errors: { 409: ['import.wrong_state'] },
  },
  listImportMappings: { operationId: 'listImportMappings', summary: 'The institution’s saved mappings for the importers you may use', tag: 'imports', success: 200, response: ImportMappingList },
  deleteImportMapping: { operationId: 'deleteImportMapping', summary: 'Forget a saved mapping', tag: 'imports', params: { id: mappingId }, success: 204 },
});
