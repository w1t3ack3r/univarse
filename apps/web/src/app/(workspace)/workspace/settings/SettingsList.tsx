'use client';

import { Card } from '@univarse/ui';
import { useCallback, useRef, useState, type ReactNode } from 'react';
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
  const [open, setOpen] = useState<string | null>(null);
  const [nudge, setNudge] = useState({ key: '', times: 0 });
  const unsaved = useRef(false);
  const onDirty = useCallback((is: boolean) => {
    unsaved.current = is;
  }, []);
  return groups.map((g) => (
    <section key={g.id} className="settings-section" aria-labelledby={`s-${g.id}`}>
      <h2 className="section-title" id={`s-${g.id}`}>
        {g.title}
      </h2>
      <Card>
        <ul className="setting-list">
          {g.settings.map(({ view, who }) => (
            <SettingItem
              key={view.key}
              initial={view}
              who={who}
              open={open === view.key}
              nudge={nudge.key === view.key ? nudge.times : 0}
              onOpen={() => {
                if (open !== null && unsaved.current) setNudge((n) => ({ key: open, times: n.times + 1 }));
                else setOpen(view.key);
              }}
              onClose={() => setOpen(null)}
              onDirty={onDirty}
            />
          ))}
          {g.also}
        </ul>
      </Card>
    </section>
  ));
}
