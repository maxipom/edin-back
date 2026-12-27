import { describe, expect, it } from 'vitest';
import { monthsBefore, parsePeriod, periodRange } from './evolution-period.js';

describe('parsePeriod', () => {
  it('accepts nothing, the two ranges and a year', () => {
    expect(parsePeriod(undefined)).toBeUndefined();
    expect(parsePeriod('')).toBeUndefined();
    expect(parsePeriod('last_3_months')).toBe('last_3_months');
    expect(parsePeriod('last_12_months')).toBe('last_12_months');
    expect(parsePeriod('2026')).toBe(2026);
  });

  it('rejects anything else, also a repeated parameter', () => {
    for (const raw of ['all', '26', '3026', '2026-01', ['2026', '2025']]) {
      expect(() => parsePeriod(raw)).toThrow();
    }
  });
});

describe('monthsBefore', () => {
  it('keeps the day, across years', () => {
    expect(monthsBefore('2026-12-27', 3)).toBe('2026-09-27');
    expect(monthsBefore('2026-02-10', 3)).toBe('2025-11-10');
    expect(monthsBefore('2026-12-27', 12)).toBe('2025-12-27');
  });

  it('uses the last day when that month is shorter', () => {
    expect(monthsBefore('2026-05-31', 3)).toBe('2026-02-28');
    expect(monthsBefore('2028-02-29', 12)).toBe('2027-02-28');
  });
});

describe('periodRange', () => {
  it('a year is closed; the last months run until today', () => {
    expect(periodRange(2025, '2026-12-27')).toEqual({
      from: '2025-01-01',
      to: '2025-12-31',
    });
    expect(periodRange('last_3_months', '2026-12-27')).toEqual({
      from: '2026-09-27',
    });
  });
});
