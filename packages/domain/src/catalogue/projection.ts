// Spec 0047 Q3, Q4: what an institution's profile snapshot gives its academic lists. Pure; packages/db writes it, and
// the migration's SQL does the same for institutions already live (an integration test holds the two together).
import type { AwardType, InstitutionProfile, QualificationFamily, RegulatorKey } from '../platform/profiles.js';
import { COURSE_LEVEL_LABEL_FAMILIES, COURSE_TAG_DEFAULTS, courseLevelKey, ENTRY_MODE_DEFAULTS, POSTGRADUATE_COURSE_LEVELS } from './defaults.js';

export interface CatalogueProjection {
  readonly qualifications: readonly {
    readonly key: string;
    readonly abbreviation: string;
    readonly name: string;
    readonly family: QualificationFamily;
    readonly award: AwardType;
    readonly levels: readonly string[];
    readonly regulators: readonly RegulatorKey[];
    readonly offered: boolean;
  }[];
  readonly entryModes: readonly { readonly key: string; readonly name: string; readonly families: readonly QualificationFamily[] }[];
  readonly courseLevels: readonly { readonly key: string; readonly name: string }[];
  readonly courseTags: readonly { readonly key: string; readonly name: string }[];
}

export function catalogueProjection(p: Pick<InstitutionProfile, 'qualifications'>): CatalogueProjection {
  // Every family the profile has, offered or not: turning a degree on later finds its entry modes and levels there.
  const families = new Set(p.qualifications.map((q) => q.family));
  const has = (fs: readonly QualificationFamily[]) => fs.some((f) => families.has(f));
  const levels = new Map<string, string>();
  const level = (name: string) => {
    const key = courseLevelKey(name);
    if (!levels.has(key)) levels.set(key, name);
  };
  for (const q of p.qualifications) if (COURSE_LEVEL_LABEL_FAMILIES.includes(q.family)) q.levels.forEach(level);
  for (const l of POSTGRADUATE_COURSE_LEVELS) if (has(l.families)) level(l.name);
  return {
    qualifications: p.qualifications.map((q) => ({
      key: q.key,
      abbreviation: q.abbreviation,
      name: q.name,
      family: q.family,
      award: q.award,
      levels: [...q.levels],
      regulators: [...q.regulators],
      offered: q.offered,
    })),
    entryModes: ENTRY_MODE_DEFAULTS.filter((m) => has(m.families)).map((m) => ({ key: m.key, name: m.name, families: [...m.families] })),
    courseLevels: [...levels].map(([key, name]) => ({ key, name })),
    courseTags: COURSE_TAG_DEFAULTS.map(({ key, name }) => ({ key, name })),
  };
}
