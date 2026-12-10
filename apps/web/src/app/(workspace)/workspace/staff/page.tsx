import { Briefcase, buttonClass, Sliders, Upload, Users } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { Desk } from './Desk';
import { RollView } from './RollView';
import { isUuid, param } from './words';
import '../worklist.css';
import './staff.css';

export const metadata: Metadata = { title: 'Staff' };

const SERVICE = new Set(['IN_SERVICE', 'AWAY', 'SEPARATED']);
const PAGE = '50';

/**
 * Spec 0044 PR C, the surface's direction ("the desk first"): what waits on the person, each a short worklist linking to
 * its own list, then the institution's staff roll (search, filters, a page at a time). The API decides what's shown: a
 * viewer (an HOD) gets the roll of their unit and no desk; filters offer only what they may see (Q20). The address holds
 * the filters' ids, never a search (a name: no PII in URLs); the roll searches and pages through the API.
 */
export default async function StaffPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireSession();
  const sp = await searchParams;
  const held = (p: string) => me.permissions.includes(p) || (me.unitPermissions ?? []).includes(p);
  const manager = held('staff.profile.manage');
  const appointer = held('staff.appointment.manage');
  const cataloguer = me.permissions.includes('staff.catalogue.manage');

  const unitId = isUuid(param(sp, 'unitId')) ? param(sp, 'unitId') : undefined;
  const categoryId = isUuid(param(sp, 'categoryId')) ? param(sp, 'categoryId') : undefined;
  const rankId = isUuid(param(sp, 'rankId')) ? param(sp, 'rankId') : undefined;
  const serviceState = SERVICE.has(param(sp, 'serviceState') ?? '') ? (param(sp, 'serviceState') as 'IN_SERVICE' | 'AWAY' | 'SEPARATED') : undefined;
  const statusId = manager && isUuid(param(sp, 'statusId')) ? param(sp, 'statusId') : undefined;
  const invitable = manager && param(sp, 'invitable') === 'true' ? ('true' as const) : undefined;
  const filters = { unitId, categoryId, rankId, serviceState, statusId, invitable };
  const query = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined)) as Record<string, string>;

  const [list, desk, catalogues, units] = await Promise.all([
    serverGet((api) => api.GET('/api/v1/staff', { params: { query: { ...query, limit: PAGE } } })),
    serverGet((api) => api.GET('/api/v1/staff/desk')),
    serverGet((api) => api.GET('/api/v1/staff/catalogues')),
    serverGet((api) => api.GET('/api/v1/org/units')),
  ]);
  if (list.status === 403 || list.status === 404) notFound();

  const filtered = Object.keys(query).length > 0;
  const rows = list.status === 200 && list.data ? list.data.data : [];
  const next = list.status === 200 && list.data ? list.data.page.nextCursor : null;

  return (
    <div className="page page--wide staff">
      <div className="staff__head">
        <div>
          <h1 className="page__title">Staff</h1>
          <p className="page__lede">
            {manager ? 'What’s waiting on you, then everyone on the staff roll you look after.' : 'The staff of the units you look after: who they are, where they work and their offices.'}
          </p>
        </div>
        <nav className="staff__tools" aria-label="Staff pages">
          <Link className={buttonClass('quiet')} href="/workspace/staff/offices">
            <Briefcase size={20} />
            Offices
          </Link>
          <Link className={buttonClass('quiet')} href="/workspace/staff/bodies">
            <Users size={20} />
            Governance bodies
          </Link>
          {cataloguer ? (
            <Link className={buttonClass('quiet')} href="/workspace/staff/settings">
              <Sliders size={20} />
              Staff settings
            </Link>
          ) : null}
          {manager ? (
            <Link className={`${buttonClass('action')} staff__import`} href="/workspace/imports/new?importer=staff.profiles">
              <Upload size={20} />
              Import staff
            </Link>
          ) : null}
        </nav>
      </div>

      {desk.status === 200 && desk.data && !filtered ? <Desk counts={desk.data} manager={manager} appointer={appointer} /> : null}

      <section className="roll" aria-labelledby="roll-title">
        <RollView
          initial={{ rows, next, failed: list.status === 200 ? null : (list.requestId ?? '') }}
          start={{ q: '', unitId: unitId ?? '', categoryId: categoryId ?? '', rankId: rankId ?? '', serviceState: serviceState ?? '', statusId: statusId ?? '', invitable: invitable === 'true' }}
          catalogues={catalogues.status === 200 && catalogues.data ? catalogues.data : null}
          units={units.status === 200 && units.data ? units.data.data.filter((u) => u.parentId !== null) : []}
          manager={manager}
        />
      </section>
    </div>
  );
}
