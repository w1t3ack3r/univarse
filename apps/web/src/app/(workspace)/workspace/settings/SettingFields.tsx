'use client';

import type { SettingKind } from '@univarse/contracts';
import { AlertCircle } from '@univarse/ui';
import { TextField } from '@univarse/ui/client';
import { band, groups, inWords, options, WHOLE, type Draft, type Errors } from './setting-form';

/** Spec 0050 Q3: one form for every setting, drawn from its kind. */
export function SettingFields({ kind, label, standard, draft, errors, onEdit }: { kind: SettingKind; label: string; standard: unknown; draft: Draft; errors: Errors; onEdit: (path: string, value: string) => void }) {
  const answers = options(kind);
  if (answers.length > 0) {
    return (
      <fieldset className="setting__choice" aria-describedby={errors[WHOLE] ? 'setting-choice-error' : undefined}>
        <legend className="uv-field__label">{label}</legend>
        {answers.map((o) => (
          <label key={o.value} className="setting__option">
            <input type="radio" name={WHOLE} value={o.value} checked={draft[WHOLE] === o.value} onChange={() => onEdit(WHOLE, o.value)} />
            {o.label}
            {o.value === String(standard) ? <span className="setting__standard">Default</span> : null}
          </label>
        ))}
        {errors[WHOLE] ? (
          <span className="uv-field__error" id="setting-choice-error">
            <AlertCircle size={16} />
            {errors[WHOLE]}
          </span>
        ) : null}
      </fieldset>
    );
  }
  return groups(kind, standard).map((g) => {
    const fields = g.fields.map((f) => (
      <TextField
        key={f.path}
        label={f.label}
        name={f.path}
        inputMode="numeric"
        autoComplete="off"
        value={draft[f.path] ?? ''}
        onChange={(e) => onEdit(f.path, e.currentTarget.value)}
        hint={f.hint}
        error={errors[f.path]}
      />
    ));
    return g.legend === null ? (
      <div key="all" className="setting__fields">
        {fields}
      </div>
    ) : (
      <fieldset key={g.legend} className="setting__group">
        <legend>{g.legend}</legend>
        <div className="setting__fields">{fields}</div>
      </fieldset>
    );
  });
}

/** The value as it stands: a figure, with its bar for a range; or the table. The words carry it; the bar repeats it. */
export function SettingValue({ kind, value }: { kind: SettingKind; value: unknown }) {
  if (kind.type === 'limits') {
    const cells = value as Record<string, Record<string, number>>;
    return (
      <table className="table setting__table">
        <thead>
          <tr>
            <th scope="col">Who</th>
            {kind.columns.map((c) => (
              <th key={c.key} scope="col">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {kind.rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.label}</th>
              {kind.columns.map((c) => (
                <td key={c.key}>
                  {cells[r.key]?.[c.key]} {c.unit}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  if (kind.type === 'range') {
    const { min, max } = value as { min: number; max: number };
    const b = band(kind, value);
    return (
      <div className="setting__value">
        <p className="setting__summary">
          <span className="setting__figure">
            {min}–{max}
          </span>{' '}
          {kind.unit}
        </p>
        <Band left={b.left} width={b.width} from={String(kind.min)} to={String(kind.max)} />
      </div>
    );
  }
  if (kind.type === 'number') {
    return (
      <p className="setting__summary">
        <span className="setting__figure">{String(value)}</span> {kind.unit}
      </p>
    );
  }
  return (
    <p className="setting__summary">
      <span className="setting__figure">{inWords(kind, value)}</span>
    </p>
  );
}

/** A part of a scale (the expiry bar's language). Hidden from a screen reader: the words beside it say the same. */
export function Band({ left, width, from, to }: { left: number; width: number; from?: string; to?: string }) {
  return (
    <div className="setting-band" aria-hidden="true">
      <div className="setting-band__track">
        <span className="setting-band__fill" style={{ left: `${String(left)}%`, width: `${String(width)}%` }} />
      </div>
      {from === undefined ? null : (
        <div className="setting-band__scale">
          <span>{from}</span>
          <span>{to}</span>
        </div>
      )}
    </div>
  );
}
