// Categories are stored by key; labels are English for now and kept here so they can be translated later.
export const kinds = ['birthday', 'anniversary', 'holiday', 'bank_holiday', 'other'] as const;
export type Kind = typeof kinds[number];
export const kindLabels: Record<Kind, string> = {
  birthday: 'Birthday', anniversary: 'Anniversary', holiday: 'Holidays', bank_holiday: 'Bank holiday', other: 'Other',
};
export const months = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export interface DateDetails {
  label: string;
  kind: Kind;
  month: number;
  day: number;
  original_year: number | null;
}

export interface ImportantDate extends DateDetails {
  id: string;
}

export interface NoteDetails {
  notes: string;
  gift_ideas: string;
  shared: boolean;
}

/** A person's note on a date. Only the author sees it unless it's shared with the household. */
export interface DateNote extends NoteDetails {
  id: string;
  date_id: string;
  author_id: string;
}

const monthLengths = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function daysInMonth(month: number, year: number | null): number {
  if (month === 2 && (year === null || (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)))) return 29;
  return monthLengths[month - 1] ?? 0;
}

export function validDate(month: number, day: number, year: number | null): boolean {
  return (year === null || (Number.isInteger(year) && year >= 1 && year <= 9999)) &&
    Number.isInteger(day) && day >= 1 && day <= daysInMonth(month, year);
}

function dayIndex(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getTime() / 86_400_000;
}

export function nextOccurrence(entry: DateDetails, today: Date) {
  const year = today.getFullYear();
  const start = dayIndex(year, today.getMonth() + 1, today.getDate());
  const inYear = (value: number) => dayIndex(value, entry.month, Math.min(entry.day, daysInMonth(entry.month, value)));
  const firstPossibleYear = Math.max(year, entry.original_year ?? year);
  const occurrenceYear = inYear(firstPossibleYear) < start ? firstPossibleYear + 1 : firstPossibleYear;
  return { days: inYear(occurrenceYear) - start, observedDay: Math.min(entry.day, daysInMonth(entry.month, occurrenceYear)),
    year: occurrenceYear };
}

export function milestone(entry: DateDetails, occurrenceYear: number): string {
  if (entry.original_year === null) return '';
  const years = occurrenceYear - entry.original_year;
  if (years < 1) return '';
  if (entry.kind === 'birthday') return `Turns ${years}`;
  if (entry.kind !== 'anniversary') return '';
  const last = years % 10;
  const suffix = [11, 12, 13].includes(years % 100) ? 'th' : last === 1 ? 'st' : last === 2 ? 'nd' : last === 3 ? 'rd' : 'th';
  return `${years}${suffix} anniversary`;
}
