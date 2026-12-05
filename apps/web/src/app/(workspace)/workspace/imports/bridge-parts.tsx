'use client';

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { columnName, type SheetView } from './words';

/** Up to this many of the file's columns show before the rest fold away (the brief's "N more columns"). */
export const SHOWN = 12;

export interface Column {
  i: number;
  heading: string;
  samples: string[];
}
export interface Link {
  col: number;
  target: string;
}
interface Line {
  key: string;
  d: string;
  hot: boolean;
}

/** The sheet's columns under the heading row: each with its heading and up to three values below it. */
export function useColumns(sv: SheetView | null, headerRow: number | null): Column[] {
  const header = sv?.rows.find((r) => r.n === headerRow);
  const below = useMemo(() => (sv && headerRow !== null ? sv.rows.filter((r) => r.n > headerRow) : []), [sv, headerRow]);
  const width = useMemo(() => Math.max(header?.cells.length ?? 0, ...below.map((r) => r.cells.length)), [header, below]);
  return useMemo(
    () =>
      Array.from({ length: width }, (_, i) => ({
        i,
        heading: (header?.cells[i] ?? '').trim(),
        samples: below
          .map((r) => (r.cells[i] ?? '').trim())
          .filter(Boolean)
          .slice(0, 3),
      })).filter((c) => c.heading || c.samples.length),
    [width, header, below],
  );
}

/**
 * The bridge's lines (spec 0043's signature): measured from the rendered chips and fields, redrawn when anything moves.
 * Each line turns at its own place in the gap, so no two run down the same path.
 */
export function useLines(links: readonly Link[], hot: string | null, redraw: readonly unknown[]) {
  const stage = useRef<HTMLDivElement>(null);
  const chips = useRef(new Map<number, HTMLElement>());
  const targets = useRef(new Map<string, HTMLElement>());
  const [lines, setLines] = useState<Line[]>([]);
  const measure = useCallback(() => {
    const box = stage.current?.getBoundingClientRect();
    if (!box) return;
    const next: Line[] = [];
    links.forEach((l, k) => {
      const a = chips.current.get(l.col)?.getBoundingClientRect();
      const b = targets.current.get(l.target)?.getBoundingClientRect();
      if (!a || !b || a.width === 0 || b.width === 0) return;
      const x1 = a.right - box.left;
      const y1 = a.top + a.height / 2 - box.top;
      const x2 = b.left - box.left;
      const y2 = b.top + Math.min(28, b.height / 2) - box.top;
      const mid = Math.round(x1 + ((x2 - x1) * (k + 1)) / (links.length + 1));
      next.push({ key: `${String(l.col)}-${l.target}`, d: `M${String(x1)} ${String(y1)}H${String(mid)}V${String(y2)}H${String(x2)}`, hot: hot === l.target || hot === `col-${String(l.col)}` });
    });
    setLines(next);
  }, [links, hot]);
  useLayoutEffect(() => {
    measure();
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure, ...redraw]);
  const chipRef = (i: number) => (el: HTMLElement | null) => {
    if (el) chips.current.set(i, el);
    else chips.current.delete(i);
  };
  const targetRef = (key: string) => (el: HTMLElement | null) => {
    if (el) targets.current.set(key, el);
    else targets.current.delete(key);
  };
  return { stage, lines, chipRef, targetRef };
}

/** The file's side of the bridge: a chip per column, the unused folded past twelve. */
export function FileColumns({
  columns,
  used,
  hot,
  setHot,
  more,
  setMore,
  chipRef,
}: {
  columns: readonly Column[];
  used: ReadonlySet<number>;
  hot: string | null;
  setHot: (h: string | null) => void;
  more: boolean;
  setMore: (f: (m: boolean) => boolean) => void;
  chipRef: (i: number) => (el: HTMLElement | null) => void;
}) {
  const shown = more ? columns : columns.filter((c, n) => n < SHOWN || used.has(c.i));
  const folded = columns.length - shown.length;
  return (
    <section className="bridge__file" aria-labelledby="bridge-file-title">
      <h2 id="bridge-file-title" className="bridge__side-title">
        Your file’s columns
      </h2>
      <ul className="bridge__chips">
        {shown.map((c) => (
          <li
            key={c.i}
            className={`bridge__chip${used.has(c.i) ? ' is-used' : ''}${hot === `col-${String(c.i)}` ? ' is-hot' : ''}`}
            ref={chipRef(c.i)}
            onMouseEnter={() => setHot(`col-${String(c.i)}`)}
            onMouseLeave={() => setHot(null)}
          >
            <span className="bridge__chip-head">
              <span className="bridge__letter">{columnName(c.i)}</span>
              <span className="bridge__heading">{c.heading || 'No heading'}</span>
            </span>
            <span className="bridge__samples">{c.samples.length ? c.samples.join(' · ') : 'Empty below the headings'}</span>
            {!used.has(c.i) ? <span className="bridge__left-out">Left out</span> : null}
          </li>
        ))}
      </ul>
      {folded > 0 || more ? (
        <button type="button" className="bridge__more" onClick={() => setMore((m) => !m)} aria-expanded={more}>
          {more ? 'Fold the unused columns' : `${String(folded)} more ${folded === 1 ? 'column' : 'columns'}, left out`}
        </button>
      ) : null}
    </section>
  );
}

export function Lines({ lines }: { lines: readonly Line[] }) {
  return (
    <svg className="bridge__lines" aria-hidden="true" focusable="false">
      {lines.map((l) => (
        <path key={l.key} d={l.d} className={l.hot ? 'is-hot' : undefined} />
      ))}
    </svg>
  );
}
