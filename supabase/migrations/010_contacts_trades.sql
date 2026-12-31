begin;

create table public.contacts_trades_contacts (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = btrim(name) and name ~ '[^[:space:]]' and char_length(name) <= 120),
  category text not null check (category in ('Trades', 'Health', 'Work', 'Services', 'Other')),
  role text not null default '' check (char_length(role) <= 120),
  phone text not null default '' check (char_length(phone) <= 60),
  email text not null default '' check (char_length(email) <= 254),
  address text not null default '' check (char_length(address) <= 500),
  website text not null default '' check (char_length(website) <= 2048),
  notes text not null default '' check (char_length(notes) <= 4000)
);

alter table public.contacts_trades_contacts enable row level security;
revoke all on public.contacts_trades_contacts from public, anon, authenticated;
grant select, insert, update, delete on public.contacts_trades_contacts to authenticated;

create policy contacts_trades_household on public.contacts_trades_contacts
  to authenticated using ((select public.household_is_member()))
  with check ((select public.household_is_member()));

commit;
