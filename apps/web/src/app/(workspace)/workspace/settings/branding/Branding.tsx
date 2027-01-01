'use client';

import { messageFor } from '@univarse/contracts';
import { checkLogo, LOGO_MAX_BYTES, type LogoProblem } from '@univarse/domain';
import { ArrowRight, Button, Card, Letterhead, Notice, Upload } from '@univarse/ui';
import { TextAreaField, TextField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useId, useState, type ReactNode, type SubmitEvent } from 'react';
import { useStepUp } from '@/components/StepUp';
import { client, letterheadLogoUrl, logoUrl, unwrap, type ApiError, type ResponseBody } from '@/lib/client-api';
import { asError } from '../../task';
import { byWhom, useOneOpen, useRowForm, type OpenRow } from '../one-open';
import { RowActions, SettingRow } from '../SettingRow';
import { changedSince, checkColour, hexOf, readForm, showing, typedFrom, type Field } from './words';

type Brand = ResponseBody<'/api/v1/branding/colour', 'put'>;
type View = ResponseBody<'/api/v1/letterhead', 'get'>;
/** The API's answer: what the page shows from now on. */
interface Now {
  readonly brand: Brand;
  readonly view: View;
}

const UNIVARSE = { primary: '#485550', text: '#FFFFFF' };
const WHY: Readonly<Record<LogoProblem, string>> = {
  too_large: 'That file is over 256 KB. Save a smaller copy and try again.',
  not_png_or_webp: 'That isn’t a PNG or WebP image. Save it as one of those and try again.',
  too_many_pixels: 'That image is larger than 1024 × 1024. Save a smaller copy and try again.',
};

/** Spec 0050 C10, C13: the colour, the logo and the letterhead, each saved on its own; one form open at a time. */
export function Branding({ brand, shortName, initial, who }: { brand: Brand; shortName: string; initial: View; who: string }) {
  const withStepUp = useStepUp();
  const router = useRouter();
  const { open, row } = useOneOpen();
  const [now, setNow] = useState<Now>({ brand, view: initial });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ at: string; tone: 'success' | 'info'; text: string } | null>(null);
  const [failure, setFailure] = useState<{ at: string; error: ApiError } | null>(null);
  const canManage = now.view.canManage;

  const latest = () => unwrap(client.GET('/api/v1/letterhead'));
  const part = (at: string) => ({
    now,
    busy,
    shortName,
    /** True once it's saved; a problem with a value is given back in words, by field. */
    attempt: async (call: () => Promise<Partial<Now>>, said: string, stale: string): Promise<true | Record<string, string> | null> => {
      setBusy(true);
      setNote(null);
      setFailure(null);
      try {
        const done = await withStepUp(call);
        if (!done) return null; // they closed "confirm it's you"
        setNow((n) => ({ ...n, ...done }));
        setNote({ at, tone: 'success', text: said });
        if (done.brand) router.refresh(); // the menu wears the colour and logo too
        return true;
      } catch (err) {
        const error = asError(err);
        if (error.status === 412) {
          await latest()
            .then((view) => {
              setNow((n) => ({ ...n, view }));
              setNote({ at, tone: 'info', text: stale });
            })
            .catch(() => setFailure({ at, error }));
          return null;
        }
        if (error.fieldErrors.length > 0) return Object.fromEntries(error.fieldErrors.map((f) => [f.path.split('.')[0] ?? '', f.message]));
        setFailure({ at, error });
        return null;
      } finally {
        setBusy(false);
      }
    },
    messages: (
      <>
        {note?.at === at ? <Notice tone={note.tone}>{note.text}</Notice> : null}
        {failure?.at === at ? <Notice requestId={failure.error.requestId}>{failure.error.code ? messageFor(failure.error.code) : failure.error.message}</Notice> : null}
      </>
    ),
    onNudge: () => setNote({ at, tone: 'info', text: 'Save or cancel these changes first.' }),
    clear: () => {
      setNote(null);
      setFailure(null);
    },
    canManage,
    ...row(at),
  });
  /** A colour or logo changes what the letterhead would show. If that can't be read again, the page keeps its last one. */
  const withPreview = (change: () => Promise<Brand>) => async (): Promise<Now> => ({ brand: await change(), view: await latest().catch(() => now.view) });

  return (
    <>
      <section className="settings-section" aria-labelledby="b-look">
        <h2 className="section-title" id="b-look">
          Colour and logo
        </h2>
        <Card>
          <ul className="setting-list">
            <Colour {...part('colour')} withPreview={withPreview} />
            <Logo {...part('logo')} withPreview={withPreview} />
          </ul>
        </Card>
      </section>
      <section className="settings-section" aria-labelledby="b-letterhead">
        <h2 className="section-title" id="b-letterhead">
          Letterhead
        </h2>
        <Card>
          <ul className="setting-list">
            <Sheet {...part('letterhead')} othersOpen={open !== null && open !== 'letterhead'} />
          </ul>
        </Card>
      </section>
      {now.view.versions.length > 0 ? <Versions versions={now.view.versions} /> : null}
      <p className="setting__meta">{canManage ? 'Every change is recorded.' : `Only ${who} can change these.`}</p>
    </>
  );
}

