'use client';

import { messageFor, ReplyAddress, SmsSenderId } from '@univarse/contracts';
import { Button, Card, Mail, Notice } from '@univarse/ui';
import { CodeField, TextField } from '@univarse/ui/client';
import { useId, useState, type ReactNode, type SubmitEvent } from 'react';
import { asError } from '../../task';
import { useStepUp } from '@/components/StepUp';
import { client, unwrap, type ApiError, type ResponseBody } from '@/lib/client-api';
import { byWhom, useOneOpen, useRowForm, type OpenRow } from '../one-open';

type View = ResponseBody<'/api/v1/messaging/identity', 'get'>;
type Change = NonNullable<Parameters<typeof put>[0]>;
const put = (body: { senderId?: string | null; emailName?: 'SHORT' | 'LEGAL'; replyTo?: string | null }, version: number) =>
  unwrap(client.PUT('/api/v1/messaging/identity', { params: { header: { 'If-Match': `"v${String(version)}"` } }, body }));

interface Shared {
  readonly view: View;
  /** Sends one part's change; true once it's saved. A problem with the value is given back in words. */
  readonly save: (change: Change) => Promise<true | string | null>;
  readonly busy: boolean;
}

/** Spec 0050 B9: three things, each saved on its own; one form open at a time. */
export function Messaging({ initial, who }: { initial: View; who: string }) {
  const withStepUp = useStepUp();
  const { open, row } = useOneOpen();
  const [view, setView] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ at: string; tone: 'success' | 'info'; text: string } | null>(null);
  const [failure, setFailure] = useState<{ at: string; error: ApiError } | null>(null);

  const attempt = async (at: string, call: () => Promise<View>, said: (v: View) => string): Promise<true | string | null> => {
    setBusy(true);
    setNote(null);
    setFailure(null);
    try {
      const done = await withStepUp(call);
      if (!done) return null; // they closed "confirm it's you"
      setView(done);
      setNote({ at, tone: 'success', text: said(done) });
      return true;
    } catch (err) {
      const error = asError(err);
      if (error.status === 412) {
        await unwrap(client.GET('/api/v1/messaging/identity'))
          .then((latest) => {
            setView(latest);
            setNote({ at, tone: 'info', text: messageFor('precondition.failed') });
          })
          .catch(() => setFailure({ at, error }));
        return null;
      }
      if (error.code === 'messaging.code_invalid') return error.message;
      const field = error.fieldErrors[0];
      if (field) return field.message;
      setFailure({ at, error });
      return null;
    } finally {
      setBusy(false);
    }
  };
  const part = (at: string, said: (v: View) => string) => ({
    view,
    busy,
    save: (change: Change) => attempt(at, () => put(change, view.version), said),
    messages: (
      <>
        {note?.at === at ? <Notice tone={note.tone}>{note.text}</Notice> : null}
        {failure?.at === at ? <Notice requestId={failure.error.requestId}>{failure.error.message}</Notice> : null}
      </>
    ),
    onNudge: () => setNote({ at, tone: 'info', text: 'Save or cancel these changes first.' }),
    clear: () => {
      setNote(null);
      setFailure(null);
    },
    ...row(at),
  });

  return (
    <>
      <section className="settings-section" aria-labelledby="m-email">
        <h2 className="section-title" id="m-email">
          Email
        </h2>
        <Card>
          <ul className="setting-list">
            <EmailName {...part('name', (v) => (v.emailName ? `Saved. Your next email is from ${v.names[v.emailName]}.` : 'Saved.'))} />
            <ReplyTo
              {...part('reply', (v) => (v.pendingReplyTo ? `We sent a code to ${v.pendingReplyTo.address}.` : v.replyTo ? `Replies go to ${v.replyTo.address}.` : 'Saved. Your emails have no reply address.'))}
              othersOpen={open !== null}
              confirm={(code) => attempt('reply', () => unwrap(client.POST('/api/v1/messaging/identity/reply-to/confirm', { body: { code } })), (v) => `Confirmed. Replies now go to ${v.replyTo?.address ?? 'the new address'}.`)}
            />
          </ul>
        </Card>
      </section>
      <section className="settings-section" aria-labelledby="m-sms">
        <h2 className="section-title" id="m-sms">
          Text messages
        </h2>
        <Card>
          <ul className="setting-list">
            <SenderId {...part('sender', (v) => (v.sms ? `Saved. ${v.sms.senderId} is requested.` : 'Saved. The request is withdrawn.'))} />
          </ul>
        </Card>
      </section>
      <p className="setting__meta">{view.canManage ? 'Every change is recorded. A new reply address is also emailed to all your administrators.' : `Only ${who} can change these.`}</p>
    </>
  );
}

