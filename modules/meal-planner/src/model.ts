export const limits = { title: 120, servings: 999, rows: 100, name: 100, quantity: 24, variant: 80, step: 4000 };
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
}

export interface Recipe extends RecipeDetails {
  id: string;
  /** The adding household's name, set only for another household's recipe, which is read-only here. */
  addedBy?: string;
}
