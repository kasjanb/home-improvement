export const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLengths = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export interface Payer {
  id: string;
  name: string;
}
export type Category = { id: string; name: string };

export interface BillDetails {
  name: string;
  amount_pence: number;
  category_id: string | null;
  payer_id: string;
  payment_day: number;
  payment_month: number | null;
  reminder_kind: 'Review' | 'Renewal' | null;
  reminder_date: string | null;
  renewal_month: number | null;
  skipped_months: number[];
  plan_start: string | null;
  plan_end: string | null;
}

export type Bill = BillDetails & { id: string; archived_at: string | null };
export type Snapshot = { bills: Bill[]; payers: Payer[]; categories: Category[] };

const pounds = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
export const money = (pence: number) => pounds.format(pence / 100);
export const daysInMonth = (month: number | null) => month === null ? 31 : monthLengths[month - 1] ?? 0;

const dayMs = 86_400_000;
const utc = (year: number, month: number, day: number) => {
  const value = new Date(0);
  value.setUTCFullYear(year, month - 1, day);
  return value;
};
const iso = (value: Date) => value.toISOString().slice(0, 10);
export const localDate = (now: Date) => iso(utc(now.getFullYear(), now.getMonth() + 1, now.getDate()));

export function planEnd(start: string, count: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !Number.isInteger(count) || count < 1 || count > 1200) return null;
  const [year, month] = start.split('-').map(Number);
  const end = utc(year, month + count, 0);
  return end.getUTCFullYear() <= 9999 ? iso(end) : null;
}

export function parsePence(input: string) {
  const match = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  const pence = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return pence || null;
}

export function reminder(dateValue: string, now: Date) {
  const time = Date.parse(`${dateValue}T00:00:00Z`);
  const today = utc(now.getFullYear(), now.getMonth() + 1, now.getDate());
  const days = (time - today.getTime()) / dayMs;
  return {
    date: date.format(time),
    status: days < 0 ? 'Overdue' : days === 0 ? 'Due today' : days <= 30 ? 'Due soon' : '',
  };
}

export function renewalReminder(month: number, now: Date) {
  const year = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const today = utc(year, currentMonth, now.getDate()).getTime();
  const nextStart = utc(year + Number(month < currentMonth), month, 1).getTime();
  const lastEnd = utc(year - Number(month > currentMonth), month + 1, 0).getTime();
  return {
    date: `${months[month - 1]} each year`,
    status: month === currentMonth ? 'Due this month' :
      nextStart - today <= 30 * dayMs ? 'Due soon' : today - lastEnd <= 30 * dayMs ? 'Overdue' : '',
  };
}

function paysIn(bill: Bill, year: number, month: number) {
  if (bill.payment_month !== null && bill.payment_month !== month) return false;
  if (bill.skipped_months.includes(month)) return false;
  const lastDay = utc(year, month + 1, 0).getUTCDate();
  const due = iso(utc(year, month, Math.min(bill.payment_day, lastDay)));
  return (!bill.plan_start || due >= bill.plan_start) && (!bill.plan_end || due <= bill.plan_end);
}

export function summarize(bills: Bill[], categories: Category[], now: Date) {
  const monthly: Bill[] = [];
  const annual: Bill[] = [];
  const archived: Bill[] = [];
  const empty = () => ({ monthly: 0, annual: 0, year: 0 });
  const byCategory = new Map(categories.map(category => [category.id, { name: category.name, ...empty() }]));
  const uncategorized = { name: 'Uncategorized', ...empty() };
  let hasUncategorized = false;
  const totals = empty();
  const year = now.getFullYear();
  for (const bill of bills) {
    if (bill.archived_at) {
      archived.push(bill);
      continue;
    }
    const frequency = bill.payment_month === null ? 'monthly' : 'annual';
    (frequency === 'monthly' ? monthly : annual).push(bill);
    const category = (bill.category_id && byCategory.get(bill.category_id)) || uncategorized;
    if (category === uncategorized) hasUncategorized = true;
    const yearlyCost = months.reduce((cost, _, i) => cost + (paysIn(bill, year, i + 1) ? bill.amount_pence : 0), 0);
    const monthlyCost = bill.payment_month === null && paysIn(bill, year, now.getMonth() + 1) ? bill.amount_pence : 0;
    for (const target of [totals, category]) {
      target.monthly += monthlyCost;
      if (frequency === 'annual') target.annual += yearlyCost;
      target.year += yearlyCost;
    }
  }
  const byDay = (a: Bill, b: Bill) => a.payment_day - b.payment_day || a.name.localeCompare(b.name, 'en-GB');
  monthly.sort(byDay);
  annual.sort((a, b) => (a.payment_month ?? 0) - (b.payment_month ?? 0) || byDay(a, b));
  archived.sort((a, b) => a.name.localeCompare(b.name, 'en-GB'));
  return { monthly, annual, archived, totals, byCategory: [...byCategory.values(), ...(hasUncategorized ? [uncategorized] : [])] };
}
