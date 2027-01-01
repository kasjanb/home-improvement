-- Multiple households, Home Bills (plan 2.3.3). Bills, payers and categories belong to a household. Existing
-- rows all move to "Our home". Each household gets "Joint" and the four default categories, and each member
-- gets a payer linked to them, whose label follows their preferred name while they stay in the household.
begin;

lock table public.home_bills_payers, public.home_bills_categories, public.home_bills_bills
  in share row exclusive mode;

create temporary table home_bills_counts on commit drop as
  select (select count(*) from public.home_bills_payers) as payers,
    (select count(*) from public.home_bills_categories) as categories,
    (select count(*) from public.home_bills_bills) as bills;

alter table public.home_bills_payers
  add column household_id uuid references public.households(id),
  add column user_id uuid references auth.users(id) on delete set null;
alter table public.home_bills_categories add column household_id uuid references public.households(id);
alter table public.home_bills_bills add column household_id uuid references public.households(id);

update public.home_bills_payers set household_id = '00000000-0000-4000-8000-000000000001' where household_id is null;
update public.home_bills_categories set household_id = '00000000-0000-4000-8000-000000000001' where household_id is null;
update public.home_bills_bills set household_id = '00000000-0000-4000-8000-000000000001' where household_id is null;

alter table public.home_bills_payers
  alter column household_id set not null,
  alter column household_id set default public.current_household_id(),
  add constraint home_bills_payers_household_id unique (household_id, id);
alter table public.home_bills_categories
  alter column household_id set not null,
  alter column household_id set default public.current_household_id(),
  add constraint home_bills_categories_household_id unique (household_id, id);
alter table public.home_bills_bills
  alter column household_id set not null,
  alter column household_id set default public.current_household_id();

-- Names are unique within a household, and each member has at most one payer there.
drop index public.home_bills_payer_name;
drop index public.home_bills_category_name;
create unique index home_bills_payer_name on public.home_bills_payers (household_id, lower(name));
create unique index home_bills_payer_user on public.home_bills_payers (household_id, user_id) where user_id is not null;
create unique index home_bills_category_name on public.home_bills_categories (household_id, lower(name));

-- A bill can only point at its own household's payer and category.
alter table public.home_bills_bills
  drop constraint home_bills_bills_payer_id_fkey,
  drop constraint home_bills_bills_category_id_fkey,
  add constraint home_bills_bills_payer foreign key (household_id, payer_id)
    references public.home_bills_payers (household_id, id),
  add constraint home_bills_bills_category foreign key (household_id, category_id)
    references public.home_bills_categories (household_id, id);
drop index public.home_bills_bill_category;
create index home_bills_bill_category on public.home_bills_bills (household_id, category_id);

-- Deleting a category keeps its bills as Uncategorized. The composite key can't "set null" only category_id
-- before Postgres 15, so this clears it first, within the category's own household.
create function public.home_bills_uncategorize() returns trigger
language plpgsql set search_path = ''
as $$
begin
  update public.home_bills_bills set category_id = null
  where household_id = old.household_id and category_id = old.id;
  return old;
end
$$;
revoke execute on function public.home_bills_uncategorize() from public, anon, authenticated;
create trigger home_bills_uncategorize before delete on public.home_bills_categories
  for each row execute function public.home_bills_uncategorize();

alter policy home_bills_payers_members on public.home_bills_payers
  using (household_id = (select public.current_household_id()))
  -- Only the database links a payer to a person, so a client can't label a payer with someone's name.
  with check (household_id = (select public.current_household_id()) and user_id is null);
alter policy home_bills_categories_members on public.home_bills_categories
  using (household_id = (select public.current_household_id()))
  with check (household_id = (select public.current_household_id()));
alter policy home_bills_members on public.home_bills_bills
  using (household_id = (select public.current_household_id()))
  with check (household_id = (select public.current_household_id()));

-- Gives a member a payer in their household: an unlinked payer with their name, or a new one. Not granted.
create function public.home_bills_add_member_payer(p_household uuid, p_user uuid) returns void
language plpgsql volatile set search_path = ''
as $$
declare
  label text := left(btrim(public.display_name(p_user)), 50);
  candidate text;
  attempt integer := 1;
begin
  if exists (select 1 from public.home_bills_payers where household_id = p_household and user_id = p_user) then
    return;
  end if;
  update public.home_bills_payers set user_id = p_user
  where household_id = p_household and user_id is null and lower(name) = lower(label) and lower(name) <> 'joint';
  if found then
    return;
  end if;
  loop
    candidate := case when attempt = 1 then label
      else btrim(left(label, 50 - char_length(' ' || attempt))) || ' ' || attempt end;
    insert into public.home_bills_payers (household_id, name, user_id) values (p_household, candidate, p_user)
    on conflict (household_id, lower(name)) do nothing;
    exit when found;
    attempt := attempt + 1;
  end loop;
end
$$;
revoke execute on function public.home_bills_add_member_payer(uuid, uuid) from public, anon, authenticated;

-- Called by household_seed() for a new household. Safe to run more than once. Not granted.
create function public.household_seed_home_bills(p_household uuid) returns void
language plpgsql volatile set search_path = ''
as $$
declare
  member uuid;
begin
  insert into public.home_bills_payers (household_id, name) values (p_household, 'Joint')
  on conflict (household_id, lower(name)) do nothing;
  insert into public.home_bills_categories (household_id, name)
  select p_household, c.name from unnest(array['Household', 'Subscriptions', 'Mobiles', 'Media']) as c(name)
  on conflict (household_id, lower(name)) do nothing;
  for member in select m.user_id from public.household_members m where m.household_id = p_household order by m.joined_at
  loop
    perform public.home_bills_add_member_payer(p_household, member);
  end loop;
end
$$;
revoke execute on function public.household_seed_home_bills(uuid) from public, anon, authenticated;

-- Everyone who joins a household gets a payer there. Existing members of "Our home" keep their payers as they are.
create function public.home_bills_member_joined() returns trigger
language plpgsql set search_path = ''
as $$
begin
  perform public.home_bills_add_member_payer(new.household_id, new.user_id);
  return null;
end
$$;
revoke execute on function public.home_bills_member_joined() from public, anon, authenticated;
create trigger home_bills_member_joined after insert or update of household_id on public.household_members
  for each row execute function public.home_bills_member_joined();

-- Payer labels. A linked payer shows the member's preferred name while they belong to the household, and the
-- name saved when they joined once they've left, so a former member's later names never show.
create function public.home_bills_payers_view() returns table (id uuid, name text)
language sql stable security definer set search_path = ''
as $$
  select p.id,
    case when p.user_id is not null and exists (
      select 1 from public.household_members m where m.user_id = p.user_id and m.household_id = p.household_id
    ) then public.display_name(p.user_id) else p.name end
  from public.home_bills_payers p
  where p.household_id = public.current_household_id()
$$;
revoke execute on function public.home_bills_payers_view() from public, anon, authenticated;
grant execute on function public.home_bills_payers_view() to authenticated;

do $$
declare
  before record;
begin
  select * into strict before from home_bills_counts;
  if exists (select 1 from public.home_bills_payers where household_id is null)
     or exists (select 1 from public.home_bills_categories where household_id is null)
     or exists (select 1 from public.home_bills_bills where household_id is null)
     or before.payers <> (select count(*) from public.home_bills_payers)
     or before.categories <> (select count(*) from public.home_bills_categories)
     or before.bills <> (select count(*) from public.home_bills_bills) then
    raise exception 'Moving Home Bills into "Our home" failed';
  end if;
end
$$;

commit;
