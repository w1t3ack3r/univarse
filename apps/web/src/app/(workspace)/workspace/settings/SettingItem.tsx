'use client';

import { messageFor, SETTINGS, type SettingKey, type SettingValue as ValueOf } from '@univarse/contracts';
import { Button, Notice } from '@univarse/ui';
import { useEffect, useId, useRef, useState, type SubmitEvent } from 'react';
import { asError } from '../task';
import { useStepUp } from '@/components/StepUp';
import { client, getSetting, putSetting, resetSetting, type ApiError, type SettingViewOf } from '@/lib/client-api';
import { SettingFields, SettingValue } from './SettingFields';
import { byField, changed, check, inWords, toDraft, type Checks, type Errors } from './setting-form';

export type AnySetting = SettingViewOf<SettingKey>;

const when = new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' });
/** The page's first read has no response header; after that, writes use the ETag the API returned. */
const etagOf = (v: AnySetting) => `"v${String(v.version)}"`;

function whoSet(v: AnySetting): string {
  const by = v.updatedBy && v.updatedAt ? `${v.updatedBy.displayName} on ${when.format(new Date(v.updatedAt))}` : null;
  if (v.source === 'default') return by ? `Reset to the default by ${by}.` : 'Using the UniVarse default.';
  return by ? `Set by ${by}.` : 'Set by your institution.';
}

/**
 * Spec 0007 ST13, 0050 Q3: one setting, whatever its kind. It shows the value; its form opens in place, one at a time on
 * the page, so there's one thing to press. Saving, "confirm it's you", going back to the default and someone else's
 * change are the same for all.
 */
