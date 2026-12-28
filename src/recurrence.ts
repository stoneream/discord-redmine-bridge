export const FREQUENCIES = ["DAILY", "WEEKLY", "MONTHLY"] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export type Recurrence =
  | { frequency: "DAILY"; hourOfDay: number; timeZone: string }
  | { frequency: "WEEKLY"; dayOfWeek: number; hourOfDay: number; timeZone: string }
  | { frequency: "MONTHLY"; dayOfMonth: number; hourOfDay: number; timeZone: string };

// Temporal numbers days of the week from 1 (Monday) to 7 (Sunday).
export const DAY_OF_WEEK_NAMES = ["月", "火", "水", "木", "金", "土", "日"] as const;

export function isFrequency(value: unknown): value is Frequency {
  return FREQUENCIES.includes(value as Frequency);
}

function isIntegerBetween(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function isValidTimeZone(timeZone: string) {
  try {
    Temporal.Now.zonedDateTimeISO(timeZone);
    return true;
  } catch {
    return false;
  }
}

export function isValidRecurrence(recurrence: Recurrence) {
  if (!isIntegerBetween(recurrence.hourOfDay, 0, 23) || !isValidTimeZone(recurrence.timeZone)) return false;
  if (recurrence.frequency === "WEEKLY") return isIntegerBetween(recurrence.dayOfWeek, 1, 7);
  if (recurrence.frequency === "MONTHLY") return isIntegerBetween(recurrence.dayOfMonth, 1, 31);
  return recurrence.frequency === "DAILY";
}

// The creation time in the period (day, week or month) that is `offset` periods away from the one holding `date`.
function occurrenceInPeriod(recurrence: Recurrence, date: Temporal.PlainDate, offset: number) {
  let day: Temporal.PlainDate;
  if (recurrence.frequency === "DAILY") {
    day = date.add({ days: offset });
  } else if (recurrence.frequency === "WEEKLY") {
    day = date.add({ days: recurrence.dayOfWeek - date.dayOfWeek + 7 * offset });
  } else {
    const month = date.toPlainYearMonth().add({ months: offset });
    // A day beyond the end of the month falls on its last day.
    day = month.toPlainDate({ day: Math.min(recurrence.dayOfMonth, month.daysInMonth) });
  }
  return day.toZonedDateTime({ timeZone: recurrence.timeZone, plainTime: { hour: recurrence.hourOfDay } }).toInstant();
}

/** The most recent creation time at or before `now`. */
export function latestOccurrence(recurrence: Recurrence, now: Temporal.Instant) {
  const today = now.toZonedDateTimeISO(recurrence.timeZone).toPlainDate();
  const current = occurrenceInPeriod(recurrence, today, 0);
  if (Temporal.Instant.compare(current, now) <= 0) return current;
  return occurrenceInPeriod(recurrence, today, -1);
}

/** The first creation time after `after`. */
export function nextOccurrence(recurrence: Recurrence, after: Temporal.Instant) {
  const today = after.toZonedDateTimeISO(recurrence.timeZone).toPlainDate();
  const current = occurrenceInPeriod(recurrence, today, 0);
  if (Temporal.Instant.compare(current, after) > 0) return current;
  return occurrenceInPeriod(recurrence, today, 1);
}

export function describeRecurrence(recurrence: Recurrence) {
  const time = `${recurrence.hourOfDay}:00`;
  if (recurrence.frequency === "DAILY") return `毎日 ${time}`;
  if (recurrence.frequency === "WEEKLY") return `毎週${DAY_OF_WEEK_NAMES[recurrence.dayOfWeek - 1]}曜 ${time}`;
  return `毎月${recurrence.dayOfMonth}日 ${time}`;
}

export function formatLocalDateTime(instant: Temporal.Instant, timeZone: string) {
  const local = instant.toZonedDateTimeISO(timeZone);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${local.year}-${pad(local.month)}-${pad(local.day)} ${pad(local.hour)}:${pad(local.minute)}`;
}
