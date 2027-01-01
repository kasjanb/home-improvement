import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Task } from '../src/model';

type Channel = (table: string) => void;
type Binding = { table: string; event: string; filter?: string; id: number };
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const ourHome = '00000000-0000-4000-8000-000000000001';
const people = {
  alice: { id: '00000000-0000-4000-8000-000000000001', name: 'Alice Example' },
  bob: { id: '00000000-0000-4000-8000-000000000002', name: 'Bob Builder' },
  outsider: { id: '00000000-0000-4000-8000-000000000003', name: 'Olly Outsider' },
} as const;
type Who = keyof typeof people;
const output = process.env.TODO_SCREENSHOTS;
const route = '#/todo';

test.use({ timezoneId: 'Europe/London', locale: 'en-GB' });

/** Opens Home Hub's menu and its Settings page, optionally picks a theme, and returns the chosen one. */
async function chooseTheme(page: Page, theme?: string) {
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('dialog', { name: 'Home Hub' }).getByRole('link', { name: 'Settings', exact: true }).click();
  const menu = page.getByRole('combobox', { name: 'Theme', exact: true });
  if (theme) await menu.selectOption(theme);
  const value = await menu.inputValue();
  await page.goBack();
  return value;
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
}
// 10:00 on New Year's Eve in the test time zone (Europe/London).
const now = new Date('2026-12-31T10:00:00Z');