type Part = OpenRow & {
  readonly now: Now;
  readonly busy: boolean;
  readonly shortName: string;
  readonly attempt: (call: () => Promise<Partial<Now>>, said: string, stale: string) => Promise<true | Record<string, string> | null>;
  readonly messages: ReactNode;
  readonly onNudge: () => void;
  readonly clear: () => void;
  readonly canManage: boolean;
};
type Look = Part & { readonly withPreview: (change: () => Promise<Brand>) => () => Promise<Now> };

const opens = (part: Part) =>
  part.canManage && !part.open
    ? () => {
        part.clear();
        part.onOpen();
      }
    : null;
/** A colour or logo has no version to be behind (C2): this is only ever said if the API changes. */
const LOOK_AGAIN = messageFor('precondition.failed');

function Colour(part: Look) {
  const { now, open, busy, attempt, messages } = part;
  const saved = now.brand.primaryColor;
  const [typed, setTyped] = useState(saved ?? '');
  const [error, setError] = useState<string>();
  const hex = hexOf(typed);
  const check = checkColour(hex);
  const { form, opener, close, focusWrong } = useRowForm(part, open && hex !== (saved ?? ''), part.onNudge);
  const shown = open && check.ok ? { primary: hex, text: check.text } : { primary: saved ?? UNIVARSE.primary, text: now.brand.textColor ?? UNIVARSE.text };
  const finish = (to: string | null) => {
    setTyped(to ?? '');
    setError(undefined);
    close();
  };
  const save = async (primaryColor: string | null) => {
    const r = await attempt(
      part.withPreview(() => unwrap(client.PUT('/api/v1/branding/colour', { body: { primaryColor } }))),
      primaryColor ? 'Saved. Everyone sees your colour from their next page.' : 'Saved. Your institution uses UniVarse’s own colours.',
      LOOK_AGAIN,
    );
    if (r === true) finish(primaryColor);
    else if (r?.primaryColor) setError(checkColour(primaryColor ?? '').says);
  };
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (check.ok) return void save(hex);
    setError(check.says);
    focusWrong();
  };
  return (
    <SettingRow title="Colour" change={saved ? 'Change' : 'Choose a colour'} onChange={opens(part)} opener={opener}>
      {/* What it changes, as people meet it: the top of the menu, with its button. */}
      <figure className="sample">
        <figcaption className="inbox__caption">On your sign-in page and menu</figcaption>
        <div className="sample__band" style={{ background: shown.primary, color: shown.text }}>
          {now.brand.logoSha256 ? <img className="sample__logo" src={logoUrl(now.brand.logoSha256)} alt="" /> : null}
          <span className="sample__name">{part.shortName}</span>
        </div>
      </figure>
      {open ? null : <p className="setting__summary">{saved ? <span className="setting__figure setting__figure--text">{saved}</span> : 'UniVarse’s own green. You haven’t chosen a colour yet.'}</p>}
      {messages}
      {open ? (
        <form ref={form} method="post" className="setting__form" noValidate onSubmit={submit}>
          <div className="colour">
            <TextField
              label="Colour code"
              name="primaryColor"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={9}
              value={typed}
              error={error}
              hint={typed !== '' && check.ok ? check.says : 'Your designer or your website has it. It looks like #1A3A6B.'}
              onChange={(e) => {
                setTyped(e.currentTarget.value);
                setError(undefined);
              }}
            />
            <label className="colour__pick">
              <span className="uv-field__label">Or pick one</span>
              <input
                type="color"
                value={check.ok || /^#[0-9A-F]{6}$/.test(hex) ? hex.toLowerCase() : UNIVARSE.primary}
                onChange={(e) => {
                  setTyped(e.currentTarget.value.toUpperCase());
                  setError(undefined);
                }}
              />
            </label>
          </div>
          <RowActions save="Save the colour" busy={busy} disabled={typed.trim() === '' || hex === saved} onCancel={() => { part.clear(); finish(saved); }}>
            {saved ? (
              <Button type="button" variant="plain" disabled={busy} onClick={() => void save(null)}>
                Use UniVarse’s colours
              </Button>
            ) : null}
          </RowActions>
        </form>
      ) : null}
    </SettingRow>
  );
}