type Part = Shared & OpenRow & { readonly messages: ReactNode; readonly onNudge: () => void; readonly clear: () => void };

/** A row: its name, state and "Change", then its value, or its form in its place. */
function Row({ title, status, change, part, opener, children }: { title: string; status?: ReactNode; change: string; part: Part; opener: React.Ref<HTMLButtonElement>; children: ReactNode }) {
  const id = useId();
  return (
    <li className="setting" aria-labelledby={id}>
      <div className="setting__head">
        <h3 className="setting__title" id={id}>
          {title}
        </h3>
        {status}
        {part.view.canManage && !part.open ? (
          <Button ref={opener} type="button" variant="quiet" className="setting__change" aria-label={`${change}: ${title}`} onClick={() => { part.clear(); part.onOpen(); }}>
            {change}
          </Button>
        ) : null}
      </div>
      {children}
    </li>
  );
}

function Actions({ save, busy, disabled, onCancel, children }: { save: string; busy: boolean; disabled: boolean; onCancel: () => void; children?: ReactNode }) {
  return (
    <div className="setting__actions">
      <Button type="submit" pending={busy} disabled={disabled || busy}>
        {save}
      </Button>
      <Button type="button" variant="plain" disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
      {children}
    </div>
  );
}

function EmailName(part: Part) {
  const { view, open, busy, save, messages } = part;
  const [choice, setChoice] = useState<'SHORT' | 'LEGAL' | null>(view.emailName);
  const picked = open ? choice : view.emailName;
  const { form, opener, close } = useRowForm(part, open && choice !== view.emailName, part.onNudge);
  const cancel = () => {
    setChoice(view.emailName);
    part.clear();
    close();
  };
  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (choice && (await save({ emailName: choice })) === true) close();
  };
  return (
    <Row title="Name on your emails" change="Change" part={part} opener={opener}>
      {/* What it changes, as people meet it: the line in their inbox. */}
      <figure className="inbox">
        <figcaption className="inbox__caption">In someone’s inbox</figcaption>
        <div className="inbox__line">
          <span className="uv-icon-tile">
            <Mail />
          </span>
          <span className="inbox__text">
            <strong className="inbox__from">{picked ? view.names[picked] : 'UniVarse'}</strong>
            <span className="inbox__subject">Your password reset code</span>
          </span>
        </div>
      </figure>
      <p className="setting__about">{view.emailName ? 'UniVarse still sends it, from its own address.' : 'You haven’t chosen yet, so your emails say UniVarse.'}</p>
      {messages}
      {open ? (
        <form ref={form} method="post" className="setting__form" noValidate onSubmit={(e) => void submit(e)}>
          <fieldset className="setting__choice">
            <legend className="uv-field__label">Which name to use</legend>
            {(['SHORT', 'LEGAL'] as const).map((k) => (
              <label key={k} className="setting__option">
                <input type="radio" name="emailName" value={k} checked={choice === k} onChange={() => setChoice(k)} />
                {view.names[k]}
                <span className="setting__standard">{k === 'SHORT' ? 'Short name' : 'Full name'}</span>
              </label>
            ))}
          </fieldset>
          <Actions save="Save changes" busy={busy} disabled={choice === null || choice === view.emailName} onCancel={cancel} />
        </form>
      ) : null}
    </Row>
  );
}

