/**
 * A name as compared for uniqueness (roles in HU-10, areas in HU-13):
 * without accents, lowercase and trimmed, so "Admision" and "admisión" are
 * the same. The migrations fill existing rows with the same rule (for the
 * Spanish letters only); new keys are always computed here, never in SQL.
 */
export function nameKey(name: string): string {
  return name
    .trim()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}