function fakeHousehold(options: { waitingForMigration?: boolean; loseCreateResponse?: boolean; householdId?: string; legacySnapshot?: boolean } = {}) {
  const tasks: Task[] = [];
  const receipts = new Set<string>();
  const spawned = new Set<string>();
  const createAttempts: string[] = [];
  const subscriptions: Binding[][] = [];
  let ticks = 0;
  const channels = new Set<Channel>();
  const notify = (table = 'todo_tasks') => channels.forEach(channel => channel(table));
  const visible = (task: Task, me: string) => task.owner_id === null || task.owner_id === me;
  const add = (title: string, options: Partial<Task> & { who?: Who; personal?: boolean } = {}) => {
    const { who = 'alice', personal = false, ...rest } = options;
    const task: Task = {
      id: randomUUID(), owner_id: personal ? people[who].id : null, title, due_date: null, due_time: null,
      created_by: people[who].id, created_at: new Date(now.getTime() - 86_400_000 + tasks.length * 1000).toISOString(),
      done_at: null, done_by: null, archived_at: null, archived_by: null, ...rest,
    };
    tasks.push(task);
    notify();
    return task;
  };
  return {
    tasks, add, createAttempts, subscriptions,
    find: (title: string) => tasks.find(task => task.title === title),
    async connect(context: BrowserContext, who: Who = 'alice') {
      const me = people[who].id;
      const member = who !== 'outsider';
      await context.addInitScript(userId => {
        if (sessionStorage.getItem('mock-session-seeded')) return;
        const expire = Math.floor(Date.now() / 1000) + 3600 * 24 * 365;
        const claims = btoa(JSON.stringify({ exp: expire, sub: userId, session_id: userId, role: 'authenticated' }));
        localStorage.setItem('home-hub-auth', JSON.stringify({
          access_token: `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${claims}.stub`,
          token_type: 'bearer', refresh_token: 'stub', expires_at: expire, expires_in: 3600,
          user: { id: userId, app_metadata: {}, user_metadata: {}, aud: 'authenticated' },
        }));
        sessionStorage.setItem('mock-session-seeded', 'true');
      }, me);

      await context.routeWebSocket('wss://hub-test.invalid/**', socket => {
        const topics = new Map<string, Channel>();
        socket.onClose(() => { for (const channel of topics.values()) channels.delete(channel); });
        socket.onMessage(message => {
          const [joinRef, ref, topic, event, payload] = JSON.parse(String(message));
          const send = (event: string, payload: object, replyRef: string | null = ref) => {
            socket.send(JSON.stringify([joinRef, replyRef, topic, event, payload]));
          };
          if (event === 'phx_join') {
            const bindings: Binding[] = payload.config.postgres_changes.map((binding: object, index: number) => ({ ...binding, id: index + 1 }));
            subscriptions.push(bindings);
            const channel: Channel = table => {
              const ids = bindings.filter(binding => binding.table === table && ['*', 'UPDATE'].includes(binding.event)).map(binding => binding.id);
              send('postgres_changes', { ids, data: { schema: 'public', table, type: 'UPDATE', columns: [], record: {} } }, null);
            };
            topics.set(topic, channel);
            if (member) channels.add(channel);
            send('phx_reply', { status: 'ok', response: { postgres_changes: bindings } });
          } else if (event === 'heartbeat' || event === 'phx_leave') {
            const channel = topics.get(topic);
            if (event === 'phx_leave' && channel) {
              channels.delete(channel);
              topics.delete(topic);
            }
            send('phx_reply', { status: 'ok', response: {} });
          }
        });
      });

      await context.route('https://hub-test.invalid/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const reply = (json: unknown, status = 200) => route.fulfill({ json, status, headers });
        if (request.method() === 'OPTIONS' || url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers });
        const rpc = url.pathname.split('/').pop();
        if (rpc === 'household_is_member') return reply(member);
        if (rpc === 'household_session') return reply({ member, remaining_ms: 28_800_000 });
        if (rpc === 'household_context') return reply(householdContext(me, member));
        if (url.pathname.endsWith('/important_dates_settings')) return reply([{ bank_holiday_region: 'england-and-wales' }]);
        if (rpc === 'todo_snapshot') {
          if (!member) return reply({ member: false, me, tasks: [], history: [], people: [] });
          return reply({
            member: true, me,
            ...(options.legacySnapshot ? {} : { household_id: options.householdId ?? ourHome }),
            tasks: tasks.filter(task => !task.archived_at && visible(task, me)),
            history: tasks.filter(task => task.archived_at && visible(task, me)).sort((a, b) => b.archived_at!.localeCompare(a.archived_at!)),
            people: [people.alice, people.bob],
          });
        }
        if (!member) return reply({ code: '42501', message: 'Household access is required' }, 403);
        const payload = request.postDataJSON();
        const task = tasks.find(task => task.id === payload.p_task && visible(task, me));
        // Follow the page's fixed clock, so "today" doesn't depend on when the tests run.
        const stamp = new Date(now.getTime() + ++ticks * 1000).toISOString();
        if (rpc === 'todo_create_task' || rpc === 'todo_edit_task') {
          if (options.waitingForMigration) return reply({ code: 'PGRST202', message: 'Could not find the function' }, 404);
          const details = { notes: payload.p_notes, title: payload.p_title, owner_id: payload.p_personal ? me : null, due_date: payload.p_due_date, due_time: payload.p_due_time ? `${payload.p_due_time}:00` : null, repeat_days: payload.p_repeat_days };
          if (rpc === 'todo_create_task') {
            createAttempts.push(payload.p_id);
            if (!receipts.has(payload.p_id)) {
              receipts.add(payload.p_id);
              add('', { who, ...details, id: payload.p_id, created_at: payload.p_created_at });
              if (options.loseCreateResponse) return route.abort('failed');
            }
            return reply(tasks.find(task => task.id === payload.p_id && visible(task, me) && !task.archived_at) ?? null);
          }
          if (!task) return reply({ code: 'TD001', message: 'This task is no longer available' }, 400);
          Object.assign(task, details);
        } else if (rpc === 'todo_archive_done') {
          const done = tasks.filter(task => !task.archived_at && task.done_at && task.owner_id === (payload.p_personal ? me : null));
          for (const task of done) Object.assign(task, { archived_at: stamp, archived_by: me });
          notify();
          return reply(done.length);
        } else if (!task) {
          return reply({ code: 'TD001', message: 'This task is no longer available' }, 400);
        } else if (rpc === 'todo_set_done') {
          if (task.archived_at) return reply({ code: 'TD002', message: 'Archived' }, 400);
          if (!payload.p_done) Object.assign(task, { done_at: null, done_by: null });
          else if (!task.done_at) {
            Object.assign(task, { done_at: payload.p_at, done_by: me });
            if (task.repeat_days && !spawned.has(task.id)) {
              spawned.add(task.id);
              const due = new Date(`${task.due_date}T00:00:00Z`);
              due.setUTCDate(due.getUTCDate() + task.repeat_days);
              add(task.title, { who, owner_id: task.owner_id, notes: task.notes, due_time: task.due_time,
                repeat_days: task.repeat_days, due_date: due.toISOString().slice(0, 10) });
            }
          }
        } else if (rpc === 'todo_archive') {
          if (!task.done_at) return reply({ code: 'TD004', message: 'Cross off a task before archiving it' }, 400);
          Object.assign(task, { archived_at: stamp, archived_by: me });
        } else if (rpc === 'todo_delete') {
          tasks.splice(tasks.indexOf(task), 1);
          notify('todo_household');
        } else {
          return reply({ message: 'Unexpected test request' }, 500);
        }
        notify();
        return reply(null);
      });
    },
  };
}

