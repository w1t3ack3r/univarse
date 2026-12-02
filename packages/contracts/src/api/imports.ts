// Spec 0043 (P2-S2): the import framework's contract. An import is read, mapped, checked, previewed and committed;
// every row's outcome is shown before anything is written. Bodies are strict; what a mapping or a commit may not do is
// the use case's, answered with a stable code. Row notes are codes, with words in IMPORT_NOTE_MESSAGES.
import { z } from 'zod';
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

export const OrgImportLayout = z.discriminatedUnion('kind', [
  z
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
    .strict(),
  z
    .object({
      kind: z.literal('levels'),
      levels: z
        .array(z.object({ name: FieldMap, code: FieldMap.optional(), codeInName: z.boolean().optional(), typeId: Uuid }).strict())
        .min(1)
        .max(8),
      type: FieldMap.optional(),
      description: FieldMap.optional(),
      fillDown: z.boolean().optional(),
    })
    .strict(),
]);

export const ImportMappingBody = z
  .object({
    /** The sheet's place in the file (0-based). */
    sheet: z.number().int().min(0).max(255),
    /** The header row's own number; data starts below it. */
    headerRow: z.number().int().min(1).max(1_000_000),
    layout: OrgImportLayout,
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
  .object({ key: ImporterKey, title: z.string(), maxRows: z.number().int(), fields: z.array(ImporterField), layouts: z.array(z.enum(['list', 'levels'])) })
  .strict();
export const ImporterList = z.object({ data: z.array(ImporterView) }).strict();

export const ImportView = z
  .object({
    id: Uuid,
    importer: ImporterKey,
    state: ImportState,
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
export const ImportRowView = z
  .object({
    n: z.number().int(),
    outcome: ImportRowOutcome,
    cells: z.array(z.string()),
    unit: z
      .object({ name: z.string(), code: z.string().nullable(), typeId: Uuid.nullable(), typeFrom: z.enum(['column', 'name', 'level', 'default']).nullable() })
      .strict()
      .nullable(),
    errors: z.array(ImportNote),
    warnings: z.array(ImportNote),
  })
  .strict();
export const ImportRowPage = paged(ImportRowView);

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
    rateLimit: 'export/import',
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
    rateLimit: 'export/import',
    errors: {
      409: ['import.wrong_state', 'import.commit_busy', 'import.key_reused'],
      422: ['import.has_errors', 'import.nothing_to_commit', 'org.unit.effective_date_invalid', 'org.unit.effective_date_future'],
    },
  },
  cancelImport: {
    operationId: 'cancelImport',
    summary: 'Cancel an import before it’s committed',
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
