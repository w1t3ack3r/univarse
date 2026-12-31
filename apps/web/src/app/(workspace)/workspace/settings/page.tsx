import { SETTING_GROUPS, SETTING_KEYS, SETTINGS, type SettingGroup } from '@univarse/contracts';
import { ArrowRight, BankCard, Calendar, Card, ClipboardCheck, Grid, IdCard, Mail, Mortarboard, Notice, OrgChart, Palette } from '@univarse/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { buildNav } from '@/lib/nav';
import { serverGet } from '@/lib/server-api';
import { requireSession } from '@/lib/session';
import { storage } from './setting-form';
import { SETTING_LINKS, whoCan } from './setting-links';
import { Band } from './SettingFields';
import { SettingsList } from './SettingsList';
import './settings.css';

export const metadata: Metadata = { title: 'Settings' };

const TITLE: Record<SettingGroup, string> = { security: 'Signing in', records: 'Files', registration: 'Course registration' };
/** A group whose settings all belong to a product that's switched off. */
const OFF: Partial<Record<SettingGroup, string>> = { registration: 'Course registration settings appear here once Academics is switched on for your institution.' };
const ICON = { '/workspace/settings/setup': ClipboardCheck, '/workspace/settings/branding': Palette, '/workspace/settings/payments': BankCard, '/workspace/settings/messaging': Mail, '/workspace/products': Grid, '/workspace/structure/types': OrgChart, '/workspace/staff/settings': IdCard, '/workspace/academic-settings': Mortarboard } as Record<string, typeof Grid>;

/**
 * Spec 0007 ST13, spec 0050 Q3, Q4: the home of everything the institution configures: its settings, drawn from the
 * registry by group, its storage, and the pages that hold the rest. Everyone with settings.tenant.view reads; only a
 * key's own managers get its form. The API enforces all of it.
 */
export default async function SettingsPage() {
  const me = await requireSession();
  const [res, use, products] = await Promise.all([
    serverGet((api) => api.GET('/api/v1/settings')),
    serverGet((api) => api.GET('/api/v1/storage')),
    serverGet((api) => api.GET('/api/v1/products')),
  ]);
  if (res.status === 403 || res.status === 404) notFound();
  const views = res.status === 200 ? res.data?.data : undefined;
  const links = buildNav(SETTING_LINKS, me.permissions, products.data?.data ?? ['core']);

  return (
    <div className="page">
      <h1 className="page__title">Settings</h1>
      <p className="page__lede">Rules your institution sets for itself. Every change takes effect straight away and is recorded with who made it.</p>

      {views ? (
        <SettingsList
          groups={SETTING_GROUPS.filter((g) => SETTING_KEYS.some((k) => SETTINGS[k].group === g)).map((g) => {
            const settings = views.filter((v) => v.group === g).map((view) => ({ view, who: whoCan(SETTINGS[view.key].manage) }));
            return {
              id: g,
              title: TITLE[g],
              settings,
              also: g === 'records' ? <Storage use={use.status === 200 && use.data ? use.data : null} /> : settings.length === 0 ? <li className="setting setting--none">{OFF[g]}</li> : null,
            };
          })}
        />
      ) : (
        <Notice requestId={res.requestId}>Your settings couldn’t be loaded. Reload the page to try again.</Notice>
      )}

      {links.length > 0 ? (
        <section className="settings-section" aria-labelledby="s-elsewhere">
          <h2 className="section-title" id="s-elsewhere">
            On their own pages
          </h2>
          <Card>
            <ul className="list">
              {links.map((l) => {
                const Icon = ICON[l.href] ?? Calendar;
                return (
                  <li key={l.href}>
                    <Link className="list__row" href={l.href}>
                      <span className="uv-icon-tile">
                        <Icon />
                      </span>
                      <span className="list__text">
                        <span className="list__title">{l.label}</span>
                        <span className="list__meta">
                          {l.holds}
                          {l.manage ? ` Changed by ${whoCan(l.manage)}.` : ''}
                        </span>
                      </span>
                      <ArrowRight />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Card>
        </section>
      ) : null}
    </div>
  );
}

/** Spec 0050 Q7: the limit is UniVarse's, so it's shown here and not set here. */
function Storage({ use }: { use: { limitBytes: number; usedBytes: number } | null }) {
  const s = use ? storage(use) : null;
  return (
    <li className="setting" aria-labelledby="s-storage">
      <div className="setting__head">
        <h3 className="setting__title" id="s-storage">
          Storage
        </h3>
        {s?.full ? <span className="status status--wait">Full</span> : null}
      </div>
      {s ? (
        <div className="setting__value">
          <p className="setting__summary">
            <span className="setting__figure">{s.words}</span> used
          </p>
          <Band left={0} width={s.percent} />
        </div>
      ) : (
        <p className="setting__about">How much is used couldn’t be loaded. Reload the page to try again.</p>
      )}
      <p className="setting__about">
        {s?.full ? 'New files can’t be uploaded until there’s room. Nothing already stored is deleted. ' : ''}
        This covers every file your people upload. UniVarse sets the limit as part of your plan: ask UniVarse if you need more.
      </p>
    </li>
  );
}
