import { defineModule } from '@home-improvement/shared/module';

export default defineModule({
  id: 'meal-planner',
  name: 'Meal Planner',
  eyebrow: 'HOUSEHOLD RECIPES',
  description: 'Save recipes, follow their cooking steps and send ingredients to your shopping list.',
  icon: '<path d="M5 3v6a3 3 0 0 0 6 0V3M8 3v18m12 0V3c-3 1-5 5-5 9v1h5"/>',
  load: () => import('./src/main'),
});
