'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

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
 * Focus goes back to the button once the form it opened has gone. Asked for before closing and done when React has drawn
 * the button again: a frame later can come before that on a slow machine, and the focus would be lost.
 */
export function useFocusBack(open: boolean, opener: RefObject<HTMLButtonElement | null>) {
  const asked = useRef(false);
  useEffect(() => {
    if (!open && asked.current) opener.current?.focus();
    asked.current = false;
  }, [open, opener]);
  return useCallback(() => {
    asked.current = true;
  }, []);
}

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
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (open) focusFirst();
  }, [open, asked]);
  const focusBack = useFocusBack(open, opener);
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
    focusBack();
    onClose();
  };
  /** Once what was just set has been drawn: the field found wrong is only marked so then. */
  const focusWrong = () => setAsked((n) => n + 1);
  return { form, opener, close, focusWrong };
}

const when = new Intl.DateTimeFormat('en-NG', { dateStyle: 'long', timeZone: 'Africa/Lagos' });
/** "24 December 2026 by Ada Obi". */
export const byWhom = (at: string, by: { displayName: string } | null): string => `${when.format(new Date(at))}${by ? ` by ${by.displayName}` : ''}`;