async function open(page: Page, url = `./${route}`) {
  await page.clock.setFixedTime(now);
  await page.goto(url);
  await expect(page.getByText('Up to date')).toBeVisible();
}

const row = (page: Page, title: string | RegExp) => page.getByRole('button', { name: title instanceof RegExp ? title : new RegExp(`^${title}`) });

test('shares household tasks, keeps personal ones private, and records who crossed them off', async ({ context, page, browser, baseURL }) => {
  const household = fakeHousehold();
  household.add('Water the plants', { who: 'bob', personal: true });
  await household.connect(context);
  const other = await browser.newContext();
  try {
    await household.connect(other, 'bob');
    const phone = await other.newPage();
    await Promise.all([open(page), open(phone, `${baseURL}${route}`)]);
    await page.getByLabel('Add a task').fill('Take out the bins');
    await page.getByRole('button', { name: 'Add a due date' }).click();
    await page.locator('#add-form').getByLabel('Due date').fill('2027-01-02');
    await page.locator('#add-form').getByLabel('Time (optional)').fill('19:30');
    await page.getByRole('button', { name: 'Add task' }).click();
    await expect(page.getByLabel('Add a task')).toHaveValue('');
    await expect(phone.getByRole('button', { name: /Take out the bins.*Due Sat 2 Jan 19:30/ })).toHaveAttribute('aria-pressed', 'false');

    await page.getByRole('button', { name: 'Mine' }).click();
    await page.getByLabel('Add a task').fill('Book the dentist');
    await page.getByRole('button', { name: 'Add task' }).click();
    await expect(row(page, 'Book the dentist')).toBeVisible();
    await expect(page.getByText('Water the plants')).toHaveCount(0);
    await phone.getByRole('button', { name: 'Mine' }).click();
    await expect(row(phone, 'Water the plants')).toBeVisible();
    await expect(phone.getByText('Book the dentist')).toHaveCount(0);

    await phone.getByRole('button', { name: 'Household' }).click();
    await row(phone, 'Take out the bins').click();
    await page.getByRole('button', { name: 'Household' }).click();
    await expect(row(page, 'Take out the bins')).toHaveAttribute('aria-pressed', 'true');
    await expect(row(page, 'Take out the bins')).toContainText('Done 10:00 · Bob');
    await expect(row(phone, 'Take out the bins')).toContainText('Done 10:00 · you');
    await row(page, 'Take out the bins').click();
    await expect(row(phone, 'Take out the bins')).toHaveAttribute('aria-pressed', 'false');
    await expect(phone.getByText('Done 10:00')).toHaveCount(0);
    expect(household.find('Take out the bins')).toMatchObject({ done_at: null, done_by: null });
  } finally {
    await other.close();
  }
});

