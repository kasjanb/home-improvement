-- Important Dates: stable category keys (labels live in the app so they can be translated), private-by-default
-- notes and gift ideas, and each household's UK bank holiday region. Bank holiday dates themselves are public gov.uk
-- data bundled into the app, so nothing here stores them.
begin;

-- Categories are stored by key; the app maps each key to its label.
alter table public.important_dates drop constraint important_dates_kind_check;
update public.important_dates
  set kind = case kind when 'Birthday' then 'birthday' when 'Anniversary' then 'anniversary' else 'other' end
  where kind in ('Birthday', 'Anniversary', 'Other');
alter table public.important_dates add constraint important_dates_kind_check
  check (kind in ('birthday', 'anniversary', 'holiday', 'bank_holiday', 'other'));
alter table public.important_dates add constraint important_dates_id_household unique (id, household_id);

-- One note per person per date. Private to its author unless they share it with their household; never visible to
-- another household. The composite key keeps a note in the same household as its date.
create table public.important_date_notes (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null default public.current_household_id() references public.households(id),
  date_id uuid not null,
  author_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  notes text not null default '' check (char_length(notes) <= 1000),
  gift_ideas text not null default '' check (char_length(gift_ideas) <= 1000),
  shared boolean not null default false,
  check (btrim(notes) <> '' or btrim(gift_ideas) <> ''),
  unique (date_id, author_id),
  foreign key (date_id, household_id) references public.important_dates(id, household_id) on delete cascade
);
create index important_date_notes_household on public.important_date_notes (household_id);

alter table public.important_date_notes enable row level security;
revoke all on public.important_date_notes from public, anon, authenticated;
grant select, insert, update, delete on public.important_date_notes to authenticated;

create policy important_date_notes_read on public.important_date_notes for select to authenticated
  using (household_id = (select public.current_household_id()) and (shared or author_id = (select auth.uid())));
create policy important_date_notes_add on public.important_date_notes for insert to authenticated
  with check (household_id = (select public.current_household_id()) and author_id = (select auth.uid()));
create policy important_date_notes_change on public.important_date_notes for update to authenticated
  using (household_id = (select public.current_household_id()) and author_id = (select auth.uid()))
  with check (household_id = (select public.current_household_id()) and author_id = (select auth.uid()));
create policy important_date_notes_remove on public.important_date_notes for delete to authenticated
  using (household_id = (select public.current_household_id()) and author_id = (select auth.uid()));

-- Bank holiday region per household; null turns automatic bank holidays off. Members read it, owners change it.
create table public.important_dates_settings (
  household_id uuid primary key default public.current_household_id() references public.households(id),
  bank_holiday_region text default 'england-and-wales'
    check (bank_holiday_region in ('england-and-wales', 'scotland', 'northern-ireland'))
);

alter table public.important_dates_settings enable row level security;
revoke all on public.important_dates_settings from public, anon, authenticated;
grant select, update on public.important_dates_settings to authenticated;

create policy important_dates_settings_read on public.important_dates_settings for select to authenticated
  using (household_id = (select public.current_household_id()));
create policy important_dates_settings_owner on public.important_dates_settings for update to authenticated
  using (household_id = (select public.current_household_id()) and (select public.household_is_owner()))
  with check (household_id = (select public.current_household_id()) and (select public.household_is_owner()));

-- New and existing households start with England and Wales; owners can pick another region or turn it off.
create function public.household_seed_important_dates(p_household uuid) returns void
language sql set search_path = ''
as $$
  insert into public.important_dates_settings (household_id) values (p_household)
  on conflict (household_id) do nothing
$$;

revoke execute on function public.household_seed_important_dates(uuid) from public, anon, authenticated;
select public.household_seed_important_dates(id) from public.households;

commit;
