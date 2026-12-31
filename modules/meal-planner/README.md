# Meal Planner

Open **Meal Planner** in [Home Hub](https://kasjanb.github.io/home-improvement/#/meal-planner). Both approved household members can add, edit and delete recipes. Record servings, list ingredients, and use **Move up** or **Move down** to reorder the cooking steps. Servings are a note; changing them does not scale quantities.

Open a recipe, tick the ingredients you need, and tap **Add to Shopping List Pal**. The module suggests aisles and keeps quantities and variants. If a matching name and variant are already on the active list, the existing item stays unchanged. Meal Planner requires a connection.

## Set up the database

In the existing Home Hub project, open [Supabase SQL Editor](https://supabase.com/dashboard/project/yytbjoifwvcljsbjgvqg/sql/new). Start a new query, paste the complete [012 — Meal Planner migration](../../supabase/migrations/012_meal_planner.sql), and click **Run** once. Existing Google sign-in and household approvals still apply. The manual release needs no storage bucket, Edge Function or Gemini secret.
