import { BadRequestException } from '@nestjs/common';

/**
 * "Período" filter of a clinical record (HU-24, criterion 4): the last 3 or
 * 12 months, or a calendar year ("2026"). No value means "Todo".
 */
export type EvolutionPeriod = 'last_3_months' | 'last_12_months' | number;

const MONTHS = { last_3_months: 3, last_12_months: 12 } as const;

/** Reads the `period` query parameter; anything unknown is a 400. */
export function parsePeriod(raw: unknown): EvolutionPeriod | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (raw === 'last_3_months' || raw === 'last_12_months') return raw;
  if (typeof raw === 'string' && /^(19|20)\d{2}$/.test(raw)) return Number(raw);
  throw new BadRequestException({ statusCode: 400, code: 'VALIDATION' });
}

/** First and last day of the period, as "YYYY-MM-DD", both included. */
export function periodRange(
  period: EvolutionPeriod,
  today: string,
): { from: string; to?: string } {
  if (typeof period === 'number') {
    return { from: `${period}-01-01`, to: `${period}-12-31` };
  }
  return { from: monthsBefore(today, MONTHS[period]) };
}

/** The same day n months before, or that month's last day (31/05 → 28/02). */
export function monthsBefore(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  // Day 0 of the following month is the last day of the month we want.
  const lastDay = new Date(Date.UTC(y, m - months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - months, Math.min(d, lastDay)))
    .toISOString()
    .slice(0, 10);
}
