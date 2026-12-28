/**
 * Dates of the clinical module. Session dates are calendar days (no time),
 * and "today" is the center's day in Argentina, not the server's UTC day:
 * at 22:00 in Buenos Aires it's already tomorrow in UTC.
 */
export const CENTER_TIME_ZONE = 'America/Argentina/Buenos_Aires';

/** An evolution is late after more than 21 days (HU-20, criterion 7). */
export const OVERDUE_AFTER_DAYS = 21;

const DAY_MS = 24 * 60 * 60_000;

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: CENTER_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The center's calendar day of an instant, as "YYYY-MM-DD". */
export function centerDay(instant: Date): string {
  // en-CA formats as YYYY-MM-DD.
  return dayFormat.format(instant);
}

/**
 * A @db.Date column as "YYYY-MM-DD". Prisma returns those as UTC midnight,
 * so the UTC day is the stored day.
 */
export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Whole days from `day` ("YYYY-MM-DD") to `today` ("YYYY-MM-DD"). */
export function daysBetween(day: string, today: string): number {
  return Math.round((Date.parse(today) - Date.parse(day)) / DAY_MS);
}

/**
 * The same day of the next month, or its last one if it doesn't have it:
 * from 31/01, 28/02 (HU-30, criterion 4). Both "YYYY-MM-DD".
 */
export function addMonth(day: string): string {
  const [year, month, date] = day.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  // Months count from 0: `month` is the next one, and day 0 of the one
  // after it is its last.
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return isoDay(new Date(Date.UTC(year, month, Math.min(date, last))));
}

/** Full years between a birth date and today, both "YYYY-MM-DD". */
export function ageOn(birthDate: string, today: string): number {
  const [by, bm, bd] = birthDate.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  const hadBirthday = tm > bm || (tm === bm && td >= bd);
  return ty - by - (hadBirthday ? 0 : 1);
}

/** How late an open clinical record is. */
export interface Lateness {
  /** Session date of the last signed evolution, or null if there is none. */
  lastEvolutionDate: string | null;
  /** Days since that evolution; null without evolutions. */
  daysSinceLastEvolution: number | null;
  /**
   * Days counted for the late rule: since the last signed evolution, or
   * since the record was opened if it has none yet (HU-20, criterion 7);
   * at most, since it was last reopened (HU-59, criterion 6).
   */
  daysWithoutEvolution: number;
  overdue: boolean;
}

export function latenessOf(
  openedAt: string,
  lastEvolutionDate: string | null,
  today: string,
  reopenedAt: string | null = null,
): Lateness {
  const daysSinceLastEvolution =
    lastEvolutionDate === null ? null : daysBetween(lastEvolutionDate, today);
  const from = lastEvolutionDate ?? openedAt;
  const daysWithoutEvolution = daysBetween(
    // "YYYY-MM-DD" days sort as text.
    reopenedAt !== null && reopenedAt > from ? reopenedAt : from,
    today,
  );
  return {
    lastEvolutionDate,
    daysSinceLastEvolution,
    daysWithoutEvolution,
    overdue: daysWithoutEvolution > OVERDUE_AFTER_DAYS,
  };
}
