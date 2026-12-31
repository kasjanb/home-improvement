import { defineModule } from '@home-improvement/shared/module';

export default defineModule({
  id: 'contacts-trades',
  name: 'Contacts & Trades',
  eyebrow: 'HOUSEHOLD DIRECTORY',
  description: 'Find trusted trades, GP numbers, work contacts and more.',
  icon: '<rect x="5" y="3" width="15" height="18" rx="2"/><path d="M3 7h4M3 12h4M3 17h4M9 17a4 4 0 0 1 8 0"/><circle cx="13" cy="9" r="2"/>',
  load: () => import('./src/main'),
});
