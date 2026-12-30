const MONTHS =
  "January February March April May June July August September October November December".split(" ");

/** True only for a real calendar day written as YYYY-MM-DD. */
export function isDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
}

/** "29 December 2026". Written by hand so every runtime prints the same text. */
export function longDate(date: string): string {
  const [year, month, day] = date.split("-");
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

export function daysApart(a: string, b: string): number {
  return Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
}

/** The calendar day at `seconds` in a time zone. */
export function dayIn(seconds: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(seconds * 1000));
}

/** Unix seconds when `date` has ended in a time zone. */
export function endOfDay(date: string, timeZone: string): number {
  const midnightUtc = Date.parse(`${addDays(date, 1)}T00:00:00Z`) / 1000;
  const last = midnightUtc + 12 * 3600;
  // Offsets run from -12 to +14 hours in quarter-hour steps.
  for (let t = midnightUtc - 14 * 3600; t < last; t += 900) {
    if (dayIn(t, timeZone) > date) return t;
  }
  return last;
}
