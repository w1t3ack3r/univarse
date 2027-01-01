// Spec 0051 Q21 to Q23: what staff read about an institution's import, from its group, its state and its fixed codes.
// Whose move it is comes first: most imports that look stuck are waiting for someone at the institution.
import { IMPORT_FAILURE_TEXT, IMPORTER_LABELS, type PlatformImport, type PlatformInboxItem } from '@univarse/contracts';

export const importerLabel = (importer: string): string => IMPORTER_LABELS[importer] ?? importer;

const count = new Intl.NumberFormat('en-NG');
/** A count, or a dash while there's nothing to count yet. */
export const counted = (n: number | null): string => (n === null ? '–' : count.format(n));

export const IMPORT_GROUP: Readonly<Record<PlatformImport['group'], string>> = {
  attention: 'Needs attention',
  working: 'Working',
  waiting: 'Waiting for the institution',
  finished: 'Finished',
};

export const IMPORT_STATE: Readonly<Record<PlatformImport['state'], string>> = {
  READING: 'Reading the file',
  MAPPING: 'Columns to match',
  VALIDATING: 'Checking the rows',
  PREVIEW_READY: 'Preview to confirm',
  COMMITTING: 'Adding the records',
  DONE: 'Done',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
};

type Standing = Pick<PlatformImport, 'state' | 'group' | 'paused' | 'failure' | 'toCreate' | 'created' | 'batches' | 'batchesDone'>;

function progress(i: Standing): string {
  if (i.state !== 'COMMITTING' || i.batches === null) return IMPORT_STATE[i.state];
  return `Adding the records: ${count.format(i.batchesDone)} of ${count.format(i.batches)} batches written`;
}

/** Where an import stands: a word for the chip, and a line that says what that means. */
export function standing(i: Standing): { label: string; tone: string; line: string } {
  if (i.paused) return { label: 'Paused', tone: 'pc-status--none', line: 'It goes on when the institution is served again' };
  switch (i.state) {
    case 'FAILED':
      return {
        label: 'Failed',
        tone: 'pc-status--off',
        line: `${i.failure ? IMPORT_FAILURE_TEXT[i.failure] : 'The reason wasn’t recorded'}${i.created ? '. What it had added stays' : ''}`,
      };
    case 'READING':
    case 'VALIDATING':
    case 'COMMITTING':
      return i.group === 'attention' ? { label: 'Stuck', tone: 'pc-status--off', line: `${progress(i)}. Nothing has changed for 10 minutes` } : { label: 'Working', tone: 'pc-status--wait', line: progress(i) };
    case 'MAPPING':
      return { label: 'Waiting', tone: 'pc-status--none', line: 'The institution has columns to match' };
    case 'PREVIEW_READY':
      return { label: 'Waiting', tone: 'pc-status--none', line: `The institution has a preview to confirm${i.toCreate === null ? '' : i.toCreate === 0 ? ', with nothing new in it' : `, with ${count.format(i.toCreate)} new`}` };
    case 'DONE':
      return { label: 'Done', tone: 'pc-status--on', line: 'Everything it set out to add is in' };
    case 'CANCELLED':
      return { label: 'Cancelled', tone: 'pc-status--none', line: `The institution cancelled it${i.created ? '. What it had added stays' : ''}` };
    case 'EXPIRED':
      return { label: 'Expired', tone: 'pc-status--none', line: 'The institution didn’t finish it within 7 days' };
  }
}

/** The inbox's words for an import that needs attention. */
export function attentionText(i: Extract<PlatformInboxItem, { type: 'import_attention' }>): { title: string; why: string } {
  const where = i.tenant.name ?? i.tenant.slug ?? 'An institution';
  const what = importerLabel(i.importer).toLowerCase();
  return i.reason === 'stuck'
    ? { title: `${where}: an import of ${what} is stuck`, why: 'Nothing has changed for 10 minutes. Check that the worker is running.' }
    : { title: `${where}: an import of ${what} failed`, why: `${i.failure ? IMPORT_FAILURE_TEXT[i.failure] : 'The reason wasn’t recorded'}. The institution can start it again.` };
}

/** The Imports page's filters, as its address holds them: a filtered page can be reloaded or shared. */
export interface ImportFilters {
  readonly q: string;
  readonly importer: string;
  /** `group:attention`, `state:FAILED`, or '' for any. One choice on the page; two parameters in the API. */
  readonly standing: string;
}

export function readFilters(p: { get(name: string): string | null }): ImportFilters {
  const [group, state] = [p.get('group'), p.get('state')];
  return { q: p.get('q') ?? '', importer: p.get('importer') ?? '', standing: state ? `state:${state}` : group ? `group:${group}` : '' };
}

export function writeFilters(f: ImportFilters): string {
  const s = new URLSearchParams();
  if (f.q.trim()) s.set('q', f.q.trim());
  if (f.importer) s.set('importer', f.importer);
  const at = f.standing.indexOf(':');
  if (at > 0) s.set(f.standing.slice(0, at), f.standing.slice(at + 1));
  return s.toString();
}
