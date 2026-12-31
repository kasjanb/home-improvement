begin;

create table public.home_bills_payers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 50)
);

create unique index home_bills_payer_name on public.home_bills_payers (lower(name));
insert into public.home_bills_payers (name) values ('Joint');

create table public.home_bills_bills (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 100),
  amount_pence integer not null check (amount_pence between 1 and 99999999),
  category text not null check (category in ('Household', 'Subscriptions', 'Mobiles', 'Media')),
  payer_id uuid not null references public.home_bills_payers (id),
  payment_day smallint not null check (payment_day between 1 and 31),
  payment_month smallint check (payment_month between 1 and 12),
  reminder_kind text check (reminder_kind in ('Review', 'Renewal')),
  reminder_date date,
  check (payment_month is null or payment_day <=
    (array[31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31])[payment_month]),
  check ((reminder_kind is null) = (reminder_date is null)),
  check (reminder_date between date '0001-01-01' and date '9999-12-31')
);

alter table public.home_bills_payers enable row level security;
alter table public.home_bills_bills enable row level security;
revoke all on public.home_bills_payers, public.home_bills_bills from public, anon, authenticated;
grant select, insert on public.home_bills_payers to authenticated;
grant select, insert, update, delete on public.home_bills_bills to authenticated;

create policy home_bills_payers_members on public.home_bills_payers
  to authenticated using ((select public.household_is_member()))
  with check ((select public.household_is_member()));

create policy home_bills_members on public.home_bills_bills
  to authenticated using ((select public.household_is_member()))
  with check ((select public.household_is_member()));

commit;
