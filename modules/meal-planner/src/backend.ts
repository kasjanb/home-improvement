import type { SupabaseClient } from '@home-improvement/shared/auth';
import type { Recipe, RecipeDetails, Tag } from './model';

const recipes = 'meal_planner_recipes';
const fields = 'id,title,servings,ingredients,steps,tags,oven_temperature';
const pageSize = 500;

export class MealError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

export async function loadRecipes(client: SupabaseClient): Promise<Recipe[]> {
  const approval = await client.rpc('household_is_member');
  if (approval.error) throw new MealError(approval.error.message, approval.error.code);
  if (approval.data !== true) throw new MealError('Household approval is required.', 'unapproved');

  const rows: Recipe[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client.from(recipes).select(fields).order('id')
      .range(offset, offset + pageSize - 1).returns<Recipe[]>();
    if (error) throw new MealError(error.message, error.code);
    rows.push(...data.map(row => ({ ...row, tags: row.tags ?? [], oven_temperature: row.oven_temperature ?? null })));
    if (data.length < pageSize) break;
  }

  const credits = await client.rpc('meal_planner_recipe_credits');
  // Before the households migration there are no credits: every recipe is the household's own.
  if (credits.error && !missingFunction(credits.error.code)) throw new MealError(credits.error.message, credits.error.code);
  const others = new Map(((credits.data ?? []) as Credit[]).filter(credit => !credit.mine).map(credit => [credit.id, credit.household_name]));
  for (const row of rows) {
    const household = others.get(row.id);
    if (household !== undefined) row.addedBy = household;
  }
  return rows.sort((a, b) => a.title.localeCompare(b.title, 'en-GB'));
}

interface Credit {
  id: string;
  household_name: string;
  mine: boolean;
}

const missingFunction = (code?: string) => code === 'PGRST202' || code === '42883';

/** The shared tag list, without retired tags. Empty until the tags migration is applied. */
export async function loadTags(client: SupabaseClient): Promise<Tag[]> {
  const { data, error } = await client.from('meal_planner_tags').select('slug,name,tag_group,diet')
    .is('retired_at', null).order('position').order('slug').returns<Tag[]>();
  if (error?.code === 'PGRST205' || error?.code === '42P01') return [];
  if (error) throw new MealError(error.message, error.code);
  return data;
}

export async function saveRecipe(client: SupabaseClient, id: string | null, details: RecipeDetails): Promise<Recipe> {
  const table = client.from(recipes);
  const mutation = id === null ? table.insert(details) : table.update(details).eq('id', id);
  const { data, error } = await mutation.select(fields).maybeSingle<Recipe>();
  if (error?.code === 'MP002') throw new MealError(error.message, 'vegetarian');
  if (error?.code === 'MP003') throw new MealError(error.message, 'tag');
  if (error) throw new MealError(error.message, error.code);
  if (!data) throw new MealError('This recipe is no longer available.', 'missing');
  return data;
}

export async function removeRecipe(client: SupabaseClient, id: string): Promise<void> {
  // A soft delete: the recipe is hidden, and the platform admin can restore it.
  const { error } = await client.rpc('meal_planner_delete_recipe', { p_recipe: id });
  if (error?.code === 'MP001') throw new MealError('This recipe is no longer available.', 'missing');
  if (error) throw new MealError(error.message, error.code);
}
