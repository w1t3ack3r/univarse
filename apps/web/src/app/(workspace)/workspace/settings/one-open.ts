'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** One form open at a time on a page (spec 0050 A14): one thing to press, and unsaved changes never close for another. */
export function useOneOpen() {
  const [open, setOpen] = useState<string | null>(null);
  const [nudge, setNudge] = useState({ key: '', times: 0 });
  const unsaved = useRef(false);
  const onDirty = useCallback((is: boolean) => {
    unsaved.current = is;
  }, []);
  const row = (key: string) => ({
    open: open === key,
    /** Counts the times another was asked for while this one has unsaved changes. */
    nudge: nudge.key === key ? nudge.times : 0,
    onOpen: () => {
      if (open !== null && open !== key && unsaved.current) setNudge((n) => ({ key: open, times: n.times + 1 }));
      else setOpen(key);
    },
    onClose: () => setOpen((o) => (o === key ? null : o)),
    onDirty,
  });
  return { open, row };
}
export type OpenRow = ReturnType<ReturnType<typeof useOneOpen>['row']>;

/**
 * A row's form: focus goes to its first field on opening (and when it's asked to be finished first) and back to the
 * row's button on closing.
 */
export function useRowForm({ open, nudge, onClose, onDirty }: OpenRow, dirty: boolean, onNudge: () => void) {
  const form = useRef<HTMLFormElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const nudged = useRef(onNudge);
  useEffect(() => {
    nudged.current = onNudge;
  });
  // The first that's wrong; else the first field, which in a choice is the one chosen.
  const focusFirst = () => {
    const first = (what: string) => form.current?.querySelector<HTMLElement>(what);
    (first('[aria-invalid=true]') ?? first('input:not([type=radio]), input:checked') ?? first('input'))?.focus();
  };
  useEffect(() => {
    if (open) focusFirst();
  }, [open]);
  useEffect(() => {
    if (open) onDirty(dirty);
  }, [open, dirty, onDirty]);
  useEffect(() => {
    if (nudge === 0) return;
    nudged.current();
    focusFirst();
  }, [nudge]);
  const close = () => {
    onDirty(false);
    onClose();
    // The button is back once the form has gone.
    requestAnimationFrame(() => opener.current?.focus());
  };
  return { form, opener, close, focusFirst };
}

const when = new Intl.DateTimeFormat('en-NG', { dateStyle: 'long', timeZone: 'Africa/Lagos' });
/** "24 December 2026 by Ada Obi". */
export const byWhom = (at: string, by: { displayName: string } | null): string => `${when.format(new Date(at))}${by ? ` by ${by.displayName}` : ''}`;
