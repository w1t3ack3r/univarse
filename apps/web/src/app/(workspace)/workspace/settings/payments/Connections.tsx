'use client';

import { messageFor, PROVIDERS } from '@univarse/contracts';
import { Button, Card, Lock, Notice } from '@univarse/ui';
import { PasswordField, TextField } from '@univarse/ui/client';
import { useId, useState, type SubmitEvent } from 'react';
import { asError } from '../../task';
import { useStepUp } from '@/components/StepUp';
import { client, unwrap, type ApiError, type ResponseBody } from '@/lib/client-api';
import { byWhom, useOneOpen, useRowForm, type OpenRow } from '../one-open';
import { pathOf, problemsIn, toDraft, toInput, type Draft } from './connection-form';

type Connection = ResponseBody<'/api/v1/integrations', 'get'>['data'][number];

/** Spec 0050 Q9: every provider, connected or not, as one list. One form is open at a time. */
export function Connections({ initial, canManage, who }: { initial: readonly Connection[]; canManage: boolean; who: string }) {
  const { row } = useOneOpen();
  return (
    <>
      <Card>
        <ul className="setting-list">
          {initial.map((c) => (
            <Provider key={c.provider} initial={c} canManage={canManage} {...row(c.provider)} />
          ))}
        </ul>
      </Card>
      <p className="setting__meta">
        {canManage ? 'Every change is recorded, and emailed to all your administrators.' : `Only ${who} can change these.`} Secret keys are encrypted, and nobody can see one again once it’s saved.
      </p>
    </>
  );
}

