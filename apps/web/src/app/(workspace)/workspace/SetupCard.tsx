import { Card, ClipboardCheck, buttonClass } from '@univarse/ui';
import Link from 'next/link';
import { serverGet } from '@/lib/server-api';
import { progress, setupRows, type Viewer } from './settings/setup/words';

/**
 * Spec 0050 C13: what's left to set up, on Home, for the people who can see Settings, until everything passes. When it
 * can't be read, Home shows without it.
 */
export async function SetupCard({ me, products }: { me: Viewer; products: readonly string[] }) {
  if (!me.permissions.includes('settings.tenant.view')) return null;
  const res = await serverGet((api) => api.GET('/api/v1/setup')).catch(() => null); // no answer at all throws
  if (res?.status !== 200 || !res.data || res.data.complete) return null;
  const rows = setupRows(res.data, me, products);
  const { done, of } = progress(rows);
  const next = rows.find((r) => r.state === 'TO_DO');
  return (
    <Card>
      <div className="list__row list__row--flat">
        <span className="uv-icon-tile">
          <ClipboardCheck />
        </span>
        <span className="list__text">
          <span className="list__title">
            Setting up: {done} of {of} done
          </span>
          {next ? (
            <span className="list__meta">
              Next, {next.title.charAt(0).toLowerCase() + next.title.slice(1)}. {next.says}
            </span>
          ) : null}
        </span>
        <Link className={buttonClass('quiet')} href="/workspace/settings/setup">
          See the checklist
        </Link>
      </div>
    </Card>
  );
}