function base64Of(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** A picked file is described, never drawn: only a saved logo is shown, as the API serves it back (CodeQL js/xss-through-dom). */
function Logo(part: Look) {
  const { now, open, busy, attempt, messages } = part;
  const saved = now.brand.logoSha256;
  const input = useId();
  const [picked, setPicked] = useState<{ base64: string; says: string } | null>(null);
  const [error, setError] = useState<string>();
  const { form, opener, close, focusWrong } = useRowForm(part, open && picked !== null, part.onNudge);
  const finish = () => {
    setPicked(null);
    setError(undefined);
    close();
  };
  const choose = async (file: File) => {
    setPicked(null);
    if (file.size > LOGO_MAX_BYTES) {
      setError(WHY.too_large); // before reading it: it could be any size
      return;
    }
    const bytes = await file.arrayBuffer().then(
      (b) => new Uint8Array(b),
      () => null, // moved or changed since it was picked, or in a cloud folder that's offline
    );
    if (!bytes) {
      setError('That file couldn’t be read. Check that it’s on this device, then choose it again.');
      return;
    }
    const check = checkLogo(bytes);
    setError(check.ok ? undefined : WHY[check.problem]);
    if (check.ok) setPicked({ base64: base64Of(bytes), says: `${check.mime === 'image/png' ? 'PNG' : 'WebP'}, ${String(check.width)} × ${String(check.height)}` });
  };
  const save = async (change: () => Promise<Brand>, said: string) => {
    const r = await attempt(part.withPreview(change), said, LOOK_AGAIN);
    if (r === true) finish();
    else if (r) {
      setError(messageFor('tenant.logo_refused'));
      focusWrong();
    }
  };
  return (
    <SettingRow title="Logo" change={saved ? 'Change' : 'Add your logo'} onChange={opens(part)} opener={opener}>
      {saved ? <img className="logo-shown" src={logoUrl(saved)} alt="Your institution’s logo" /> : <p className="setting__summary">No logo yet. Your institution’s name stands on its own.</p>}
      {messages}
      {open ? (
        <form
          ref={form}
          method="post"
          className="setting__form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (picked) void save(() => unwrap(client.PUT('/api/v1/branding/logo', { body: { base64: picked.base64 } })), 'Saved. Everyone sees your logo from their next page.');
          }}
        >
          <div className="logo-pick">
            <input
              id={input}
              className="docs-upload__input"
              type="file"
              accept="image/png,image/webp"
              aria-invalid={error ? true : undefined}
              aria-describedby={`${input}-says`}
              disabled={busy}
              onChange={(e) => {
                const f = e.currentTarget.files?.[0];
                e.currentTarget.value = ''; // so a smaller copy saved over the same file can be picked again
                if (f) void choose(f);
              }}
            />
            <label htmlFor={input} className="uv-btn uv-btn--quiet docs-upload__button">
              <Upload size={18} />
              {picked ? 'Choose another file' : 'Choose a file'}
            </label>
            <p id={`${input}-says`} className={error ? 'logo-pick__wrong' : 'setting__about'} role={error ? 'alert' : undefined}>
              {error ?? (picked ? `${picked.says}. Save it to see it here.` : 'PNG or WebP, up to 256 KB and 1024 × 1024. One with a clear background sits best on your colour.')}
            </p>
          </div>
          <RowActions save="Save the logo" busy={busy} disabled={picked === null} onCancel={() => { part.clear(); finish(); }}>
            {saved ? (
              <Button type="button" variant="plain" disabled={busy} onClick={() => void save(() => unwrap(client.DELETE('/api/v1/branding/logo')), 'The logo is removed.')}>
                Remove the logo
              </Button>
            ) : null}
          </RowActions>
        </form>
      ) : null}
    </SettingRow>
  );
}

