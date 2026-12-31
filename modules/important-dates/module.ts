import { defineModule } from '@home-improvement/shared/module';

export default defineModule({
  id: 'important-dates',
  name: 'Important Dates',
  eyebrow: 'BIRTHDAYS & ANNIVERSARIES',
  description: 'Remember household birthdays, anniversaries and other dates, month by month.',
  icon: '<path d="M12 20s-7-4.3-7-9a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 4.7-7 9-7 9Z"/>',
  load: () => import('./src/main'),
});
