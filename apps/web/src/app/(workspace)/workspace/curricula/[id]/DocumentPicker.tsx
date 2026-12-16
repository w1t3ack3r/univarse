'use client';

import { messageFor } from '@univarse/contracts';
import { Check, Clock, Close, FileText, ShieldAlert, Upload } from '@univarse/ui';
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, client, unwrap, type ResponseBody } from '@/lib/client-api';
import { postToStorage } from '@/lib/storage-upload';

type FileView = ResponseBody<'/api/v1/files/{id}', 'get'>;

/** The limits the API enforces (spec 0010 D3), checked first so a slow phone doesn't upload in vain. */
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES: Record<string, readonly string[]> = { 'application/pdf': ['pdf'], 'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'] };
const ACCEPT = '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg';
const POLL_MS = 2_000;
export const MAX_DOCUMENTS = 5;

function localProblem(f: File): string | null {
  const ext = (/\.([a-z0-9]+)$/i.exec(f.name)?.[1] ?? '').toLowerCase();
  if (!TYPES[f.type]?.includes(ext)) return messageFor('file.type_not_allowed');
  if (f.size > MAX_BYTES) return messageFor('file.too_large');
  if (f.size === 0) return 'That file is empty.';
  return null;
}
const waiting = (f: FileView) => ['PENDING_UPLOAD', 'UPLOADED', 'SCANNING'].includes(f.state);

/**
 * Spec 0048 D2a (B1): a decision's documents (minutes, a memo, a regulator's letter). Each is uploaded as one of the
 * person's own files, checked for viruses, and only a clean one is passed on: `onChange` gets the clean ones' ids. Once
 * the decision is made the files are held by it for ever.
 */
export function DocumentPicker({ onChange, onBusy }: { onChange: (ids: string[]) => void; onBusy: (busy: boolean) => void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<FileView[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  // Bumped after every round of checks, answered or not, so one failed request doesn't end the polling.
  const [round, setRound] = useState(0);

  useEffect(() => {
    onChange(files.filter((f) => f.state === 'CLEAN').map((f) => f.id));
    onBusy(uploading || files.some(waiting));
  }, [files, uploading, onChange, onBusy]);

  // The ones still being checked, asked about again every two seconds.
  useEffect(() => {
    const pending = files.filter(waiting);
    if (pending.length === 0) return;
    const t = setTimeout(() => {
      void Promise.all(
        pending.map((f) =>
          unwrap(client.GET('/api/v1/files/{id}', { params: { path: { id: f.id } } }))
            .then((next) => setFiles((all) => all.map((x) => (x.id === next.id ? next : x))))
            .catch(() => undefined),
        ),
      ).then(() => setRound((n) => n + 1));
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [files, round]);

  async function choose(file: File) {
    setProblem(null);
    const local = localProblem(file);
    if (local) {
      setProblem(local);
      return;
    }
    setUploading(true);
    let slotId: string | null = null;
    try {
      const slot = await unwrap(client.POST('/api/v1/files/uploads', { body: { name: file.name, mime: file.type, sizeBytes: file.size } }));
      slotId = slot.file.id;
      setFiles((all) => [...all, slot.file]);
      await postToStorage(slot, file, () => undefined);
      const done = await unwrap(client.POST('/api/v1/files/{id}/complete', { params: { path: { id: slot.file.id } } }));
      setFiles((all) => all.map((x) => (x.id === done.id ? done : x)));
    } catch (err) {
      // An upload that didn't finish is left out: it would otherwise wait "for viruses" for ever and hold the form.
      if (slotId !== null) {
        const gone = slotId;
        setFiles((all) => all.filter((x) => x.id !== gone));
      }
      const e = err instanceof ApiError ? err : new ApiError(0, undefined, undefined);
      setProblem(e.code ? messageFor(e.code) : 'The file couldn’t be uploaded. Try again.');
    } finally {
      setUploading(false);
      if (input.current) input.current.value = '';
    }
  }

  const full = files.length >= MAX_DOCUMENTS;
  return (
    <div className="dpick">
      <p className="dpick__label" id={`${id}-label`}>
        Documents (optional)
      </p>
      <p className="erow__hint" id={`${id}-hint`}>
        Minutes or a memo: PDF, PNG or JPEG, up to 5 MB each, five at most. Each is checked for viruses first, and stays with the decision.
      </p>
      {files.length > 0 ? (
        <ul className="dpick__list" aria-labelledby={`${id}-label`}>
          {files.map((f) => (
            <li key={f.id} className="dpick__file" data-state={f.state.toLowerCase()}>
              <FileText size={18} aria-hidden="true" />
              <span className="dpick__name">{f.name}</span>
              <span className="dpick__state" role="status">
                {f.state === 'CLEAN' ? (
                  <>
                    <Check size={16} aria-hidden="true" /> Ready
                  </>
                ) : waiting(f) ? (
                  <>
                    <Clock size={16} aria-hidden="true" /> Checking for viruses…
                  </>
                ) : (
                  <>
                    <ShieldAlert size={16} aria-hidden="true" /> Can’t be used
                  </>
                )}
              </span>
              <button type="button" className="erow__remove" onClick={() => setFiles((all) => all.filter((x) => x.id !== f.id))} aria-label={`Leave out ${f.name}`}>
                <Close size={18} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {problem ? (
        <p className="dpick__problem" role="alert">
          {problem}
        </p>
      ) : null}
      {full ? null : (
        <label className="dpick__add">
          <Upload size={18} aria-hidden="true" />
          {uploading ? 'Uploading…' : 'Add a document'}
          <input
            ref={input}
            className="uv-visually-hidden"
            type="file"
            accept={ACCEPT}
            aria-describedby={`${id}-hint`}
            disabled={uploading}
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              if (f) void choose(f);
            }}
          />
        </label>
      )}
    </div>
  );
}
