begin;

create table public.shopping_dictionary (
  key text primary key,
  name text,
  category text,
  households integer not null default 0,
  starter_name text,
  starter_category text
);

create table public.shopping_dictionary_votes (
  key text not null references public.shopping_dictionary(key),
  household_id uuid not null references public.households(id),
  name text not null,
  category text not null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (key, household_id)
);

alter table public.shopping_dictionary enable row level security;
alter table public.shopping_dictionary_votes enable row level security;
revoke all on public.shopping_dictionary, public.shopping_dictionary_votes from public, anon, authenticated;

-- Curated rows are visible independently of contributions and never count as a household.
insert into public.shopping_dictionary (key, starter_name, starter_category)
select public.shopping_key(name), name, category
from (values
  ('produce', array[
    'Apples', 'Apricots', 'Asparagus', 'Aubergine', 'Avocados', 'Bananas', 'Basil', 'Beetroot',
    'Blackberries', 'Blueberries', 'Broccoli', 'Brussels sprouts', 'Butternut squash', 'Cabbage',
    'Carrots', 'Cauliflower', 'Celery', 'Cherries', 'Chillies', 'Chives', 'Coriander', 'Courgettes',
    'Cucumber', 'Dill', 'Garlic', 'Ginger', 'Grapes', 'Green beans', 'Kale', 'Kiwi fruit',
    'Leeks', 'Lemons', 'Lettuce', 'Limes', 'Mango', 'Mint', 'Mushrooms', 'Onions', 'Oranges',
    'Parsley', 'Parsnips', 'Peaches', 'Pears', 'Peppers', 'Pineapple', 'Potatoes', 'Radishes',
    'Raspberries', 'Rocket', 'Rosemary', 'Salad leaves', 'Satsumas', 'Spinach', 'Spring onions',
    'Strawberries', 'Sweet potatoes', 'Sweetcorn', 'Thyme', 'Tomatoes', 'Watermelon']),
  ('chilled', array[
    'Bacon', 'Beef mince', 'Beef steaks', 'Chicken breast', 'Chicken drumsticks', 'Chicken thighs',
    'Cod fillets', 'Cooked ham', 'Duck breast', 'Gammon', 'Haddock fillets', 'Lamb chops',
    'Lamb mince', 'Mackerel', 'Pork chops', 'Pork mince', 'Prawns', 'Roast chicken', 'Salmon fillets',
    'Sausages', 'Smoked salmon', 'Trout fillets', 'Turkey mince', 'Whole chicken']),
  ('snacks', array[
    'Breadsticks', 'Chocolate', 'Chocolate biscuits', 'Cookies', 'Crackers', 'Crisps', 'Digestives',
    'Flapjacks', 'Fruit bars', 'Ginger nuts', 'Granola bars', 'Hobnobs', 'Jaffa cakes', 'Mixed nuts',
    'Oatcakes', 'Popcorn', 'Pretzels', 'Rice cakes', 'Shortbread', 'Snack bars', 'Trail mix', 'Tortilla chips']),
  ('home_use', array[
    'All-purpose cleaner', 'Bathroom cleaner', 'Bin bags', 'Bleach', 'Cleaning cloths', 'Dishwasher salt',
    'Dishwasher tablets', 'Fabric conditioner', 'Hand soap', 'Kitchen roll', 'Laundry detergent',
    'Laundry pods', 'Rinse aid', 'Scourers', 'Sponges', 'Tissues', 'Toilet cleaner', 'Toilet roll',
    'Washing powder', 'Washing-up liquid']),
  ('misc', array[
    'Baking paper', 'Batteries', 'Candles', 'Cling film', 'Cotton buds', 'Dog food', 'Cat litter',
    'Cat food', 'Dental floss', 'Freezer bags', 'Kitchen foil', 'Light bulbs', 'Matches', 'Plasters',
    'Shampoo', 'Shower gel', 'Toothbrushes', 'Toothpaste', 'Wrapping paper']),
  ('other', array[
    'Baked beans', 'Baking powder', 'Basmati rice', 'Breakfast cereal', 'Butter', 'Cheddar',
    'Chickpeas', 'Cocoa powder', 'Coconut milk', 'Coffee', 'Couscous', 'Cream cheese', 'Crumpets',
    'Custard', 'Double cream', 'Eggs', 'English muffins', 'Feta', 'Fish fingers', 'Frozen chips',
    'Frozen peas', 'Frozen pizza', 'Greek yoghurt', 'Honey', 'Jam', 'Ketchup', 'Lentils', 'Marmalade',
    'Mayonnaise', 'Milk', 'Mustard', 'Oat milk', 'Olive oil', 'Orange juice', 'Peanut butter',
    'Pitta bread', 'Plain flour', 'Porridge oats', 'Raisins', 'Self-raising flour', 'Semi-skimmed milk',
    'Soup', 'Soy sauce', 'Spaghetti', 'Stock cubes', 'Sugar', 'Tea bags', 'Tinned tomatoes',
    'Tinned tuna', 'Tomato puree', 'Tortilla wraps', 'Vegetable oil', 'Vinegar', 'Wholemeal bread', 'Yeast'])
) groups(category, names)
cross join lateral unnest(names) items(name);

