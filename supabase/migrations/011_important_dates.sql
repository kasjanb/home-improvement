begin;

create table public.important_dates (
  id uuid primary key default gen_random_uuid(),
  label text not null check (label = btrim(label) and char_length(label) between 1 and 100),
  kind text not null check (kind in ('Birthday', 'Anniversary', 'Other')),
  month smallint not null check (month between 1 and 12),
  day smallint not null check (day between 1 and 31),
  original_year smallint check (original_year between 1 and 9999),
  check (day <= (array[31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31])[month]),
  check (month <> 2 or day <> 29 or original_year is null or
    (original_year % 4 = 0 and (original_year % 100 <> 0 or original_year % 400 = 0)))
);

alter table public.important_dates enable row level security;
revoke all on public.important_dates from public, anon, authenticated;
grant select, insert, update, delete on public.important_dates to authenticated;

create policy important_dates_members on public.important_dates
  to authenticated using ((select public.household_is_member()))
  with check ((select public.household_is_member()));

commit;
