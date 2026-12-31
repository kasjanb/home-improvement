import { defineModule } from '@home-improvement/shared/module';

export default defineModule({
  id: 'todo',
  name: 'To Do',
  eyebrow: 'HOUSEHOLD CHORES',
  description: 'Household and personal to-dos, with due dates and a history of what got done.',
  icon: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 3h6v3H9zM9 11l1.5 1.5L13 10M9 16l1.5 1.5L13 15"/>',
  load: () => import('./src/main'),
});
