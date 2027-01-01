// Spec 0051 Q22: every code an import can fail with. The worker copies nothing else to the platform, so a text that
// reached an import's `failure` by mistake (a file's name, a value, an error's message) stops here. A test holds this
// list to the codes the importer's own code writes.
export const IMPORT_FAILURES = [
  'import.failed',
  'import.importer_unavailable',
  'import.committer_inactive',
  'import.committer_not_permitted',
  'import.file.not_utf8',
  'import.file.not_text',
  'import.file.too_many_rows',
  'import.file.too_many_sheets',
  'import.file.too_wide',
  'import.file.zip_limits',
  'import.file.encrypted',
  'import.file.doctype',
  'import.file.macros',
  'import.file.not_workbook',
  'import.file.malformed',
] as const;
export type ImportFailure = (typeof IMPORT_FAILURES)[number];

/** The code if it's one of ours; otherwise the plain "it failed". */
export const importFailure = (code: string | null): ImportFailure => IMPORT_FAILURES.find((c) => c === code) ?? 'import.failed';
