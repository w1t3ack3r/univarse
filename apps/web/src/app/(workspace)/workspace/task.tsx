'use client';

// A task's form, shared by the workspace's worklist pages (Staff, spec 0044 PR C; the catalogue, spec 0047 PR D).
import { messageFor } from '@univarse/contracts';
import { Button, Notice } from '@univarse/ui';
import { TextAreaField, TextField } from '@univarse/ui/client';
import { useEffect, useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import { useStepUp } from '@/components/StepUp';
import { ApiError } from '@/lib/client-api';

/** Today in Africa/Lagos, as a calendar day. */
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());

export const asError = (err: unknown) => (err instanceof ApiError ? err : new ApiError(0, undefined, undefined));
export const words = (e: ApiError) => (e.code ? messageFor(e.code) : e.message);

/** A form's run: pending, the problem, step-up and one retry on 428 (W14). */
export function useAction() {
  const withStepUp = useStepUp();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = async <T,>(call: () => Promise<T>): Promise<T | undefined> => {
    setPending(true);
    setError(null);
    try {
      return await withStepUp(call);
    } catch (err) {
      setError(asError(err));
      return undefined;
    } finally {
      setPending(false);
    }
  };
  return { pending, error, run, setError };
}

/** A submitted form's text field, trimmed. */
export const text = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === 'string' ? v.trim() : '';
};

/**
 * One task's frame (the Structure panel's pattern): its heading takes focus, the problem sits above the fields, and its
 * submit is the screen's one lime action while it's open.
 */
export function Frame({
  title,
  lede,
  error,
  children,
  submit,
  pending,
  onCancel,
  onSubmit,
  disabled,
}: {
  title: string;
  lede?: ReactNode;
  error: ApiError | null;
  children: ReactNode;
  submit: string;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (f: FormData) => void;
  disabled?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const go = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    onSubmit(new FormData(e.currentTarget));
  };
  return (
    <form method="post" className="task" onSubmit={go} noValidate>
      <h3 className="task__title" ref={heading} tabIndex={-1}>
        {title}
      </h3>
      {lede ? <p className="task__lede">{lede}</p> : null}
      {error ? <Notice requestId={error.requestId}>{words(error)}</Notice> : null}
      {children}
      <div className="task__actions">
        <Button type="submit" pending={pending} disabled={disabled}>
          {submit}
        </Button>
        <Button type="button" variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function ReasonField({ required = true, hint }: { required?: boolean; hint?: string }) {
  return <TextAreaField label={required ? 'Reason' : 'Reason (optional)'} name="reason" rows={2} maxLength={500} required={required} hint={hint ?? 'Kept with the change, for the record.'} />;
}

/** A day field: never later than today unless `future`. */
export function DayField({ label, name, hint, future, value, required = true }: { label: string; name: string; hint?: string; future?: boolean; value?: string; required?: boolean }) {
  return <TextField label={label} name={name} type="date" defaultValue={value ?? (required ? today() : '')} {...(future ? {} : { max: today() })} required={required} hint={hint} />;
}
