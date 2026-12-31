import { defineModule } from '@home-improvement/shared/module';

export default defineModule({
  id: 'home-bills',
  name: 'Home Bills',
  eyebrow: 'HOUSEHOLD BUDGET',
  description: 'Track recurring bills, who pays them and when they need a review.',
  icon: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6"/>',
  load: () => import('./src/main'),
});