const FIELDS: readonly { key: Field; label: string; hint?: string; type?: 'email' | 'url' }[] = [
  { key: 'motto', label: 'Motto (optional)' },
  { key: 'address', label: 'Address', hint: 'As it’s printed, up to 4 lines.' },
  { key: 'phones', label: 'Phone numbers (optional)', hint: 'One on each line, up to 3.' },
  { key: 'email', label: 'Email address (optional)', type: 'email' },
  { key: 'website', label: 'Website (optional)', type: 'url' },
];

function Sheet({ othersOpen, ...part }: Part & { othersOpen: boolean }) {
  const { now, open, busy, attempt, messages } = part;
  const { view } = now;
  const saved = typedFrom(view.preview);
  const [typed, setTyped] = useState(saved);
  const [wrong, setWrong] = useState<Partial<Record<Field, string>>>({});
  const [sure, setSure] = useState(false);
  const { form, opener, close, focusWrong } = useRowForm(part, open && FIELDS.some((f) => typed[f.key] !== saved[f.key]), part.onNudge);
  const last = view.versions[0]?.number ?? 0;
  const next = last + 1;
  const ready = view.preview.address.length > 0;
  const waiting = last === 0 || view.changed.length > 0;
  const headers = { 'If-Match': `"v${String(view.version)}"` };
  const finish = () => {
    setWrong({});
    close();
  };
  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const r = readForm(typed);
    setWrong(r.ok ? {} : r.wrong);
    if (!r.ok) {
      focusWrong();
      return;
    }
    const done = await attempt(
      async () => ({ view: await unwrap(client.PUT('/api/v1/letterhead/draft', { params: { header: headers }, body: r.contents })) }),
      'Saved as a draft. Publish it when it looks right.',
      'Someone else changed the letterhead while you were editing. Your words are still here: saving replaces theirs.',
    );
    if (done === true) finish();
    else if (done) {
      setWrong(done);
      focusWrong();
    }
  };
  const publish = async () => {
    const done = await attempt(
      async () => ({ view: await unwrap(client.POST('/api/v1/letterhead/publish', { params: { header: headers }, body: { fingerprint: view.fingerprint } })) }),
      `Version ${String(next)} is published. New documents will carry it.`,
      'Something on the letterhead changed since you opened this page. Check it again below, then publish.',
    );
    setSure(false);
    if (done === true) opener.current?.focus();
  };
  const shown = open ? { ...view.preview, ...showing(typed) } : view.preview;
  return (
    <SettingRow
      title="Preview"
      status={waiting ? <span className="status status--wait">{last === 0 ? 'Not published yet' : 'Changes to publish'}</span> : <span className="status status--on">Version {last}, in use</span>}
      change="Edit the wording"
      onChange={
        opens(part) &&
        (() => {
          setTyped(saved);
          setSure(false);
          opens(part)?.();
        })
      }
      opener={opener}
    >
      <Paper sheet={shown} logoSrc={shown.logoSha256 ? logoUrl(shown.logoSha256) : null} label={open ? 'Letterhead as you’re typing it' : 'Letterhead preview'} />
      <p className="setting__about">
        {last > 0 && view.changed.length > 0 ? `${changedSince(view.changed, last)} Documents keep using version ${String(last)} until you publish. ` : ''}
        {ready || open ? 'The top of an A4 page, with your registered name.' : 'Add your address, then publish it.'}
        <span className="paper__hint"> Swipe across the preview to see all of it.</span>
      </p>
      {messages}
      {open ? (
        <form ref={form} method="post" className="setting__form words" noValidate onSubmit={(e) => void submit(e)}>
          {FIELDS.map(({ key, label, hint, type }) => {
            const common = {
              label,
              name: key,
              value: typed[key],
              error: wrong[key],
              hint,
              autoComplete: 'off',
              onChange: (e: { currentTarget: { value: string } }) => {
                const { value } = e.currentTarget;
                setTyped((t) => ({ ...t, [key]: value }));
                setWrong((w) => ({ ...w, [key]: undefined }));
              },
            };
            return key === 'address' || key === 'phones' ? <TextAreaField key={key} rows={key === 'address' ? 4 : 3} {...common} /> : <TextField key={key} {...(type ? { type, inputMode: type, autoCapitalize: 'none', spellCheck: false } : {})} {...common} />;
          })}
          <RowActions save="Save the draft" busy={busy} disabled={FIELDS.every((f) => typed[f.key] === saved[f.key])} onCancel={() => { part.clear(); finish(); }} />
        </form>
      ) : part.canManage && waiting && ready ? (
        sure ? (
          <div className="setting__confirm" role="group" aria-label={`Publish version ${String(next)}?`}>
            <p>Publish this as version {next}? It can’t be edited afterwards, only replaced by a newer version.</p>
            <Button type="button" autoFocus pending={busy} onClick={() => void publish()}>
              Yes, publish
            </Button>
            <Button type="button" variant="plain" disabled={busy} onClick={() => setSure(false)}>
              Not yet
            </Button>
          </div>
        ) : (
          <div className="setting__actions">
            <Button type="button" variant={othersOpen ? 'quiet' : 'action'} onClick={() => { part.clear(); setSure(true); }}>
              Publish version {next}
            </Button>
          </div>
        )
      ) : null}
    </SettingRow>
  );
}

