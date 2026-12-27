import type { TFunction } from 'i18next';

const PARTY = /^parties\[([A-Z_]+)\]$/;

/** The keys are built from catalogue paths, so they cannot be typed (each exists in both locales). */
const loose = (t: TFunction) => t as unknown as (key: string) => string;

/** The label of a merge-field group: `client` → "Client", `parties[PLAINTIFF]` → "Plaintiff", `today` → "Today's date". */
export function mergeFieldGroupLabel(t: TFunction, group: string): string {
  const tr = loose(t);
  if (group === 'today') return tr('common.mergeFields.today');
  const party = PARTY.exec(group);
  if (party) return tr(`enums.partyType.${party[1]}`);
  return tr(`common.mergeFields.groups.${group}`);
}

/**
 * The localized label of a merge-field path (D-272 catalogue): `client.fullName` → "Client — Full name",
 * `parties[PLAINTIFF].name` → "Plaintiff — Name", `today` → "Today's date". An unknown shape shows the path itself.
 */
export function mergeFieldLabel(t: TFunction, path: string): string {
  if (path === 'today') return mergeFieldGroupLabel(t, path);
  const dot = path.lastIndexOf('.');
  if (dot <= 0) return path;
  const group = path.slice(0, dot);
  const field = path.slice(dot + 1);
  const fieldKey = PARTY.test(group)
    ? `common.mergeFields.party.${field}`
    : `common.mergeFields.${group}.${field}`;
  return `${mergeFieldGroupLabel(t, group)} — ${loose(t)(fieldKey)}`;
}
