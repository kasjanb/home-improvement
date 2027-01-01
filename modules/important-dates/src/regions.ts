// Bank holiday regions, keyed as in the gov.uk feed. Kept apart from the data so Settings can import it cheaply.
export const bankHolidayRegions = {
  'england-and-wales': 'England and Wales',
  scotland: 'Scotland',
  'northern-ireland': 'Northern Ireland',
} as const;

export type BankHolidayRegion = keyof typeof bankHolidayRegions;

export const isBankHolidayRegion = (value: unknown): value is BankHolidayRegion =>
  typeof value === 'string' && Object.hasOwn(bankHolidayRegions, value);
