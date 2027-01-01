-- Contacts & Trades and Important Dates belong to a household (plan 2.3.4, 2.3.5).
-- Existing rows move to "Our home". New rows default to the caller's household, so clients need no change,
-- and the policies only show, change or accept rows in the caller's own household.
begin;

select set_config('households_023.contacts', (select count(*) from public.contacts_trades_contacts)::text, true),
  set_config('households_023.dates', (select count(*) from public.important_dates)::text, true);

alter table public.contacts_trades_contacts add column household_id uuid references public.households(id);
update public.contacts_trades_contacts set household_id = '00000000-0000-4000-8000-000000000001'
  where household_id is null;
alter table public.contacts_trades_contacts
  alter column household_id set not null,
  alter column household_id set default public.current_household_id();
create index contacts_trades_contacts_household on public.contacts_trades_contacts (household_id);
alter policy contacts_trades_household on public.contacts_trades_contacts
  using (household_id = (select public.current_household_id()))
  with check (household_id = (select public.current_household_id()));

alter table public.important_dates add column household_id uuid references public.households(id);
update public.important_dates set household_id = '00000000-0000-4000-8000-000000000001'
  where household_id is null;
alter table public.important_dates
  alter column household_id set not null,
  alter column household_id set default public.current_household_id();
create index important_dates_household on public.important_dates (household_id);
alter policy important_dates_members on public.important_dates
  using (household_id = (select public.current_household_id()))
  with check (household_id = (select public.current_household_id()));

do $$
begin
  if current_setting('households_023.contacts')::bigint <> (select count(*) from public.contacts_trades_contacts)
    or current_setting('households_023.dates')::bigint <> (select count(*) from public.important_dates)
    or exists (select 1 from public.contacts_trades_contacts where household_id is distinct from '00000000-0000-4000-8000-000000000001')
    or exists (select 1 from public.important_dates where household_id is distinct from '00000000-0000-4000-8000-000000000001') then
    raise exception 'Moving contacts and dates to households changed row counts or missed rows';
  end if;
end
$$;

commit;
