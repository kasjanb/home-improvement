const gbp = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' });
const londonDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });

export function formatPence(pence: number) {
  return gbp.format(pence / 100);
}

/** Returns pence, null for a blank field, or undefined when the text isn't a valid amount. */
export function parsePence(text: string, signed = false): number | null | undefined {
  const value = text.replace(/[£,\s]/g, '');
  if (!value) return null;
  const match = /^(-)?(\d{0,6})(?:\.(\d{0,2}))?$/.exec(value);
  if (!match || (!match[2] && !match[3]) || (match[1] && !signed)) return undefined;
  const pence = Number(match[2] || 0) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
  return match[1] ? -pence : pence;
}

export function parseQuantity(text: string): number | null | undefined {
  const value = text.trim();
  if (!value) return null;
  if (!/^\d{0,4}(\.\d{0,3})?$/.test(value)) return undefined;
  const quantity = Number(value);
  return quantity > 0 ? quantity : undefined;
}

/** Shows pence as an editable amount, e.g. 1250 → "12.50". */
export function penceInput(pence: number | null | undefined) {
  if (pence === null || pence === undefined) return '';
  const sign = pence < 0 ? '-' : '';
  const abs = Math.abs(pence);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** The calendar day in Europe/London as YYYY-MM-DD. */
export function londonDate(when: Date | string = new Date()) {
  return londonDay.format(typeof when === 'string' ? new Date(when) : when);
}

/** A YYYY-MM-DD day as a local Date for display, so it never shifts across time zones. */
export function calendarDay(day: string) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date);
}
