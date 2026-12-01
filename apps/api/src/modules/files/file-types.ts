// Spec 0010 FU5: content checks. Pure functions: the type is detected from the actual bytes; the
// declared MIME type and the file name's extension must agree with it.

export const MAX_FILE_BYTES = 5 * 1024 * 1024; // "5 MB" (docs/08 §7, spec 0010 D3)
/** Spec 0043 Q2: an import's file, "import file 20 MB" (docs/08 §7). */
export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export type DocumentType = 'application/pdf' | 'image/png' | 'image/jpeg';
export type ImportType = 'text/csv' | typeof XLSX_MIME;
export type AllowedType = DocumentType | ImportType;
/** What an upload is for: an own document (spec 0010) or an import's file (spec 0043). Each has its own types. */
export type UploadPurpose = 'document' | 'import';

const EXTENSIONS: Record<UploadPurpose, Partial<Record<AllowedType, readonly string[]>>> = {
  document: { 'application/pdf': ['pdf'], 'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'] },
  import: { 'text/csv': ['csv'], [XLSX_MIME]: ['xlsx'] },
};

export const isAllowedType = (mime: string, purpose: UploadPurpose = 'document'): mime is AllowedType => Object.hasOwn(EXTENSIONS[purpose], mime);
export const maxBytesFor = (purpose: UploadPurpose): number => (purpose === 'import' ? IMPORT_MAX_BYTES : MAX_FILE_BYTES);

const startsWith = (buf: Uint8Array, sig: readonly number[]) => sig.every((b, i) => buf[i] === b);

/** The type the bytes actually are, from magic numbers; null when it isn't one the purpose allows. */
export function detectType(buf: Uint8Array, purpose: UploadPurpose = 'document'): AllowedType | null {
  if (purpose === 'import') {
    // An XLSX is a ZIP (its workbook is checked by the import's reader, ADR-040); a CSV has no magic number, so it
    // must be UTF-8 text with no NUL.
    if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04])) return XLSX_MIME;
    if (buf.includes(0)) return null;
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buf);
      return 'text/csv';
    } catch {
      return null;
    }
  }
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'; // %PDF-
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  return null;
}

const extensionOf = (name: string) => (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] ?? '').toLowerCase();

/** At the slot: the declared type is allowed for the purpose and the name's extension matches it. */
export function declaredTypeProblem(name: string, mime: string, purpose: UploadPurpose = 'document'): 'type_not_allowed' | 'type_mismatch' | null {
  if (!isAllowedType(mime, purpose)) return 'type_not_allowed';
  return (EXTENSIONS[purpose][mime] ?? []).includes(extensionOf(name)) ? null : 'type_mismatch';
}

/** After upload: what the bytes are must equal what was declared, among the purpose's types. */
export function contentProblem(buf: Uint8Array, declared: string, purpose: UploadPurpose = 'document'): { detected: AllowedType | null; problem: 'type_not_allowed' | 'type_mismatch' | null } {
  const detected = detectType(buf, purpose);
  if (!detected) return { detected, problem: 'type_not_allowed' };
  return { detected, problem: detected === declared ? null : 'type_mismatch' };
}

/**
 * A display name safe for storage and for `Content-Disposition`: no path parts, no control
 * characters, bounded length. The original stays only as metadata, never as a storage key.
 */
export function sanitiseFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const clean = base.replace(/[\u0000-\u001f\u007f"<>|*?:]/g, '').replace(/\s+/g, ' ').trim();
  const bounded = clean.length > 120 ? `${clean.slice(0, 100)}…${clean.slice(-15)}` : clean;
  return bounded || 'document';
}

/** RFC 6266/5987: `attachment; filename="ascii"; filename*=UTF-8''pct-encoded`. */
export function contentDisposition(name: string): string {
  const safe = sanitiseFileName(name);
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}
