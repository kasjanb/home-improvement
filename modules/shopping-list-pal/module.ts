import { defineModule } from '@home-improvement/shared/module';

export default defineModule({
  id: 'shopping-list-pal',
  name: 'Shopping List Pal',
  eyebrow: 'THE HOUSEHOLD LIST',
  description: 'A shared checklist for your weekly grocery shop.',
  icon: '<path d="m8 10 4-6 4 6M3 10h18l-2 9a2 2 0 0 1-2 1H7a2 2 0 0 1-2-1zM9 15l2 2 4-4"/>',
  load: () => import('./src/main'),
});
