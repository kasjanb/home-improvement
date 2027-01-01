import data from './bank-holidays.json';
import type { BankHolidayRegion } from './regions';

export interface BankHoliday {
  title: string;
  year: number;
  month: number;
  day: number;
  /** Days from today; 0 is today. */
  days: number;
}

const dayIndex = (year: number, month: number, day: number) => Date.UTC(year, month - 1, day) / 86_400_000;

/** The region's gov.uk bank holidays from today until the same day next year. */
export function upcomingBankHolidays(region: BankHolidayRegion | null, today: Date): BankHoliday[] {
  if (!region) return [];
  const start = dayIndex(today.getFullYear(), today.getMonth() + 1, today.getDate());
  const end = dayIndex(today.getFullYear() + 1, today.getMonth() + 1, today.getDate());
  return (data[region] as [string, string][]).flatMap(([date, title]) => {
    const [year, month, day] = date.split('-').map(Number);
    const days = dayIndex(year, month, day) - start;
    return days >= 0 && days < end - start ? [{ title, year, month, day, days }] : [];
  });
}