/** Wide enough to read on a phone too: there, it scrolls sideways in its own frame. */
function Paper({ sheet, logoSrc, label }: { sheet: View['preview']; logoSrc: string | null; label: string }) {
  return (
    <div className="paper" role="region" aria-label={label} tabIndex={0}>
      <div className="paper__sheet">
        <Letterhead sheet={sheet} logoSrc={logoSrc} />
      </div>
    </div>
  );
}

function Versions({ versions }: { versions: View['versions'] }) {
  const [shown, setShown] = useState<ReadonlySet<number>>(new Set());
  return (
    <section className="settings-section" aria-labelledby="b-versions">
      <h2 className="section-title" id="b-versions">
        Published versions
      </h2>
      <Card>
        <ul className="setting-list versions">
          {versions.map((v) => (
            <li key={v.number}>
              {/* Drawn once opened, so a phone doesn't fetch twenty logos. */}
              <details onToggle={(e) => { if (e.currentTarget.open) setShown((s) => new Set(s).add(v.number)); }}>
                <summary>
                  <span className="versions__words">
                    <span className="versions__name">Version {v.number}</span>
                    <span className="setting__standard">Published on {byWhom(v.publishedAt, v.publishedBy)}</span>
                  </span>
                  <ArrowRight size={18} />
                </summary>
                {shown.has(v.number) ? <Paper sheet={v.sheet} logoSrc={v.sheet.logoSha256 ? letterheadLogoUrl(v.number) : null} label={`Letterhead version ${String(v.number)}`} /> : null}
              </details>
            </li>
          ))}
        </ul>
        {(versions[0]?.number ?? 0) > versions.length ? <p className="setting__meta">The latest {versions.length} of {versions[0]?.number}. Older versions are kept too.</p> : null}
      </Card>
    </section>
  );
}
