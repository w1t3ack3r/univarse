import { describe, expect, it } from 'vitest';
import { attentionText, counted, readFilters, standing, writeFilters } from './imports';

const base = { state: 'DONE', group: 'finished', paused: false, failure: null, toCreate: null, created: null, batches: null, batchesDone: 0 } as const;

describe('imports in the console (spec 0051 Q23)', () => {
  it('says whose move it is', () => {
    expect(standing({ ...base, state: 'MAPPING', group: 'waiting' })).toMatchObject({ label: 'Waiting', line: 'The institution has columns to match' });
    expect(standing({ ...base, state: 'PREVIEW_READY', group: 'waiting', toCreate: 1204 }).line).toBe('The institution has a preview to confirm, with 1,204 new');
    expect(standing({ ...base, state: 'PREVIEW_READY', group: 'waiting', toCreate: 0 }).line).toBe('The institution has a preview to confirm, with nothing new in it');
    expect(standing({ ...base, state: 'COMMITTING', group: 'working', batches: 12, batchesDone: 3 })).toMatchObject({ label: 'Working', line: 'Adding the records: 3 of 12 batches written' });
  });

  it('tells a stuck import from a working one by its group, and a paused one from both', () => {
    const adding = { ...base, state: 'COMMITTING', batches: 12, batchesDone: 3 } as const;
    expect(standing({ ...adding, group: 'attention' })).toMatchObject({ label: 'Stuck', line: 'Adding the records: 3 of 12 batches written. Nothing has changed for 10 minutes' });
    expect(standing({ ...adding, group: 'working', paused: true }).label).toBe('Paused');
  });

  it('says why one failed, and when nobody recorded it', () => {
    const failed = { ...base, state: 'FAILED', group: 'attention' } as const;
    expect(standing({ ...failed, failure: 'import.file.encrypted' }).line).toBe('The workbook is password-protected');
    expect(standing({ ...failed, failure: 'import.committer_inactive', created: 300 }).line).toMatch(/can’t be used now\. What it had added stays$/);
    expect(standing(failed).line).toBe('The reason wasn’t recorded');
  });

  it('shows a dash where there is nothing to count yet, and zero as zero', () => {
    expect([counted(null), counted(0), counted(50_000)]).toEqual(['–', '0', '50,000']);
  });

  it('names the institution and what to do in the inbox', () => {
    const item = { type: 'import_attention', importId: 'x', tenant: { id: 't', slug: 'demo', name: 'DEMO' }, importer: 'staff.profiles', failure: null, since: '2027-01-04T09:00:00.000Z' } as const;
    expect(attentionText({ ...item, reason: 'stuck' }).title).toBe('DEMO: an import of staff is stuck');
    expect(attentionText({ ...item, reason: 'failed', failure: 'import.file.macros' })).toEqual({ title: 'DEMO: an import of staff failed', why: 'The workbook holds macros. The institution can start it again.' });
  });

  it('keeps the filters in the address, and reads back what it wrote', () => {
    for (const f of [{ q: 'demo', importer: 'org.units', standing: 'group:attention' }, { q: '', importer: '', standing: 'state:FAILED' }, { q: '', importer: '', standing: '' }]) expect(readFilters(new URLSearchParams(writeFilters(f)))).toEqual(f);
    expect(writeFilters({ q: ' a&b ', importer: '', standing: 'group:attention' })).toBe('q=a%26b&group=attention');
  });
});
