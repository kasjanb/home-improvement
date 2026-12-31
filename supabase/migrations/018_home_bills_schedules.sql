begin;

create table public.home_bills_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 50)
);
create unique index home_bills_category_name on public.home_bills_categories (lower(name));
insert into public.home_bills_categories (name) values ('Household'), ('Subscriptions'), ('Mobiles'), ('Media');

alter table public.home_bills_categories enable row level security;
revoke all on public.home_bills_categories from public, anon, authenticated;
grant select, insert, update, delete on public.home_bills_categories to authenticated;
create policy home_bills_categories_members on public.home_bills_categories
  to authenticated using ((select public.household_is_member()))
  with check ((select public.household_is_member()));

alter table public.home_bills_bills
  add column category_id uuid references public.home_bills_categories (id) on delete set null,
  add column plan_start date,
  add column plan_end date,
  add column skipped_months smallint[] not null default '{}',
  add column archived_at timestamptz,
  add column renewal_month smallint check (renewal_month between 1 and 12);

update public.home_bills_bills b set category_id = c.id
from public.home_bills_categories c where b.category = c.name;

-- Migration 007 named neither of its multi-column checks. Identify the one on reminders by its columns.
do $$
declare
  reminder_constraint text;
begin
  select conname into strict reminder_constraint from pg_constraint
  where conrelid = 'public.home_bills_bills'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) like '%reminder_kind IS NULL%'
    and pg_get_constraintdef(oid) like '%reminder_date IS NULL%';
  execute format('alter table public.home_bills_bills drop constraint %I', reminder_constraint);
end $$;

alter table public.home_bills_bills
  drop column category,
  add constraint home_bills_reminder_schedule check (
    (reminder_kind is null and reminder_date is null and renewal_month is null)
    or (reminder_kind is not null and reminder_date is not null and renewal_month is null)
    or (reminder_kind is not distinct from 'Renewal' and reminder_date is null and renewal_month is not null)
  ),
  add constraint home_bills_plan_dates check (
    (plan_start is null and plan_end is null)
    or (plan_end between date '0001-01-01' and date '9999-12-31' and plan_end is not null
      and (plan_start is null or plan_start between date '0001-01-01' and plan_end))
  ),
  add constraint home_bills_skipped_months check (
    (array_ndims(skipped_months) is null or array_ndims(skipped_months) = 1)
    and cardinality(skipped_months) <= 12
    and skipped_months <@ array[1,2,3,4,5,6,7,8,9,10,11,12]::smallint[]
    and (payment_month is null or cardinality(skipped_months) = 0)
  );

create index home_bills_bill_category on public.home_bills_bills (category_id);

commit;
