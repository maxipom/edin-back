import { describe, expect, it } from 'vitest';
import {
  addMonth,
  ageOn,
  centerDay,
  daysBetween,
  latenessOf,
} from './clinical-dates.js';

describe('centerDay', () => {
  it('uses the day in Buenos Aires, not in UTC', () => {
    // 01:30 UTC on the 17th is still 22:30 on the 16th in Argentina.
    expect(centerDay(new Date('2026-12-17T01:30:00Z'))).toBe('2026-12-16');
    expect(centerDay(new Date('2026-12-17T03:30:00Z'))).toBe('2026-12-17');
  });
});

describe('daysBetween', () => {
  it('counts calendar days', () => {
    expect(daysBetween('2026-12-16', '2026-12-16')).toBe(0);
    expect(daysBetween('2026-11-24', '2026-12-17')).toBe(23);
    expect(daysBetween('2026-02-28', '2026-03-01')).toBe(1);
  });
});

describe('ageOn', () => {
  it('adds a year only from the birthday on', () => {
    expect(ageOn('1992-12-17', '2026-12-16')).toBe(33);
    expect(ageOn('1992-12-16', '2026-12-16')).toBe(34);
    expect(ageOn('1992-03-01', '2026-12-16')).toBe(34);
  });
});

describe('latenessOf (HU-20, criterion 7)', () => {
  it('is late after more than 21 days since the last signed evolution', () => {
    expect(latenessOf('2026-01-01', '2026-11-25', '2026-12-16').overdue).toBe(
      false,
    ); // 21 days: not yet
    expect(latenessOf('2026-01-01', '2026-11-24', '2026-12-16')).toEqual({
      lastEvolutionDate: '2026-11-24',
      daysSinceLastEvolution: 22,
      daysWithoutEvolution: 22,
      overdue: true,
    });
  });

  it('without evolutions, counts from the day the record was opened', () => {
    expect(latenessOf('2026-12-01', null, '2026-12-16')).toEqual({
      lastEvolutionDate: null,
      daysSinceLastEvolution: null,
      daysWithoutEvolution: 15,
      overdue: false,
    });
    expect(latenessOf('2026-11-01', null, '2026-12-16').overdue).toBe(true);
  });

  it('reopened, counts from that day until there is a newer evolution (HU-59)', () => {
    const today = '2026-12-16';
    expect(
      latenessOf('2026-01-01', '2026-06-01', today, '2026-12-10'),
    ).toMatchObject({
      daysSinceLastEvolution: 198,
      daysWithoutEvolution: 6,
      overdue: false,
    });
    expect(
      latenessOf('2026-01-01', '2026-06-01', today, '2026-11-01').overdue,
    ).toBe(true);
    expect(
      latenessOf('2026-01-01', '2026-12-15', today, '2026-11-01'),
    ).toMatchObject({ daysWithoutEvolution: 1 });
  });
});

describe('addMonth', () => {
  it.each([
    ['2026-12-27', '2027-01-27'],
    ['2027-01-31', '2027-02-28'],
    ['2028-01-31', '2028-02-29'],
    ['2027-03-31', '2027-04-30'],
    ['2026-02-28', '2026-03-28'],
  ])('%s', (day, next) => {
    expect(addMonth(day)).toBe(next);
  });
});
