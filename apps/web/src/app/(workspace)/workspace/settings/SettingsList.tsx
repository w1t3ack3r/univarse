'use client';

import { Card } from '@univarse/ui';
import type { ReactNode } from 'react';
import { useOneOpen } from './one-open';
import { SettingItem, type AnySetting } from './SettingItem';

export interface SettingsGroup {
  readonly id: string;
  readonly title: string;
  readonly settings: readonly { readonly view: AnySetting; readonly who: string }[];
  /** Shown in the same card after the settings: what the group holds that isn't one. */
  readonly also: ReactNode;
}

/** Every group's settings. One form is open at a time; one with unsaved changes is never closed for another. */
export function SettingsList({ groups }: { groups: readonly SettingsGroup[] }) {
  const { row } = useOneOpen();
  return groups.map((g) => (
    <section key={g.id} className="settings-section" aria-labelledby={`s-${g.id}`}>
      <h2 className="section-title" id={`s-${g.id}`}>
        {g.title}
      </h2>
      <Card>
        <ul className="setting-list">
          {g.settings.map(({ view, who }) => (
            <SettingItem key={view.key} initial={view} who={who} {...row(view.key)} />
          ))}
          {g.also}
        </ul>
      </Card>
    </section>
  ));
}