test('archives one or all crossed-off tasks into history and deletes with confirmation', async ({ context, page }) => {
  const household = fakeHousehold();
  const done = (title: string, who: Who = 'alice', extra = {}) =>
    household.add(title, { done_at: new Date(now.getTime() - 3_600_000).toISOString(), done_by: people[who].id, ...extra });
  household.add('Clean the oven');
  done('Mow the lawn', 'bob');
  done('Hoover the stairs');
  done('Fix the shelf');
  done('Renew passport', 'alice', { owner_id: people.alice.id });
  await household.connect(context);
  await open(page);

  await expect(page.getByText('1 to do · 3 done')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Archive Clean the oven' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit Clean the oven' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Archive' })).toBeHidden();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Crossed-off tasks stay here until you archive them.')).toBeVisible();
  await page.getByRole('button', { name: 'Archive Mow the lawn' }).click();
  await expect(page.getByText('Archived “Mow the lawn”. You’ll find it in History.')).toBeVisible();
  await expect(row(page, 'Mow the lawn')).toHaveCount(0);

  await page.getByRole('button', { name: 'Edit Fix the shelf' }).click();
  await page.getByRole('button', { name: 'Delete task' }).click();
  await expect(page.getByRole('dialog')).toContainText('Delete “Fix the shelf” permanently? It won’t appear in history. It will be removed for everyone in the household.');
  if (output) await page.screenshot({ path: join(output, 'todo-confirm-delete-phone.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Keep task' }).click();
  await expect(row(page, 'Fix the shelf')).toBeVisible();
  await page.getByRole('button', { name: 'Edit Fix the shelf' }).click();
  await page.getByRole('button', { name: 'Delete task' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete task' }).click();
  await expect(page.getByText('Deleted “Fix the shelf”.')).toBeVisible();
  expect(household.find('Fix the shelf')).toBeUndefined();

  await page.getByRole('button', { name: 'Archive all done (1)' }).click();
  await expect(page.getByText('Archived 1 task. You’ll find it in History.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Archive all done/ })).toBeHidden();
  await expect(row(page, 'Clean the oven')).toBeVisible();
  await page.getByRole('button', { name: 'Mine' }).click();
  await expect(row(page, 'Renew passport')).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.getByRole('heading', { name: 'Archived today' })).toBeVisible();
  await expect(page.getByText(/Done 31 Dec 09:00 · Bob · Household/)).toBeVisible();
  const history = page.locator('#history');
  await expect(history.getByText('Renew passport')).toHaveCount(0);
  await page.getByRole('button', { name: 'Delete Mow the lawn from history' }).click();
  await expect(page.getByRole('dialog')).toContainText('Delete “Mow the lawn” from history permanently?');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete task' }).click();
  await expect(history.getByText('Mow the lawn')).toHaveCount(0, { timeout: 5000 });
  await expect(history.getByText('Hoover the stairs')).toBeVisible();
});

test('colours due dates like traffic lights and sorts overdue first', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('No date');
  household.add('Next week', { due_date: '2027-01-07' });
  household.add('In two days', { due_date: '2027-01-02' });
  household.add('Later today', { due_date: '2026-12-31', due_time: '18:00:00' });
  household.add('Missed this morning', { due_date: '2026-12-31', due_time: '08:00:00' });
  household.add('Last week', { due_date: '2026-12-24' });
  await household.connect(context);
  await open(page);
  await expect(page.getByText('6 to do · 0 done · 2 overdue')).toBeVisible();
  const titles = await page.locator('.task-title').allTextContents();
  expect(titles).toEqual(['Last week', 'Missed this morning', 'Later today', 'In two days', 'Next week', 'No date']);
  const chip = (title: string) => row(page, title).locator('.due');
  await expect(chip('Last week')).toHaveText('Overdue · Thu 24 Dec');
  await expect(chip('Last week')).toHaveClass(/due-overdue/);
  await expect(chip('Missed this morning')).toHaveText('Overdue · Today 08:00');
  await expect(chip('Later today')).toHaveText('Due Today 18:00');
  await expect(chip('Later today')).toHaveClass(/due-today/);
  await expect(chip('In two days')).toHaveClass(/due-soon/);
  await expect(chip('Next week')).toHaveClass(/due-later/);
  await expect(chip('No date')).toHaveCount(0);
  await expect(page.locator('li.task.overdue')).toHaveCount(2);

  await page.getByRole('button', { name: 'Edit Next week' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Task', { exact: true }).fill('Next week, privately');
  await dialog.getByLabel('Due date').fill('2027-01-01');
  await dialog.getByLabel('Time (optional)').fill('09:15');
  await dialog.getByLabel('List').selectOption('personal');
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(page.getByText('Moved “Next week, privately” to My tasks.')).toBeVisible();
  await page.getByRole('button', { name: 'Mine' }).click();
  await expect(row(page, 'Next week, privately').locator('.due')).toHaveText('Due Tomorrow 09:15');
  expect(household.find('Next week, privately')).toMatchObject({ owner_id: people.alice.id, due_date: '2027-01-01', due_time: '09:15:00' });

  await page.getByRole('button', { name: 'Edit Next week, privately' }).click();
  await page.getByRole('button', { name: 'Remove due date' }).click();
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(row(page, 'Next week, privately').locator('.due')).toHaveCount(0);

  await page.getByRole('button', { name: 'Edit Next week, privately' }).click();
  await dialog.getByLabel('List').selectOption('household');
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(page.getByText('Moved “Next week, privately” to Household tasks.')).toBeVisible();
  await expect(row(page, 'Next week, privately')).toHaveCount(0);
  await page.getByRole('button', { name: 'Household' }).click();
  await expect(row(page, 'Next week, privately')).toBeVisible();
  expect(household.find('Next week, privately')).toMatchObject({ owner_id: null });
});

test('keeps offline ticks with their tap time', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Defrost the freezer');
  household.add('Descale the kettle');
  await household.connect(context);
  await open(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await expect(page.getByText(/Offline/)).toBeVisible();
  await row(page, 'Defrost the freezer').click();
  await expect(page.getByText(/1 pending/)).toBeVisible();
  await page.reload();
  await expect(row(page, 'Defrost the freezer')).toHaveAttribute('aria-pressed', 'true');
  await expect(row(page, 'Defrost the freezer')).toContainText('Done 10:00 · you');
  await expect(page.getByRole('button', { name: 'Add task' })).toBeEnabled();
  await context.setOffline(false);
  await expect.poll(() => household.find('Defrost the freezer')?.done_at).toBe(now.toISOString());

  await context.setOffline(true);
  await row(page, 'Descale the kettle').click();
  household.tasks.splice(household.tasks.indexOf(household.find('Descale the kettle')!), 1);
  await context.setOffline(false);
  await expect(page.getByText(/offline ticks weren’t saved/)).toBeVisible();
  await expect(row(page, 'Descale the kettle')).toHaveCount(0);
  await signOut(page);
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => [localStorage.getItem('todo:last-account'), localStorage.getItem('home-hub:last-account')])).toEqual([null, null]);
});

test('does not open the lists for an unapproved Google account', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Private household task');
  await household.connect(context, 'outsider');
  await page.goto(`./${route}`);
  await expect(page.getByText(/hasn’t been approved for the household/)).toBeVisible();
  await expect(page.getByText('Private household task')).toHaveCount(0);
});

test('follows System, remembers theme overrides, and stays readable on a narrow phone', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Pay the window cleaner', { due_date: '2026-12-29' });
  household.add('Put the bins out', { due_date: '2026-12-31', due_time: '19:00:00' });
  household.add('Buy light bulbs', { due_date: '2027-01-02' });
  household.add('Clear the gutters', { due_date: '2027-01-09' });
  household.add('Sort the recycling');
  household.add('Change the bedsheets', { done_at: new Date(now.getTime() - 5_400_000).toISOString(), done_by: people.bob.id });
  household.add('Wipe the hob', { done_at: new Date(now.getTime() - 600_000).toISOString(), done_by: people.alice.id });
  household.add('Descale the shower', { done_at: '2026-12-30T16:20:00Z', done_by: people.bob.id, archived_at: '2026-12-30T18:00:00Z', archived_by: people.bob.id });
  household.add('Return library books', { done_at: '2026-12-28T11:05:00Z', done_by: people.alice.id, archived_at: '2026-12-29T09:00:00Z', archived_by: people.alice.id });
  household.add('Renew car insurance', { personal: true, due_date: '2027-01-03' });
  household.add('Call Mum', { personal: true, due_date: '2026-12-31' });
  await household.connect(context);
  await page.emulateMedia({ colorScheme: 'dark' });
  await open(page);
  const root = page.locator('html');
  expect(await chooseTheme(page)).toBe('system');
  await expect(root).toHaveAttribute('data-theme', 'dark');

  for (const theme of ['light', 'dark']) {
    await chooseTheme(page, theme);
    await expect(root).toHaveAttribute('data-theme', theme);
    await expect(page.locator('meta[name=theme-color]')).toHaveAttribute('content', await root.evaluate(el => getComputedStyle(el).getPropertyValue('--mast').trim()));
    for (const tab of ['Household', 'Mine', 'History']) {
      await page.getByRole('button', { name: tab, exact: true }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
      if (output) await page.screenshot({ path: join(output, `todo-${tab.toLowerCase()}-${theme}-phone.png`), fullPage: true, animations: 'disabled' });
    }
    await page.getByRole('button', { name: 'Household', exact: true }).click();
    const contrast = await page.evaluate(() => {
      function luminance(rgb: string) {
        const channels = rgb.match(/\d+/g)!.slice(0, 3).map(Number);
        const linear = channels.map(value => {
          const s = value / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
      }
      const ratio = (element: Element) => {
        const style = getComputedStyle(element);
        const [low, high] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => a - b);
        return (high + 0.05) / (low + 0.05);
      };
      return [...document.querySelectorAll('.due')].map(ratio);
    });
    expect(contrast).toHaveLength(4);
    for (const value of contrast) expect(value).toBeGreaterThanOrEqual(4.5);
    await page.getByRole('button', { name: 'Edit Buy light bulbs' }).click();
    if (output) await page.screenshot({ path: join(output, `todo-edit-${theme}-phone.png`), animations: 'disabled' });
    await page.getByRole('button', { name: 'Cancel' }).click();
  }

  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await chooseTheme(page, 'system');
  await expect(root).toHaveAttribute('data-theme', 'light');
});

test('adds notes with tappable phone numbers and addresses, and keeps them in history', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Water the plants');
  await household.connect(context);
  await open(page);

  await page.getByLabel('Add a task').fill('Call the plumber');
  await page.getByRole('button', { name: 'Add notes' }).click();
  await page.locator('#add-form').getByLabel('Notes (optional)').fill('Dave: 07700 900123\n12 High Street, Leeds LS1 4AP\nAsk about the boiler service and the radiator in the back bedroom');
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(page.getByLabel('Add a task')).toHaveValue('');
  await expect(page.locator('#add-notes')).toBeHidden();
  await expect.poll(() => household.find('Call the plumber')?.notes).toBe('Dave: 07700 900123\n12 High Street, Leeds LS1 4AP\nAsk about the boiler service and the radiator in the back bedroom');

  const item = page.locator('li.task', { has: row(page, 'Call the plumber') });
  await expect(row(page, 'Call the plumber')).toHaveAccessibleName(/^Call the plumber$/);
  await expect(item.getByRole('link', { name: '07700 900123' })).toHaveAttribute('href', 'tel:07700900123');
  await expect(item.getByRole('link', { name: '12 High Street, Leeds LS1 4AP' }))
    .toHaveAttribute('href', 'https://www.google.com/maps/search/?api=1&query=12%20High%20Street%2C%20Leeds%20LS1%204AP');
  await expect(item.locator('.notes')).toHaveClass(/clamped/);
  await expect(page.locator('li.task', { has: row(page, 'Water the plants') }).locator('.notes')).toHaveCount(0);
  if (output) await page.screenshot({ path: join(output, 'todo-notes-light-phone.png'), animations: 'disabled' });
  await item.getByRole('button', { name: 'Show more' }).click();
  await expect(item.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  await expect(item.locator('.notes')).not.toHaveClass(/clamped/);
  if (output) await page.screenshot({ path: join(output, 'todo-notes-expanded-light-phone.png'), animations: 'disabled' });

  await page.getByRole('button', { name: 'Edit Call the plumber' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Notes (optional)')).toHaveValue(/^Dave: 07700 900123/);
  await dialog.getByLabel('Notes (optional)').fill('Plumber: +44 113 496 0000 · https://example.com/quote.');
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(item.getByRole('link', { name: '+44 113 496 0000' })).toHaveAttribute('href', 'tel:+441134960000');
  await expect(item.getByRole('link', { name: 'https://example.com/quote' })).toHaveAttribute('target', '_blank');
  await expect(item.getByRole('button', { name: 'Show more' })).toHaveCount(0);

  await row(page, 'Call the plumber').click();
  await page.getByRole('button', { name: 'Archive Call the plumber' }).click();
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.locator('#history .notes')).toHaveText('Plumber: +44 113 496 0000 · https://example.com/quote.');

  await page.getByRole('button', { name: 'Household' }).click();
  await page.getByRole('button', { name: 'Edit Water the plants' }).click();
  await dialog.getByLabel('Notes (optional)').fill('Only the ones by the window');
  await page.getByRole('button', { name: 'Save task' }).click();
  await page.getByRole('button', { name: 'Edit Water the plants' }).click();
  await dialog.getByLabel('Notes (optional)').fill('  ');
  await page.getByRole('button', { name: 'Save task' }).click();
  await expect(page.locator('#tasks .notes')).toHaveCount(0);
  expect(household.find('Water the plants')?.notes).toBeNull();
});

test('retains queued adds until the database update is ready', async ({ context, page }) => {
  const options = { waitingForMigration: true };
  const household = fakeHousehold(options);
  await household.connect(context);
  await open(page);
  await page.getByLabel('Add a task').fill('Clean the windows');
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(row(page, 'Clean the windows')).toBeVisible();
  await expect(page.getByText(/Waiting for the To Do database update.*1 pending/)).toBeVisible();
  expect(household.tasks).toHaveLength(0);
  options.waitingForMigration = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(() => household.tasks.length).toBe(1);
  await expect(page.getByText('Up to date')).toBeVisible();
});

test('syncs a legacy offline add during the founding household rollout', async ({ context, page }) => {
  const options = { legacySnapshot: true };
  const household = fakeHousehold(options);
  await household.connect(context);
  const id = randomUUID();
  await context.addInitScript(({ id, user }) => {
    if (sessionStorage.getItem('legacy-todo-seeded')) return;
    localStorage.setItem(`todo:lists:${user}`, JSON.stringify({
      snapshot: { member: true, me: user, tasks: [], history: [], people: [] }, toggles: [],
    }));
    localStorage.setItem(`todo:add:${user}:${id}`, JSON.stringify({
      id, at: '2026-12-31T09:00:00Z',
      details: { title: 'Queue from before the update', personal: false, dueDate: null, dueTime: null, notes: null, repeatDays: null },
    }));
    sessionStorage.setItem('legacy-todo-seeded', 'true');
  }, { id, user: people.alice.id });
  await open(page);
  await expect(row(page, 'Queue from before the update')).toBeVisible();
  await expect.poll(() => household.tasks.map(task => task.id)).toEqual([id]);
  await expect.poll(() => page.evaluate(({ user, id }) =>
    localStorage.getItem(`todo:add:${user}:${id}`), { user: people.alice.id, id })).toBeNull();
  expect(household.subscriptions.at(-1)).toEqual(expect.arrayContaining([
    expect.objectContaining({ table: 'todo_household', event: '*' }),
  ]));
  options.legacySnapshot = false;
  await page.reload();
  await expect(row(page, 'Queue from before the update')).toBeVisible();
  await expect.poll(() => household.subscriptions.at(-1)).toEqual(expect.arrayContaining([
    expect.objectContaining({ table: 'todo_household', event: 'UPDATE', filter: `household_id=eq.${ourHome}` }),
  ]));
  expect(household.createAttempts).toEqual([id]);
});

test('does not replay offline adds into a different household', async ({ context, page }) => {
  const options = { householdId: ourHome };
  const household = fakeHousehold(options);
  household.add('Old household chore');
  await household.connect(context);
  await open(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.getByPlaceholder('e.g. Take out the bins').fill('Unsynced old household chore');
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(row(page, 'Unsynced old household chore')).toBeVisible();

  options.householdId = randomUUID();
  household.tasks.splice(0);
  household.add('New household chore');
  await context.setOffline(false);
  await expect(page.getByText('Offline changes from your previous household weren’t synced.')).toBeVisible();
  await expect(row(page, 'New household chore')).toBeVisible();
  await expect(row(page, 'Old household chore')).toHaveCount(0);
  await expect(row(page, 'Unsynced old household chore')).toHaveCount(0);
  expect(household.createAttempts).toEqual([]);
  await expect.poll(() => household.subscriptions.at(-1)).toEqual(expect.arrayContaining([
    expect.objectContaining({ table: 'todo_tasks', event: 'UPDATE', filter: `household_id=eq.${options.householdId}` }),
    expect.objectContaining({ table: 'todo_household', event: 'UPDATE', filter: `household_id=eq.${options.householdId}` }),
  ]));
  await context.setOffline(true);
  await page.reload();
  await expect(row(page, 'New household chore')).toBeVisible();
  await expect(row(page, 'Old household chore')).toHaveCount(0);
  await expect(row(page, 'Unsynced old household chore')).toHaveCount(0);
});

test('adds a repeating task offline, retains it on reload and deduplicates a lost sync response', async ({ context, page }) => {
  const household = fakeHousehold({ loseCreateResponse: true });
  await household.connect(context);
  await open(page);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.getByLabel('Add a task').fill('Change the bedsheets');
  await page.getByRole('button', { name: 'Add a due date' }).click();
  const form = page.locator('#add-form');
  await expect(form.locator('#add-repeat option')).toHaveText(['Does not repeat', 'Daily', 'Weekly', 'Every 2 weeks']);
  await form.getByLabel('Repeat').selectOption('14');
  await form.getByLabel('Due date').fill('2027-01-05');
  await form.getByLabel('Time (optional)').fill('19:30');
  if (output) await page.screenshot({ path: join(output, 'todo-repeat-options-phone.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Add task' }).click();
  await expect(row(page, 'Change the bedsheets')).toBeVisible();
  expect(household.tasks).toHaveLength(0);
  await row(page, 'Change the bedsheets').click();
  await page.reload();
  await expect(row(page, 'Change the bedsheets')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(/2 pending/)).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText(/Sync paused.*2 pending/)).toBeVisible();
  expect(household.tasks).toHaveLength(1);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('.task-group').filter({ has: page.getByRole('heading', { name: 'To do', exact: true }) }))
    .toContainText('Due Tue 19 Jan 19:30');
  await expect(page.locator('#sync-state')).not.toContainText('pending');
  expect(household.createAttempts.length).toBeGreaterThanOrEqual(2);
  expect(new Set(household.createAttempts).size).toBe(1);
  expect(household.tasks.map(task => task.due_date).sort()).toEqual(['2027-01-05', '2027-01-19']);
  await expect(page.locator('button[data-toggle][aria-pressed=false]')).toContainText('Repeats every 2 weeks');
});

test('repeats an archived private task as a separate undated copy in Mine', async ({ context, page }) => {
  const household = fakeHousehold();
  const original = household.add('Book the boiler service', {
    personal: true, notes: 'Ask for a morning slot', due_date: '2026-12-30',
    done_at: now.toISOString(), done_by: people.alice.id, archived_at: now.toISOString(), archived_by: people.alice.id,
  });
  await household.connect(context);
  await open(page);
  await page.getByRole('button', { name: 'History' }).click();
  await page.getByRole('button', { name: 'Repeat Book the boiler service' }).click();
  await expect(page.locator('#history')).toContainText('Book the boiler service');
  await page.getByRole('button', { name: 'Mine' }).click();
  await expect(row(page, 'Book the boiler service')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#tasks')).toContainText('Ask for a morning slot');
  await expect.poll(() => household.tasks.find(task => task.id !== original.id)).toMatchObject({
    owner_id: people.alice.id, due_date: null, due_time: null, repeat_days: null, archived_at: null,
  });
});
import { householdContext } from '../../../hub/tests/mock-household';
