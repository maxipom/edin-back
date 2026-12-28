import {
  matches,
  matchesText,
  type RegistryPerson,
  type RegistryRecord,
  sortClosed,
  sortTreatment,
} from './registry-list.js';
import { registrySearchSchema } from './patient-registry.schemas.js';

const record = (r: Partial<RegistryRecord> = {}): RegistryRecord => ({
  id: 'r',
  areaId: 'psi',
  area: 'Psicología',
  therapistId: 'ana',
  therapistName: 'Ana',
  therapistActive: true,
  closedOn: null,
  closedAt: null,
  closure: null,
  daysSinceLastEvolution: 2,
  daysWithoutEvolution: 2,
  overdue: false,
  ...r,
});
const person = (
  name: string,
  p: Partial<RegistryPerson> = {},
): RegistryPerson => ({
  patientId: name,
  name,
  searchKey: name.toLowerCase(),
  nationalId: null,
  modality: null,
  copyDueAt: null,
  pendingCopies: 0,
  records: [record()],
  ...p,
});
const search = (s: object = {}) =>
  registrySearchSchema.parse({ tab: 'TREATMENT', ...s });
const names = (people: RegistryPerson[]) => people.map((p) => p.name);
const late = (days: number) =>
  record({ daysWithoutEvolution: days, overdue: true });

describe('registry list (HU-21)', () => {
  it('finds by words in any order, without accents, and by DNI', () => {
    const lucia = {
      searchKey: 'lucia lu paredes',
      nationalId: '30123456',
    };
    expect(matchesText(lucia, 'Paredes Lucía')).toBe(true);
    expect(matchesText(lucia, '30.123')).toBe(true);
    expect(matchesText(lucia, 'gómez')).toBe(false);
    expect(matchesText(lucia, '')).toBe(true);
  });

  it('takes area and therapist from the same open record', () => {
    const p = person('Lu', {
      records: [
        record(),
        record({ areaId: 'fono', therapistId: 'leo' }),
        record({ areaId: 'nutri', closedAt: new Date() }),
      ],
    });
    expect(matches(p, search())).toBe(true);
    const psi = '11111111-1111-4111-8111-111111111111';
    p.records[0]!.areaId = psi;
    p.records[1]!.therapistId = psi;
    expect(matches(p, search({ areaId: psi }))).toBe(true);
    expect(matches(p, search({ areaId: psi, therapistId: psi }))).toBe(false);
    p.records[0]!.areaId = 'psi';
    p.records[2]!.areaId = psi;
    expect(matches(p, search({ areaId: psi }))).toBe(false);
  });

  it('puts copies first, then overdue, then by name', () => {
    const people = [
      person('Zoe'),
      person('Bruno'),
      person('Tarde', { records: [late(30)] }),
      person('Más tarde', { records: [record(), late(60)] }),
      person('Copia', { copyDueAt: new Date('2026-12-30') }),
      person('Copia antes', { copyDueAt: new Date('2026-12-29') }),
    ];
    expect(names(sortTreatment(people, 'PRIORITY'))).toEqual([
      'Copia antes',
      'Copia',
      'Más tarde',
      'Tarde',
      'Bruno',
      'Zoe',
    ]);
  });

  it('puts the last closed first', () => {
    const closed = (name: string, day: string) =>
      person(name, { records: [record({ closedAt: new Date(day) })] });
    const people = [closed('A', '2026-01-01'), closed('B', '2026-05-01')];
    expect(names(sortClosed(people, search()))).toEqual(['B', 'A']);
    expect(names(sortClosed(people, search({ sort: 'OLDEST' })))).toEqual([
      'A',
      'B',
    ]);
  });
});