function Provider({ initial, canManage, ...row }: { initial: Connection; canManage: boolean } & OpenRow) {
  const { open, onOpen } = row;
  const withStepUp = useStepUp();
  const titleId = useId();
  const [view, setView] = useState(initial);
  const [draft, setDraft] = useState<Draft>(() => toDraft(initial.provider, initial.publicValues));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [removing, setRemoving] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info'; text: string } | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);

  const { provider } = view;
  const { name, ask, fields } = PROVIDERS[provider];
  const kept = view.secrets.map((s) => s.field);
  const asSaved = toDraft(provider, view.publicValues);
  const dirty = open && fields.some((f) => draft[pathOf(f)] !== asSaved[pathOf(f)]);
  const { form, opener, close, focusFirst } = useRowForm(row, dirty, () => setNotice({ tone: 'info', text: `Save or cancel your changes to ${name} first.` }));

  // Whatever was typed goes with the form: a secret isn't kept on the page.
  const show = (next: Connection) => {
    setView(next);
    setDraft(toDraft(provider, next.publicValues));
    setErrors({});
    setTried(false);
    setRemoving(false);
  };
  const cancel = () => {
    show(view);
    setNotice(null);
    setFailure(null);
    close();
  };
  const edit = (path: string, value: string) => {
    const next = { ...draft, [path]: value };
    setDraft(next);
    setNotice(null);
    if (tried) setErrors(problemsIn(provider, next, kept));
  };

  async function run(which: 'save' | 'remove', call: () => Promise<Connection>) {
    setBusy(which);
    setFailure(null);
    setNotice(null);
    try {
      const done = await withStepUp(call);
      if (!done) return; // they closed "confirm it's you"
      show(done);
      setNotice({ tone: 'success', text: which === 'remove' ? `${name} is removed, and its keys are erased.` : 'Saved. Payments start with Bursary.' });
      close();
    } catch (err) {
      const e = asError(err);
      if (e.status === 412 || e.status === 404) {
        // Someone else changed it first: show theirs, and keep nothing of ours.
        await unwrap(client.GET('/api/v1/integrations'))
          .then((all) => {
            const latest = all.data.find((c) => c.provider === provider);
            if (!latest) throw e;
            show(latest);
            setNotice({ tone: 'info', text: messageFor('precondition.failed') });
          })
          .catch(() => setFailure(e));
      } else if (e.status === 422 && e.fieldErrors.length > 0) {
        setErrors(Object.fromEntries(e.fieldErrors.map((f) => [f.path, f.message])));
        setTried(true);
        requestAnimationFrame(focusFirst);
      } else setFailure(e);
    } finally {
      setBusy(null);
    }
  }

  const params = { path: { provider }, header: { 'If-Match': `"v${String(view.version)}"` } };
  const onSubmit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setTried(true);
    const found = problemsIn(provider, draft, kept);
    setErrors(found);
    if (Object.keys(found).length > 0) requestAnimationFrame(focusFirst);
    else void run('save', () => unwrap(client.PUT('/api/v1/integrations/{provider}', { params, body: toInput(provider, draft) })));
  };

  return (
    <li className="setting" aria-labelledby={titleId}>
      <div className="setting__head">
        <h2 className="setting__title" id={titleId}>
          {name}
        </h2>
        <span className={view.connected ? 'status status--on' : 'status status--off'}>{view.connected ? 'Connected for testing' : 'Not connected'}</span>
        {canManage && !open ? (
          <Button ref={opener} type="button" variant="quiet" className="setting__change" aria-label={`${view.connected ? 'Change' : 'Connect'} ${name}`} onClick={() => { setNotice(null); onOpen(); }}>
            {view.connected ? 'Change' : 'Connect'}
          </Button>
        ) : null}
      </div>

      {view.connected && !open ? (
        <dl className="connection">
          {fields.map((f) => {
            const set = view.secrets.find((s) => s.field === f.key);
            return (
              <div key={f.key} className="connection__field">
                <dt>{f.label}</dt>
                {f.secret ? (
                  <dd className="connection__set">
                    {set ? <Lock size={16} /> : null}
                    {set ? `Set on ${byWhom(set.setAt, set.setBy)}` : 'Not set'}
                  </dd>
                ) : (
                  <dd>{(view.publicValues[f.key] ?? '').replaceAll(',', ', ')}</dd>
                )}
              </div>
            );
          })}
        </dl>
      ) : null}

      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      {failure ? <Notice requestId={failure.requestId}>{failure.message}</Notice> : null}

      {open ? (
        <>
          <p className="setting__about">{ask}</p>
          <form ref={form} method="post" className="setting__form connection__form" noValidate autoComplete="off" onSubmit={onSubmit} aria-labelledby={titleId}>
            {fields.map((f) => {
              const path = pathOf(f);
              const input = { label: f.required ? f.label : `${f.label} (optional)`, name: path, value: draft[path] ?? '', error: errors[path], onChange: (e: { currentTarget: { value: string } }) => edit(path, e.currentTarget.value) };
              return f.secret ? (
                <PasswordField key={path} {...input} what={f.label.toLowerCase()} autoComplete="new-password" hint={kept.includes(f.key) ? 'Already set. Leave this empty to keep it.' : f.help} />
              ) : (
                <TextField key={path} {...input} autoComplete="off" autoCapitalize="none" spellCheck={false} hint={f.help} />
              );
            })}
            {removing ? (
              <div className="setting__confirm" role="group" aria-label={`Remove ${name}`}>
                <p>Remove {name} and erase its keys? To connect it again, you’ll need to enter them again.</p>
                <div className="row-actions">
                  <Button type="button" variant="quiet" pending={busy === 'remove'} onClick={() => void run('remove', () => unwrap(client.POST('/api/v1/integrations/{provider}/remove', { params })))}>
                    Yes, remove
                  </Button>
                  <Button type="button" variant="plain" disabled={busy !== null} onClick={() => setRemoving(false)}>
                    Keep it
                  </Button>
                </div>
              </div>
            ) : (
              <div className="setting__actions">
                <Button type="submit" pending={busy === 'save'} disabled={!dirty || busy !== null}>
                  {view.connected ? 'Save changes' : `Connect ${name}`}
                </Button>
                <Button type="button" variant="plain" disabled={busy !== null} onClick={cancel}>
                  Cancel
                </Button>
                {view.connected ? (
                  <Button type="button" variant="plain" disabled={busy !== null} onClick={() => setRemoving(true)}>
                    Remove {name}
                  </Button>
                ) : null}
              </div>
            )}
          </form>
        </>
      ) : null}
    </li>
  );
}
