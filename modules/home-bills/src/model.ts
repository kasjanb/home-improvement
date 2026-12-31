export const categories = ['Household', 'Subscriptions', 'Mobiles', 'Media'] as const;
export const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthLengths = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export interface Payer {
  id: string;
  name: string;
}

export interface BillDetails {
  name: string;
  amount_pence: number;
  category: typeof categories[number];
  payer_id: string;
  payment_day: number;
  payment_month: number | null;
  reminder_kind: 'Review' | 'Renewal' | null;
  reminder_date: string | null;
}

export type Bill = BillDetails & { id: string };
export type Snapshot = { bills: Bill[]; payers: Payer[] };

const pounds = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
export const money = (pence: number) => pounds.format(pence / 100);
export const daysInMonth = (month: number | null) => month === null ? 31 : monthLengths[month - 1] ?? 0;

export function parsePence(input: string) {
  const match = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  const pence = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return pence || null;
}

export function reminder(dateValue: string, now: Date) {
  const time = Date.parse(`${dateValue}T00:00:00Z`);
  const today = new Date(0);
  today.setUTCFullYear(now.getFullYear(), now.getMonth(), now.getDate());
  const days = (time - today.getTime()) / 86_400_000;
  return {
    date: date.format(time),
    status: days < 0 ? 'Overdue' : days === 0 ? 'Due today' : days <= 30 ? 'Due soon' : '',
  };
}

export function summarize(bills: Bill[]) {
  const monthly: Bill[] = [];
  const annual: Bill[] = [];
  const byCategory = categories.map(name => ({ name, monthly: 0, annual: 0 }));
  const totals = { monthly: 0, annual: 0 };
  for (const bill of bills) {
    const frequency = bill.payment_month === null ? 'monthly' : 'annual';
    (frequency === 'monthly' ? monthly : annual).push(bill);
    totals[frequency] += bill.amount_pence;
    byCategory[categories.indexOf(bill.category)][frequency] += bill.amount_pence;
  }
  const byDay = (a: Bill, b: Bill) => a.payment_day - b.payment_day || a.name.localeCompare(b.name, 'en-GB');
  monthly.sort(byDay);
  annual.sort((a, b) => (a.payment_month ?? 0) - (b.payment_month ?? 0) || byDay(a, b));
  return { monthly, annual, totals, byCategory };
}
