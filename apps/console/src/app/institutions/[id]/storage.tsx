'use client';

import { BYTES_PER_GB, STORAGE_LIMIT_GB } from '@univarse/contracts';
import { Button, ChevronDown } from '@univarse/ui';
import { TextField } from '@univarse/ui/client';
import { useState, type SubmitEvent } from 'react';
import { useStepUp } from '../../../components/step-up';
import { api, field } from '../../../lib/api';
import type { Changing, Tenant } from './institution-view';

const gigabytes = new Intl.NumberFormat('en-NG', { maximumFractionDigits: 2 });
const said = (gb: number) => `${gigabytes.format(gb)} GB`;
const { min, max } = STORAGE_LIMIT_GB;

/**
 * Spec 0050 Q7: how much an institution may store, part of its plan. Only UniVarse sets it, with a reason. Its use is
 * the institution's own data, so it isn't shown here: its staff see it under Settings.
 */
export function StorageSection({ tenant, canEntitle, changing }: { tenant: Tenant; canEntitle: boolean; changing: Changing }) {
  const stepUp = useStepUp();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string>();
  const now = tenant.storageLimitBytes / BYTES_PER_GB;

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const typed = field(data, 'limitGb').trim();
    const limitGb = /^\d+$/.test(typed) ? Number(typed) : Number.NaN;
    if (!(limitGb >= min && limitGb <= max)) {
      setProblem(`Enter a whole number from ${gigabytes.format(min)} to ${gigabytes.format(max)}.`);
      e.currentTarget.querySelector<HTMLInputElement>('[name="limitGb"]')?.focus();
      return;
    }
    setProblem(undefined);
    setBusy(true);
    stepUp(async () => {
      await api('PUT', `/tenants/${tenant.id}/storage`, { limitGb, reason: field(data, 'reason') });
      return true;
    })
      .then((ok) => {
        if (!ok) return; // the step-up was cancelled
        setOpen(false);
        changing.changed(`${tenant.shortName} can now store ${said(limitGb)}.${limitGb < now ? ' Nothing was deleted. If it already holds more, new uploads are refused until there’s room.' : ''}`);
      })
      .catch(changing.failed)
      .finally(() => setBusy(false));
  };

  return (
    <section className="pc-section" aria-labelledby="t-storage">
      <h2 id="t-storage" className="pc-section__title">
        Storage
      </h2>
      <div className="pc-review">
        <div className="pc-review__row">
          <div className="pc-review__who">
            <p className="pc-member__name">{said(now)}</p>
            <p className="pc-note">The most its people’s files may take up. Its administrators see how much is used under Settings.</p>
          </div>
          {canEntitle ? (
            <details className="pc-disclosure pc-product__action" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
              <summary className="uv-link">
                Change the limit
                <ChevronDown size={18} />
              </summary>
              <form method="post" className="pc-form pc-form--narrow pc-disclosure__body" onSubmit={submit} noValidate>
                <TextField label="New limit, in GB" name="limitGb" inputMode="numeric" autoComplete="off" defaultValue={String(now)} hint={`${gigabytes.format(min)} to ${gigabytes.format(max)}.`} error={problem} required />
                <div className="uv-field">
                  <label className="uv-field__label" htmlFor="reason-storage">
                    Why?
                  </label>
                  <textarea id="reason-storage" name="reason" className="uv-field__input pc-textarea" rows={2} minLength={5} maxLength={500} required />
                  <p className="pc-note">Kept in the audit log. Don’t include anyone’s personal details.</p>
                </div>
                <div className="pc-row-actions pc-row-actions--start">
                  <Button type="submit" variant="quiet" pending={busy}>
                    Change the limit
                  </Button>
                </div>
              </form>
            </details>
          ) : null}
        </div>
      </div>
    </section>
  );
}