function ReplyTo({ confirm, othersOpen, ...part }: Part & { confirm: (code: string) => Promise<true | string | null>; othersOpen: boolean }) {
  const { view, open, busy, save, messages } = part;
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string>();
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string>();
  const { form, opener, close, focusWrong } = useRowForm(part, open && address.trim() !== '', part.onNudge);
  const { replyTo, pendingReplyTo: waiting } = view;
  const done = () => {
    setAddress('');
    setError(undefined);
    setCode('');
    setCodeError(undefined);
    close();
  };
  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const r = ReplyAddress.safeParse(address);
    const wrong = !r.success ? r.error.issues[0]?.message : r.data === replyTo?.address ? 'Replies already go to this address.' : undefined;
    setError(wrong);
    if (wrong !== undefined || !r.success) {
      focusWrong();
      return;
    }
    const saved = await save({ replyTo: r.data });
    if (saved === true) done();
    else if (saved) setError(saved);
  };
  const enter = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const ok = await confirm(code);
    if (ok === true) {
      setCode('');
      opener.current?.focus();
    } else if (ok) setCodeError(ok);
  };
  // As above: this form goes too, and the row's button is what stays.
  const forget = async () => {
    if ((await save({ replyTo: replyTo?.address ?? null })) === true) opener.current?.focus();
  };
  return (
    <Row title="Where replies go" status={waiting ? <span className="status status--wait">Waiting for its code</span> : null} change={replyTo || waiting ? 'Change' : 'Add an address'} part={part} opener={opener}>
      <p className="setting__summary">{replyTo ? <span className="setting__figure setting__figure--text">{replyTo.address}</span> : 'No reply address. A reply to your emails reaches nobody.'}</p>
      {replyTo ? <p className="setting__about">Confirmed on {byWhom(replyTo.confirmedAt, null)}.</p> : null}
      {messages}
      {waiting && !open ? (
        <div className="setting__pending">
          <p className="setting__about">
            <strong>{waiting.address}</strong> isn’t used yet. {replyTo ? `Replies keep going to ${replyTo.address} until its code is entered.` : 'It starts once its code is entered.'}
          </p>
          {view.canManage ? (
            <form method="post" className="setting__form" noValidate onSubmit={(e) => void enter(e)}>
              <CodeField
                label={`Code sent to ${waiting.address}`}
                value={code}
                error={codeError}
                onChange={(v) => {
                  setCode(v);
                  setCodeError(undefined);
                }}
              />
              <div className="setting__actions">
                <Button type="submit" variant={othersOpen ? 'quiet' : 'action'} pending={busy} disabled={code.length !== 6}>
                  Confirm this address
                </Button>
                <Button type="button" variant="plain" disabled={busy} onClick={() => void save({ replyTo: waiting.address })}>
                  Send a new code
                </Button>
                <Button type="button" variant="plain" disabled={busy} onClick={() => void forget()}>
                  Don’t use it
                </Button>
              </div>
            </form>
          ) : null}
        </div>
      ) : null}
      {open ? (
        <form ref={form} method="post" className="setting__form" noValidate onSubmit={(e) => void submit(e)}>
          <TextField
            label="New reply address"
            name="replyTo"
            type="email"
            inputMode="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={address}
            error={error}
            hint="We’ll email it a 6-digit code, so make sure you can open that inbox."
            onChange={(e) => {
              setAddress(e.currentTarget.value);
              setError(undefined);
            }}
          />
          <Actions save="Send the code" busy={busy} disabled={address.trim() === ''} onCancel={() => { part.clear(); done(); }}>
            {replyTo ? (
              <Button type="button" variant="plain" disabled={busy} onClick={() => void save({ replyTo: null }).then((ok) => { if (ok === true) done(); })}>
                Use no reply address
              </Button>
            ) : null}
          </Actions>
        </form>
      ) : null}
    </Row>
  );
}

function SenderId(part: Part) {
  const { view, open, busy, save, messages } = part;
  const [draft, setDraft] = useState(view.sms?.senderId ?? '');
  const [error, setError] = useState<string>();
  const { form, opener, close, focusWrong } = useRowForm(part, open && draft.trim() !== (view.sms?.senderId ?? ''), part.onNudge);
  const finish = (to: string) => {
    setDraft(to);
    setError(undefined);
    close();
  };
  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const r = SmsSenderId.safeParse(draft);
    setError(r.success ? undefined : r.error.issues[0]?.message);
    if (!r.success) {
      focusWrong();
      return;
    }
    const saved = await save({ senderId: r.data });
    if (saved === true) finish(r.data);
    else if (saved) setError(saved);
  };
  return (
    <Row title="Sender ID" status={view.sms ? <span className="status status--wait">Requested</span> : null} change={view.sms ? 'Change' : 'Request one'} part={part} opener={opener}>
      <p className="setting__summary">{view.sms ? <span className="setting__figure setting__figure--text">{view.sms.senderId}</span> : 'None requested yet.'}</p>
      <p className="setting__about">The name on your text messages, in place of a phone number. UniVarse registers it with the networks before your first text goes out.</p>
      {messages}
      {open ? (
        <form ref={form} method="post" className="setting__form" noValidate onSubmit={(e) => void submit(e)}>
          <TextField
            label="Sender ID"
            name="senderId"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={draft}
            error={error}
            hint="3 to 11 letters and digits, such as your initials. Not a general word like INFO."
            onChange={(e) => {
              setDraft(e.currentTarget.value);
              setError(undefined);
            }}
          />
          <Actions save="Request it" busy={busy} disabled={draft.trim() === (view.sms?.senderId ?? '')} onCancel={() => { part.clear(); finish(view.sms?.senderId ?? ''); }}>
            {view.sms ? (
              <Button type="button" variant="plain" disabled={busy} onClick={() => void save({ senderId: null }).then((ok) => { if (ok === true) finish(''); })}>
                Withdraw the request
              </Button>
            ) : null}
          </Actions>
        </form>
      ) : null}
    </Row>
  );
}
