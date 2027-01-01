import type { SupabaseClient } from '@home-improvement/shared/auth';
import { bankHolidayRegions, isBankHolidayRegion, type BankHolidayRegion } from '../../modules/important-dates/src/regions';
import { card, esc, submit } from './household-view';

/** The household's bank holiday region: null is off, undefined means it couldn't be loaded. */
export type BankHolidaySetting = BankHolidayRegion | null | undefined;

const table = 'important_dates_settings';

export async function loadBankHolidays(db: SupabaseClient): Promise<BankHolidaySetting> {
  const { data, error } = await db.from(table).select('bank_holiday_region');
  if (error || !data?.length) {
    if (error) console.error('Loading bank holiday settings failed', error);
    return undefined;
  }
  const region: unknown = data[0].bank_holiday_region;
  return isBankHolidayRegion(region) ? region : null;
}

/** Owners only; row level security rejects anyone else. */
export async function saveBankHolidays(db: SupabaseClient, household: string, value: FormDataEntryValue | null) {
  const region = isBankHolidayRegion(value) ? value : null;
  const { data, error } = await db.from(table).update({ bank_holiday_region: region })
    .eq('household_id', household).select('bank_holiday_region');
  if (error || !data?.length) throw new Error('Couldn’t save bank holidays. Check your connection and try again.');
  return region;
}

export function bankHolidayCard(setting: BankHolidaySetting, owner: boolean) {
  const intro = '<p>Important Dates can show UK bank holidays from gov.uk automatically.</p>';
  if (setting === undefined) return card('Bank holidays', `${intro}<p>Couldn’t load this setting. Reopen Settings to try again.</p>`);
  const current = setting ? `${bankHolidayRegions[setting]} bank holidays are shown.` : 'Bank holidays are off.';
  if (!owner) return card('Bank holidays', `${intro}<p>${current} Only owners can change this.</p>`);
  const options = [['', 'Off'], ...Object.entries(bankHolidayRegions)]
    .map(([value, label]) => `<option value="${value}"${(setting ?? '') === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
  return card('Bank holidays', `${intro}
    <form id="bank-holidays" class="household-form">
      <label>Region<select name="region">${options}</select></label>
      ${submit('Save bank holidays')}
    </form>`);
}