export function SettingItem({
  initial,
  who,
  open,
  onOpen,
  onClose,
  onDirty,
  nudge,
}: {
  initial: AnySetting;
  /** Who may change it, in words. */
  who: string;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onDirty: (dirty: boolean) => void;
  /** Counts the times another setting was asked for while this one has unsaved changes. */
  nudge: number;
}) {
  const withStepUp = useStepUp();
  const titleId = useId();
  const form = useRef<HTMLFormElement>(null);
  const change = useRef<HTMLButtonElement>(null);
  const showing = useRef(open);
  const [view, setView] = useState(initial);
  const [etag, setEtag] = useState(() => etagOf(initial));
  const [draft, setDraft] = useState(() => toDraft(initial.kind, initial.value));
  const [errors, setErrors] = useState<Errors>({});
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState<'save' | 'reset' | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info'; text: string } | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);

  const { kind } = view;
  // The registry pairs the key with its schema; the view's own type says the same, a union at a time.
  const schema = SETTINGS[view.key].schema as Checks<ValueOf<SettingKey>>;
  const live = check(schema, kind, draft).value;
  const dirty = open && changed(kind, draft, view.value);
  const isDefault = view.source === 'default';

  const firstField = () => form.current?.querySelector<HTMLElement>('input:not([type=radio]), input:checked')?.focus();
  useEffect(() => {
    showing.current = open;
    if (open) firstField();
  }, [open]);
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  useEffect(() => {
    if (nudge === 0) return;
    setNotice({ tone: 'info', text: `Save or cancel your changes to “${view.label}” first.` });
    firstField();
  }, [nudge]);

  const show = (next: { view: AnySetting; etag: string }) => {
    setView(next.view);
    setEtag(next.etag);
    setDraft(toDraft(next.view.kind, next.view.value));
    setErrors({});
    setTried(false);
    setConfirmReset(false);
  };
  const close = () => {
    // Another setting's form may have been opened while a reset was on its way: that one stays, and keeps the focus.
    if (!showing.current) return;
    onClose();
    // The button is back once the form has gone.
    requestAnimationFrame(() => change.current?.focus());
  };
  const cancel = () => {
    show({ view, etag });
    setNotice(null);
    setFailure(null);
    close();
  };
  const edit = (path: string, value: string) => {
    const next = { ...draft, [path]: value };
    setDraft(next);
    setNotice(null);
    if (tried) setErrors(check(schema, kind, next).errors);
  };

  async function run(which: 'save' | 'reset', call: () => Promise<{ view: AnySetting; etag: string }>) {
    setBusy(which);
    setFailure(null);
    setNotice(null);
    try {
      const done = await withStepUp(call);
      if (!done) return; // they closed "confirm it's you"
      show(done);
      const words = inWords(done.view.kind, done.view.value);
      const what = which === 'save' ? 'Saved' : 'Back to the default';
      setNotice({ tone: 'success', text: words === null ? `${what}.` : `${what}: ${words}.` });
      close();
    } catch (err) {
      const e = asError(err);
      if (e.status === 412) {
        // Someone else saved first: show theirs, and keep nothing of ours (ST13).
        await getSetting(client, view.key)
          .then((latest) => {
            show(latest);
            setNotice({ tone: 'info', text: messageFor('precondition.failed') });
          })
          .catch(() => setFailure(e));
      } else if (e.status === 422 && e.fieldErrors.length > 0) {
        setErrors(byField(kind, e.fieldErrors));
        setTried(true);
      } else setFailure(e);
    } finally {
      setBusy(null);
    }
  }

  const onSubmit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTried(true);
    const r = check(schema, kind, draft);
    setErrors(r.errors);
    const first = Object.keys(draft).find((p) => r.errors[p] !== undefined);
    if (first !== undefined) form.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
    const { value } = r;
    if (value !== undefined) void run('save', () => putSetting(client, view.key, value, etag));
  };

  const standard = inWords(kind, view.default);
  return (
    <li className="setting" aria-labelledby={titleId}>
      <div className="setting__head">
        <h3 className="setting__title" id={titleId}>
          {view.label}
        </h3>
        <span className={isDefault ? 'status status--off' : 'status status--on'}>{isDefault ? 'Default' : 'Custom'}</span>
        {view.canManage && !open ? (
          <Button ref={change} type="button" variant="quiet" className="setting__change" aria-label={`Change: ${view.label}`} onClick={() => { setNotice(null); onOpen(); }}>
            Change
          </Button>
        ) : null}
      </div>

      {open && kind.type !== 'range' ? null : <SettingValue kind={kind} value={open && live !== undefined ? live : view.value} />}
      <p className="setting__about">{view.help}</p>

      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      {failure ? <Notice requestId={failure.requestId}>{failure.message}</Notice> : null}

      {open ? (
        <form ref={form} method="post" className="setting__form" noValidate onSubmit={onSubmit} aria-labelledby={titleId}>
          <SettingFields kind={kind} label={view.label} standard={view.default} draft={draft} errors={errors} onEdit={edit} />
          {confirmReset ? (
            <div className="setting__confirm" role="group" aria-label="Reset to default">
              <p>{standard === null ? 'Go back to the default for all of these?' : `Go back to the default of ${standard}?`}</p>
              <div className="row-actions">
                <Button type="button" variant="quiet" pending={busy === 'reset'} onClick={() => void run('reset', () => resetSetting(client, view.key, etag))}>
                  Yes, reset
                </Button>
                <Button type="button" variant="plain" onClick={() => setConfirmReset(false)}>
                  Keep my values
                </Button>
              </div>
            </div>
          ) : (
            <div className="setting__actions">
              <Button type="submit" pending={busy === 'save'} disabled={!dirty || busy !== null}>
                Save changes
              </Button>
              <Button type="button" variant="plain" disabled={busy !== null} onClick={cancel}>
                Cancel
              </Button>
              {isDefault ? null : (
                <Button type="button" variant="plain" disabled={busy !== null} onClick={() => setConfirmReset(true)}>
                  Reset to default
                </Button>
              )}
            </div>
          )}
        </form>
      ) : null}

      <p className="setting__meta">
        {whoSet(view)}
        {view.canManage ? null : ` Only ${who} can change this.`}
      </p>
    </li>
  );
}
