'use client';

import { messageFor } from '@univarse/contracts';
import { Card, Download, Notice, Steps, Upload } from '@univarse/ui';
import { useRouter } from 'next/navigation';
import { useRef, useState, type DragEvent } from 'react';
import { ApiError, client, importerTemplateUrl, unwrap } from '@/lib/client-api';
import { postToStorage } from '@/lib/storage-upload';
import { COURSE_IMPORTER, CURRICULUM_IMPORTER, PROGRAMME_IMPORTER, recordsOf, STAFF_IMPORTER, STEPS, type Importer } from './words';

/** The API's limits for an import's file (spec 0043 Q2), checked here first so a slow line doesn't upload in vain. */
const MAX_BYTES = 20 * 1024 * 1024;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// Windows often reports a CSV as an Excel type, or as nothing: the declared type follows the extension, and the
// API checks it against the bytes.
const TYPE_BY_EXT: Record<string, string> = { csv: 'text/csv', xlsx: XLSX };
const ACCEPT = '.xlsx,.csv';
const POLL_MS = 1_500;
const SCAN_WAIT_MS = 120_000;

type Phase = { kind: 'idle' } | { kind: 'uploading'; pct: number } | { kind: 'scanning' } | { kind: 'starting' };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function NewImport({ importer, programme }: { importer: Importer; programme?: string | undefined }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<{ text: string; requestId?: string | undefined } | null>(null);
  const busy = phase.kind !== 'idle';
  const template = importerTemplateUrl(importer.key);
  const headings = importerTemplateUrl(importer.key, 'csv');
  const title = importer.key === 'org.units' ? 'Import units' : importer.key === STAFF_IMPORTER ? 'Import staff' : importer.key === PROGRAMME_IMPORTER ? 'Import programmes' : importer.key === COURSE_IMPORTER || importer.key === CURRICULUM_IMPORTER ? recordsOf(importer.key).title : `Import: ${importer.title}`;

  async function start(file: File) {
    setProblem(null);
    const ext = (/\.([a-z0-9]+)$/i.exec(file.name)?.[1] ?? '').toLowerCase();
    const mime = TYPE_BY_EXT[ext];
    if (!mime) {
      setProblem({ text: 'Choose an Excel workbook (.xlsx) or a CSV file. An older .xls file can be saved as .xlsx from Excel.' });
      return;
    }
    if (file.size > MAX_BYTES) {
      setProblem({ text: 'The file is larger than 20 MB. Remove the sheets and columns that aren’t needed, or split it.' });
      return;
    }
    if (file.size === 0) {
      setProblem({ text: 'That file is empty.' });
      return;
    }
    try {
      setPhase({ kind: 'uploading', pct: 0 });
      const slot = await unwrap(client.POST('/api/v1/files/uploads', { body: { name: file.name, mime, sizeBytes: file.size, purpose: 'import' } }));
      await postToStorage(slot, file, (pct) => setPhase({ kind: 'uploading', pct }));
      let f = await unwrap(client.POST('/api/v1/files/{id}/complete', { params: { path: { id: slot.file.id } } }));
      setPhase({ kind: 'scanning' });
      const until = Date.now() + SCAN_WAIT_MS;
      while (['PENDING_UPLOAD', 'UPLOADED', 'SCANNING'].includes(f.state) && Date.now() < until) {
        await sleep(POLL_MS);
        f = await unwrap(client.GET('/api/v1/files/{id}', { params: { path: { id: f.id } } }));
      }
      if (f.state === 'INFECTED') throw new Local('The file contained a virus or something that couldn’t be checked fully, so it can’t be imported.');
      if (f.state === 'REJECTED') throw new Local('The file isn’t what its name says. Save it again as .xlsx or as CSV, then upload it.');
      if (f.state === 'SCAN_FAILED') throw new Local('The file couldn’t be checked for viruses. Upload it again.');
      if (f.state !== 'CLEAN') throw new Local('Checking the file is taking longer than usual. Try again in a few minutes.');
      setPhase({ kind: 'starting' });
      const made = await unwrap(client.POST('/api/v1/imports', { body: { importer: importer.key, fileId: f.id } }));
      router.push(`/workspace/imports/${made.id}${programme ? `?programme=${programme}` : ''}`);
    } catch (err) {
      setPhase({ kind: 'idle' });
      if (err instanceof Local) setProblem({ text: err.message });
      else {
        const e = err instanceof ApiError ? err : new ApiError(0, undefined, undefined);
        setProblem({ text: e.code ? messageFor(e.code) : e.message, requestId: e.requestId });
      }
    } finally {
      if (input.current) input.current.value = '';
    }
  }

  const onDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setOver(false);
    const f = e.dataTransfer.files[0];
    if (f && !busy) void start(f);
  };

  const status =
    phase.kind === 'uploading' ? `Uploading… ${String(phase.pct)}%` : phase.kind === 'scanning' ? 'Checking the file for viruses…' : phase.kind === 'starting' ? 'Opening the file…' : null;

  return (
    <>
      <div className="imp__head imp__head--flow">
        <h1 className="page__title">{title}</h1>
        <Steps steps={STEPS} current={0} />
      </div>
      {problem ? <Notice requestId={problem.requestId}>{problem.text}</Notice> : null}
      <div className="imp-start">
        <Card className="imp-start__card">
          <h2 className="imp-start__title">Start from the UniVarse template</h2>
          <p className="imp-start__text">
            {importer.key === CURRICULUM_IMPORTER
              ? 'A workbook with one row for each course of the curriculum: its level, semester, code, status and prerequisites. A sheet of your own works too, with two semesters side by side and level headings above the courses; you’ll match its columns and choose the programme and cohort. Nothing is made until you’ve seen the draft.'
              : importer.key === COURSE_IMPORTER
              ? 'A workbook made for your institution: a Courses sheet with one row for each course, your units, levels and tags to choose from, and how to fill it in. Upload it filled in and UniVarse matches the columns for you. A workbook with a sheet for each office is imported one sheet at a time.'
              : importer.key === PROGRAMME_IMPORTER
              ? 'A workbook made for your institution: a Programmes sheet with one row for each programme, your qualifications, units and entry modes to choose from, and how to fill it in. Upload it filled in and UniVarse matches the columns for you.'
              : importer.key === STAFF_IMPORTER
              ? 'A workbook made for your institution: a Staff sheet with one row for each person (a second row for a joint appointment), your units, ranks, statuses and offices to choose from, and how to fill it in. Upload it filled in and UniVarse matches the columns for you.'
              : 'A workbook made for your institution: a Units sheet with one row for each unit, your unit types to choose from, and how to fill it in. Upload it filled in and UniVarse matches the columns for you.'}
          </p>
          <div className="imp-start__actions">
            <a className="uv-btn uv-btn--quiet" href={template ?? undefined} download>
              <Download size={20} />
              Download the template
            </a>
            <a className="imp-start__csv" href={headings ?? undefined} download>
              Just the headings, as CSV
            </a>
          </div>
        </Card>
        <label
          className={`uv-card imp-drop${over ? ' is-over' : ''}${busy ? ' is-busy' : ''}`}
          htmlFor="import-file"
          onDragOver={(e) => {
            e.preventDefault();
            if (!busy) setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
        >
          <span className="uv-icon-tile">
            <Upload />
          </span>
          <span className="imp-drop__title">Upload your file</span>
          <span className="imp-drop__hint">The template filled in, or a spreadsheet of your own. Excel (.xlsx) or CSV, up to 20 MB.</span>
          <span className={busy ? 'uv-btn uv-btn--action is-busy' : 'uv-btn uv-btn--action'} aria-hidden="true">
            {busy ? <span className="uv-btn__spinner" /> : null}
            {busy ? 'Uploading…' : 'Choose a file'}
          </span>
          <input
            ref={input}
            id="import-file"
            className="imp-drop__input"
            type="file"
            accept={ACCEPT}
            disabled={busy}
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              if (f) void start(f);
            }}
          />
          {phase.kind === 'uploading' ? (
            <span className="imp-drop__bar" role="progressbar" aria-label="Uploading the file" aria-valuemin={0} aria-valuemax={100} aria-valuenow={phase.pct}>
              <span className="imp-drop__fill" style={{ transform: `scaleX(${String(phase.pct / 100)})` }} />
            </span>
          ) : null}
          <span className="imp-drop__status" role="status" aria-live="polite">
            {status}
          </span>
        </label>
      </div>
    </>
  );
}

class Local extends Error {}
