/**
 * The role name as compared for uniqueness (HU-10, criterion 4): without
 * accents, lowercase and trimmed, so "Admision" and "admisión" are the same
 * role. The HU-10 migration fills existing rows with the same rule.
 */
export function roleNameKey(name: string): string {
  return name
    .trim()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}
