-- Multiple households, Home Bills: every member already in a household gets their own payer, as members who
-- join later do. Existing payers keep their names, IDs and bills. An unlinked payer is linked to a member only
-- when its name is exactly that member's current display name, so no label changes. Otherwise the member gets
-- a new payer, numbered if their name is taken. Joint and the categories are left as they are.
begin;

lock table public.home_bills_payers, public.household_members in share row exclusive mode;

create temporary table home_bills_payers_before on commit drop as
  select id, household_id, name from public.home_bills_payers;

do $$
declare
  member record;
  label text;
  candidate text;
  attempt integer;
begin
  for member in
    select m.household_id, m.user_id from public.household_members m
    where m.household_id is not null and not exists (
      select 1 from public.home_bills_payers p where p.household_id = m.household_id and p.user_id = m.user_id)
    order by m.household_id, m.joined_at, m.user_id
  loop
    label := left(btrim(public.display_name(member.user_id)), 50);
    update public.home_bills_payers set user_id = member.user_id
    where id = (
      select p.id from public.home_bills_payers p
      where p.household_id = member.household_id and p.user_id is null and p.name = label and lower(p.name) <> 'joint'
      limit 1);
    continue when found;
    attempt := 1;
    loop
      candidate := case when attempt = 1 then label
        else btrim(left(label, 50 - char_length(' ' || attempt))) || ' ' || attempt end;
      insert into public.home_bills_payers (household_id, name, user_id)
      values (member.household_id, candidate, member.user_id)
      on conflict (household_id, lower(name)) do nothing;
      exit when found;
      attempt := attempt + 1;
    end loop;
  end loop;

  if exists (
    select 1 from home_bills_payers_before b
    left join public.home_bills_payers p on p.id = b.id
    where p.id is null or p.name <> b.name or p.household_id <> b.household_id
  ) or exists (
    select 1 from public.household_members m
    where m.household_id is not null and not exists (
      select 1 from public.home_bills_payers p where p.household_id = m.household_id and p.user_id = m.user_id)
  ) then
    raise exception 'Giving each Home Bills member a payer failed';
  end if;
end
$$;

commit;
