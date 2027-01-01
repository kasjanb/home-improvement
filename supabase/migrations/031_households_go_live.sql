alter table public.household_members alter column household_id drop default;

update public.platform_settings
set multi_household_enabled = true, updated_at = now()
where singleton and not multi_household_enabled;
