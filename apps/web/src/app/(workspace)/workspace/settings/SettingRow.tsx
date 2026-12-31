'use client';

// A setting's row and its form's buttons, shared by the settings pages whose rows aren't drawn from the registry
// (Email and SMS, Branding).
import { Button } from '@univarse/ui';
import { useId, type ReactNode, type Ref } from 'react';

/** A row: its name, state and "Change", then its value, or its form in its place. */
export function SettingRow({ title, status, change, onChange, opener, children }: { title: string; status?: ReactNode; change: string; onChange: (() => void) | null; opener: Ref<HTMLButtonElement>; children: ReactNode }) {
  const id = useId();
  return (
    <li className="setting" aria-labelledby={id}>
      <div className="setting__head">
        <h3 className="setting__title" id={id}>
          {title}
        </h3>
        {status}
        {onChange ? (
          <Button ref={opener} type="button" variant="quiet" className="setting__change" aria-label={`${change}: ${title}`} onClick={onChange}>
            {change}
          </Button>
        ) : null}
      </div>
      {children}
    </li>
  );
}

export function RowActions({ save, busy, disabled, onCancel, children }: { save: string; busy: boolean; disabled: boolean; onCancel: () => void; children?: ReactNode }) {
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