create function public.shopping_dictionary_vote(p_household uuid, p_name text, p_category text)
returns void language plpgsql set search_path = ''
as $$
declare
  v_key text := public.shopping_key(p_name);
begin
  if v_key is null or btrim(v_key) = '' or char_length(btrim(p_name)) > 60
    or v_key ~ '(^|[^[:alnum:]])[[:digit:]]{6,}($|[^[:alnum:]])' then
    return;
  end if;

  -- Serialize votes for one key so concurrent households cannot lose a vote in the rollup.
  insert into public.shopping_dictionary (key) values (v_key) on conflict do nothing;
  perform 1 from public.shopping_dictionary d where d.key = v_key for no key update;

  insert into public.shopping_dictionary_votes as vote (key, household_id, name, category)
    values (v_key, p_household, btrim(p_name), p_category)
    on conflict (key, household_id) do update
      set name = excluded.name, category = excluded.category,
          updated_at = case when vote.category <> excluded.category then excluded.updated_at else vote.updated_at end
      where (vote.name, vote.category) is distinct from (excluded.name, excluded.category);

  update public.shopping_dictionary d
  set households = (select count(*) from public.shopping_dictionary_votes v where v.key = v_key),
      name = (
        select v.name from public.shopping_dictionary_votes v where v.key = v_key
        group by v.name order by count(*) desc, v.name limit 1
      ),
      category = (
        select v.category from public.shopping_dictionary_votes v where v.key = v_key
        group by v.category order by count(*) desc, min(v.updated_at), v.category limit 1
      )
  where d.key = v_key;
end
$$;

create function public.shopping_dictionary_capture() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.removed_at is null then
    if tg_op = 'INSERT' then
      if new.carry_count = 0 then
        perform public.shopping_dictionary_vote(new.household_id, new.name, new.category);
      end if;
    elsif (old.name, old.category) is distinct from (new.name, new.category) then
      perform public.shopping_dictionary_vote(new.household_id, new.name, new.category);
    end if;
  end if;
  return new;
end
$$;

revoke execute on function public.shopping_dictionary_vote(uuid, text, text),
  public.shopping_dictionary_capture() from public, anon, authenticated;

create trigger shopping_dictionary_capture
  after insert or update of name, category on public.shopping_items
  for each row execute function public.shopping_dictionary_capture();

-- Backfill the founding household's latest real use of each name, excluding carry-over copies.
do $$
declare
  item record;
begin
  for item in
    select distinct on (public.shopping_key(i.name)) i.household_id, i.name, i.category
    from public.shopping_items i
    where i.household_id = '00000000-0000-4000-8000-000000000001'::uuid
      and i.removed_at is null and i.carry_count = 0
    order by public.shopping_key(i.name), i.created_at desc, i.id desc
  loop
    perform public.shopping_dictionary_vote(item.household_id, item.name, item.category);
  end loop;
end
$$;

create function public.shopping_dictionary_suggest(p_prefix text)
returns table (name text, category text)
language sql stable security definer set search_path = ''
as $$
  select coalesce(v.name, case when d.households >= s.dictionary_min_households then d.name end, d.starter_name) as name,
         coalesce(v.category, case when d.households >= s.dictionary_min_households then d.category end, d.starter_category)
  from (select public.current_household_id() as id, public.shopping_key(p_prefix) as prefix) caller
  join public.shopping_dictionary d on starts_with(d.key, caller.prefix)
  cross join public.platform_settings s
  left join public.shopping_dictionary_votes v on v.key = d.key and v.household_id = caller.id
  where caller.id is not null and char_length(caller.prefix) between 2 and 60 and s.singleton
    and (v.key is not null or d.households >= s.dictionary_min_households or d.starter_name is not null)
  order by (v.key is null), d.key
  limit 20
$$;

create function public.shopping_dictionary_category(p_name text)
returns text language sql stable security definer set search_path = ''
as $$
  select coalesce(case when d.households >= s.dictionary_min_households then d.category end, d.starter_category)
  from public.shopping_dictionary d cross join public.platform_settings s
  where d.key = public.shopping_key(p_name) and s.singleton
    and public.current_household_id() is not null
$$;

revoke execute on function public.shopping_dictionary_suggest(text), public.shopping_dictionary_category(text)
  from public, anon, authenticated;
grant execute on function public.shopping_dictionary_suggest(text), public.shopping_dictionary_category(text) to authenticated;

commit;
