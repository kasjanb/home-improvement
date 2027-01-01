export const limits = { title: 120, servings: 999, rows: 100, name: 100, quantity: 24, variant: 80, step: 4000, ovenMin: 50, ovenMax: 300 };
/** Matches the shared scan function's per-request photo limit. */
export const maxScanPhotos = 3;

export interface Ingredient {
  name: string;
  quantity: string;
  variant: string;
}

export interface RecipeDetails {
  title: string;
  servings: number;
  ingredients: Ingredient[];
  steps: string[];
  /** Tag slugs from the shared list. */
  tags: string[];
  /** Pre-heat temperature in °C, shown with the Oven tag. */
  oven_temperature: number | null;
}

export interface Recipe extends RecipeDetails {
  id: string;
  /** The adding household's name, set only for another household's recipe, which is read-only here. */
  addedBy?: string;
}

export type TagGroup = 'dish' | 'protein' | 'seafood' | 'method';
export type Diet = 'meat' | 'fish' | 'vegetarian' | null;

export interface Tag {
  slug: string;
  name: string;
  tag_group: TagGroup;
  diet: Diet;
}

/** The phone picker's groups, in order. Seafood counts as fish. */
export const tagGroups: [TagGroup, string][] = [
  ['dish', 'Dish type'], ['protein', 'Main protein'], ['seafood', 'Seafood'], ['method', 'Cooking method'],
];
export const ovenTag = 'oven';

/** True when Vegetarian is combined with a meat or fish tag, which the database rejects. */
export function tagConflict(tags: string[], list: Tag[]) {
  const diets = new Set(tags.map(slug => list.find(tag => tag.slug === slug)?.diet));
  return diets.has('vegetarian') && (diets.has('meat') || diets.has('fish'));
}

/** A rough English singular, so "tomato" finds "tomatoes" and the other way round. */
function singular(word: string) {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(?:oes|ches|shes|xes|sses|zes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

const words = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(singular);

/** Matches every word of the query against part of the name, an ingredient or a tag, ignoring capitals and plurals. */
export function matchesSearch(recipe: RecipeDetails, query: string, list: Tag[]) {
  const wanted = words(query);
  if (!wanted.length) return true;
  const names = new Map(list.map(tag => [tag.slug, tag.name]));
  const haystack = ` ${words([
    recipe.title,
    ...recipe.ingredients.flatMap(item => [item.name, item.variant]),
    ...recipe.tags.map(slug => names.get(slug) ?? ''),
  ].join(' ')).join(' ')} `;
  return wanted.every(word => haystack.includes(word));
}

/** A recipe must have every selected tag. */
export const matchesTags = (recipe: RecipeDetails, selected: Iterable<string>) => [...selected].every(slug => recipe.tags.includes(slug));
