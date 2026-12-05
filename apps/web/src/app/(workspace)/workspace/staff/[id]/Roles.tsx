'use client';

import { Button, Card, Key, Notice } from '@univarse/ui';
import { SelectField } from '@univarse/ui/client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { client, unwrap, type ResponseBody } from '@/lib/client-api';
import { DayField, Frame, ReasonField, text, useAction } from '../forms';
import { instant, type Grant, type StaffView } from '../words';

type RoleOption = ResponseBody<'/api/v1/staff/roles', 'get'>['data'][number];

const runs = (g: Grant) => g.revokedAt === null && (g.validTo === null || new Date(g.validTo) > new Date());

/**
 * Roles and where each comes from (Q13, Q16): from an office (changed only through the appointment) or granted
 * directly. Granting and revoking need identity.role.assign and a fresh step-up; Dean and HOD come only with an office,
 * and nobody grants themselves.
 */
export function Roles({ staff, grants, options }: { staff: StaffView; grants: readonly Grant[]; options: readonly RoleOption[] | null }) {
  const router = useRouter();
  const [task, setTask] = useState<'grant' | Grant | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const { pending, error, run, setError } = useAction();
  const current = grants.filter(runs);
  const past = grants.filter((g) => !runs(g));
  const direct = (options ?? []).filter((r) => r.directGrant);
  const [roleId, setRoleId] = useState('');
  const chosen = direct.find((r) => r.id === roleId);
  const scopes = (chosen?.grantableAt ?? []).filter((s): s is 'INSTITUTION' | 'ORG_UNIT' => s === 'INSTITUTION' || s === 'ORG_UNIT');
  const finish = (m: string) => {
    setTask(null);
    setDone(m);
    router.refresh();
  };
  const where = (g: Grant) => (g.scope === 'INSTITUTION' ? 'Across the institution' : (g.unit?.name ?? 'A unit'));

  return (
    <Card className="person__section" aria-labelledby="roles-title">
      <h2 id="roles-title" className="section-title">
        Roles
      </h2>
      {done ? (
        <Notice tone="success">
          <span role="status">{done}</span>
        </Notice>
      ) : null}
      <ul className="plain-rows">
        {current.map((g) => (
          <li key={g.id} className="plain-row plain-row--split">
            <span className="plain-row__text">
              <span className="plain-row__main">
                {g.role.name}
                <span className={`source source--${g.source.toLowerCase()}`}>{g.source === 'APPOINTMENT' ? 'From an office' : 'Granted directly'}</span>
              </span>
              <span className="plain-row__meta">
                {where(g)} · from {instant(g.validFrom)}
                {g.validTo ? ` until ${instant(g.validTo)}` : ''}
                {/* A direct grant's reason is a person's words; an office's grant has the chip instead of a code. */}
                {g.source === 'DIRECT' && g.reason ? ` · “${g.reason}”` : ''}
              </span>
            </span>
            {options && g.source === 'DIRECT' ? (
              <Button
                type="button"
                variant="plain"
                onClick={() => {
                  setError(null);
                  setTask(g);
                }}
              >
                Revoke
              </Button>
            ) : null}
          </li>
        ))}
        {current.length === 0 ? <li className="plain-row plain-row--none">No role now.</li> : null}
      </ul>
      {past.length ? (
        <details className="disclosure person__past">
          <summary>Earlier roles ({past.length})</summary>
          <ul className="plain-rows">
            {past.map((g) => (
              <li key={g.id} className="plain-row">
                <span className="plain-row__main">{g.role.name}</span>
                <span className="plain-row__meta">
                  {where(g)} · {g.source === 'APPOINTMENT' ? 'from an office' : 'direct'} · {instant(g.validFrom)} to {instant(g.revokedEffectiveAt ?? g.validTo ?? g.validFrom)}
                  {g.revokeReason ? ` · ${g.revokeReason.replace(/_/g, ' ')}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {task === 'grant' ? (
        <Frame
          title="Grant a role"
          lede="Dean and HOD come only with an office. A role on a unit works there and in the units under it."
          error={error}
          submit="Grant the role"
          pending={pending}
          onCancel={() => setTask(null)}
          disabled={!chosen}
          onSubmit={(f) => {
            const scope = (text(f, 'scope') || scopes[0]) as 'INSTITUTION' | 'ORG_UNIT' | undefined;
            if (!chosen || !scope) return;
            const unitId = text(f, 'unitId');
            const validTo = text(f, 'validTo');
            void run(() =>
              unwrap(
                client.POST('/api/v1/staff/{id}/roles', {
                  params: { path: { id: staff.id } },
                  body: { roleId: chosen.id, scope, ...(scope === 'ORG_UNIT' ? { unitId } : {}), validFrom: text(f, 'validFrom'), ...(validTo ? { validTo } : {}), reason: text(f, 'reason') },
                }),
              ),
            ).then((r) => {
              if (r) finish(`${chosen.name} was granted.`);
            });
          }}
        >
          <SelectField label="Role" name="roleId" value={roleId} onChange={(e) => setRoleId(e.target.value)} required>
            <option value="" disabled>
              Choose a role
            </option>
            {direct.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </SelectField>
          {scopes.length > 1 ? (
            <SelectField label="Where" name="scope" defaultValue={scopes[0]}>
              <option value="INSTITUTION">Across the institution</option>
              <option value="ORG_UNIT">On one of their units</option>
            </SelectField>
          ) : null}
          {scopes.includes('ORG_UNIT') ? (
            <SelectField label="Unit" name="unitId" defaultValue={staff.units.find((u) => u.primary)?.unit.id ?? ''} hint="One of the units they belong to.">
              {staff.units.map((u) => (
                <option key={u.unit.id} value={u.unit.id}>
                  {u.unit.name}
                </option>
              ))}
            </SelectField>
          ) : null}
          <DayField label="From" name="validFrom" future />
          <DayField label="Until (optional)" name="validTo" future required={false} hint="The last day. Leave it empty for no end." />
          <ReasonField />
        </Frame>
      ) : task && typeof task === 'object' ? (
        <Frame
          title={`Revoke ${task.role.name}`}
          lede="It stops now. The grant stays in the record, with your reason."
          error={error}
          submit="Revoke it"
          pending={pending}
          onCancel={() => setTask(null)}
          onSubmit={(f) =>
            void run(() => unwrap(client.POST('/api/v1/staff/{id}/roles/{grantId}/revoke', { params: { path: { id: staff.id, grantId: task.id } }, body: { reason: text(f, 'reason') } }))).then((r) => {
              if (r) finish(`${task.role.name} was revoked.`);
            })
          }
        >
          <ReasonField />
        </Frame>
      ) : options ? (
        <Button
          type="button"
          variant="quiet"
          onClick={() => {
            setError(null);
            setDone(null);
            setTask('grant');
          }}
        >
          <Key size={20} />
          Grant a role
        </Button>
      ) : null}
    </Card>
  );
}
