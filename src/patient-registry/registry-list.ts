import { nameKey } from '../common/name-key.js';
import type { SessionModality } from '../generated/prisma/client.js';
import type {
  RegistrySearch,
  RegistrySort,
} from './patient-registry.schemas.js';

/**
 * The rules of "Registro general de pacientes" (HU-21) over data already
 * read: which tab each person is in, what the filters leave and the order.
 * No database here, so they are tested alone.
 */

export interface RegistryRecord {
  id: string;
  areaId: string;
  area: string;
  therapistId: string;
  therapistName: string;
  /** Their access was disabled, or they no longer treat patients. */
  therapistActive: boolean;
  /** "YYYY-MM-DD"; null if it's open. */
  closedOn: string | null;
  /** The exact moment, to order. */
  closedAt: Date | null;
  closure: { reason: string; byName: string } | null;
  daysSinceLastEvolution: number | null;
  daysWithoutEvolution: number;
  overdue: boolean;
}

export interface RegistryPerson {
  patientId: string;
  /** The shown name. */
  name: string;
  /** Legal and chosen names, as nameKey() leaves them. */
  searchKey: string;
  nationalId: string | null;
  modality: SessionModality | null;
  /** When the first pending copy is due; null without one. */
  copyDueAt: Date | null;
  /** One for each record that has one. */
  pendingCopies: number;
  records: RegistryRecord[];
}

export const openRecords = (p: RegistryPerson) =>
  p.records.filter((r) => r.closedAt === null);

/** "paredes lu" finds Lucía Paredes; "30.123" finds the DNI 30123456. */
export function matchesText(
  p: { searchKey: string; nationalId: string | null },
  q: string,
): boolean {
  const words = nameKey(q).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const number = q.replace(/[.\s]/g, '');
  return (
    words.every((word) => p.searchKey.includes(word)) ||
    (/^\d+$/.test(number) && (p.nationalId ?? '').includes(number))
  );
}

/** Area and therapist have to match in the same record. */
export const matchesRecord = (
  r: RegistryRecord,
  f: Pick<RegistrySearch, 'therapistId' | 'areaId'>,
) =>
  (!f.therapistId || r.therapistId === f.therapistId) &&
  (!f.areaId || r.areaId === f.areaId);

/** The last closed record, of the ones the filters look for. */
export const lastClosed = (
  p: RegistryPerson,
  filters: Pick<RegistrySearch, 'therapistId' | 'areaId'>,
): RegistryRecord | undefined =>
  p.records
    .filter((r) => matchesRecord(r, filters))
    .sort((a, b) => time(b.closedAt) - time(a.closedAt))[0];

export const matches = (p: RegistryPerson, f: RegistrySearch) =>
  matchesText(p, f.q) &&
  // In treatment, the closed ones don't count: they aren't on the row.
  (openRecords(p).length > 0 ? openRecords(p) : p.records).some((r) =>
    matchesRecord(r, f),
  );

export const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, 'es');

/** The most days without an evolution in an open record. */
const waiting = (p: RegistryPerson) =>
  Math.max(...openRecords(p).map((r) => r.daysWithoutEvolution));

/** Tab "En tratamiento" (criterion 4). */
export function sortTreatment(
  people: RegistryPerson[],
  sort: RegistrySort,
): RegistryPerson[] {
  if (sort === 'NAME') return people.sort(byName);
  if (sort === 'OLDEST') {
    return people.sort((a, b) => waiting(b) - waiting(a) || byName(a, b));
  }
  // Copies first, the one due soonest on top; then the overdue ones, the
  // latest on top; then the rest by name.
  const late = (p: RegistryPerson) =>
    openRecords(p).some((r) => r.overdue) ? waiting(p) : 0;
  return people.sort(
    (a, b) =>
      (a.copyDueAt?.getTime() ?? Infinity) -
        (b.copyDueAt?.getTime() ?? Infinity) ||
      late(b) - late(a) ||
      byName(a, b),
  );
}

/** Tab "Tratamiento cerrado" (criterion 6): the last closed on top. */
export function sortClosed(
  people: RegistryPerson[],
  search: RegistrySearch,
): RegistryPerson[] {
  if (search.sort === 'NAME') return people.sort(byName);
  const at = (p: RegistryPerson) => time(lastClosed(p, search)?.closedAt);
  const direction = search.sort === 'OLDEST' ? 1 : -1;
  return people.sort((a, b) => direction * (at(a) - at(b)) || byName(a, b));
}

const time = (date: Date | null | undefined) => date?.getTime() ?? 0;
