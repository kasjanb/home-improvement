import { devices, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Task } from '../src/model';

type Channel = (table: string) => void;
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
const people = {
  alice: { id: '00000000-0000-4000-8000-000000000001', name: 'Alice Example' },
  bob: { id: '00000000-0000-4000-8000-000000000002', name: 'Bob Builder' },
  outsider: { id: '00000000-0000-4000-8000-000000000003', name: 'Olly Outsider' },
} as const;
type Who = keyof typeof people;
const output = process.env.TODO_SCREENSHOTS;
// 10:00 on New Year's Eve in the test time zone (Europe/London).
const now = new Date('2026-12-31T10:00:00Z');

function fakeHousehold() {
  const tasks: Task[] = [];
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
    tasks, add,
    find: (title: string) => tasks.find(task => task.title === title),
    async connect(context: BrowserContext, who: Who = 'alice') {
      const me = people[who].id;
      const member = who !== 'outsider';
      await context.addInitScript(userId => {
        if (sessionStorage.getItem('mock-session-seeded')) return;
        const expire = Math.floor(Date.now() / 1000) + 3600 * 24 * 365;
        const claims = btoa(JSON.stringify({ exp: expire, sub: userId, role: 'authenticated' }));
        localStorage.setItem('todo-auth', JSON.stringify({
          access_token: `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${claims}.stub`,
          token_type: 'bearer', refresh_token: 'stub', expires_at: expire, expires_in: 3600,
          user: { id: userId, app_metadata: {}, user_metadata: {}, aud: 'authenticated' },
        }));
        sessionStorage.setItem('mock-session-seeded', 'true');
      }, me);

      await context.routeWebSocket('wss://todo-test.invalid/**', socket => {
        let channel: Channel | undefined;
        socket.onClose(() => { if (channel) channels.delete(channel); });
        socket.onMessage(message => {
          const [joinRef, ref, topic, event, payload] = JSON.parse(String(message));
          const send = (event: string, payload: object, replyRef: string | null = ref) => {
            socket.send(JSON.stringify([joinRef, replyRef, topic, event, payload]));
          };
          if (event === 'phx_join') {
            const bindings = payload.config.postgres_changes.map((binding: object, index: number) => ({ ...binding, id: index + 1 }));
            channel = table => {
              const ids = bindings.filter((binding: { table: string }) => binding.table === table).map((binding: { id: number }) => binding.id);
              send('postgres_changes', { ids, data: { schema: 'public', table, type: 'UPDATE', columns: [], record: {} } }, null);
            };
            if (member) channels.add(channel);
            send('phx_reply', { status: 'ok', response: { postgres_changes: bindings } });
          } else if (event === 'heartbeat' || event === 'phx_leave') {
            send('phx_reply', { status: 'ok', response: {} });
          }
        });
      });

      await context.route('https://todo-test.invalid/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const reply = (json: unknown, status = 200) => route.fulfill({ json, status, headers });
        if (request.method() === 'OPTIONS' || url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers });
        const rpc = url.pathname.split('/').pop();
        if (rpc === 'todo_snapshot') {
          if (!member) return reply({ member: false, me, tasks: [], history: [], people: [] });
          return reply({
            member: true, me,
            tasks: tasks.filter(task => !task.archived_at && visible(task, me)),
            history: tasks.filter(task => task.archived_at && visible(task, me)).sort((a, b) => b.archived_at!.localeCompare(a.archived_at!)),
            people: [people.alice, people.bob],
          });
        }
        if (!member) return reply({ code: '42501', message: 'Household access is required' }, 403);
        const payload = request.postDataJSON();
        const task = tasks.find(task => task.id === payload.p_task && visible(task, me));
        const stamp = new Date().toISOString();
        if (rpc === 'todo_save_task') {
          const details = { title: payload.p_title, owner_id: payload.p_personal ? me : null, due_date: payload.p_due_date, due_time: payload.p_due_time ? `${payload.p_due_time}:00` : null };
          if (!payload.p_task) return reply(add('', { who, ...details }).id);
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
          else if (!task.done_at) Object.assign(task, { done_at: payload.p_at, done_by: me });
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

async function open(page: Page, url = './') {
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
    await Promise.all([open(page), open(phone, baseURL!)]);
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
});

test('installs at the Pages subpath and keeps offline ticks with their tap time', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Defrost the freezer');
  household.add('Descale the kettle');
  await household.connect(context);
  await open(page);
  const installation = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const manifest = await fetch(document.querySelector<HTMLLinkElement>('link[rel=manifest]')!.href).then(response => response.json());
    return { scope: registration.scope, display: manifest.display, name: manifest.name, icons: manifest.icons.length };
  });
  expect(installation).toEqual({ scope: 'http://localhost:4174/home-improvement/todo/', display: 'standalone', name: 'To Do', icons: 2 });
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await expect(page.getByText(/Offline/)).toBeVisible();
  await row(page, 'Defrost the freezer').click();
  await expect(page.getByText(/1 pending/)).toBeVisible();
  await page.reload();
  await expect(row(page, 'Defrost the freezer')).toHaveAttribute('aria-pressed', 'true');
  await expect(row(page, 'Defrost the freezer')).toContainText('Done 10:00 · you');
  await expect(page.getByRole('button', { name: 'Add task' })).toBeDisabled();
  await context.setOffline(false);
  await expect.poll(() => household.find('Defrost the freezer')?.done_at).toBe(now.toISOString());

  await context.setOffline(true);
  await row(page, 'Descale the kettle').click();
  household.tasks.splice(household.tasks.indexOf(household.find('Descale the kettle')!), 1);
  await context.setOffline(false);
  await expect(page.getByText(/offline ticks weren’t saved/)).toBeVisible();
  await expect(row(page, 'Descale the kettle')).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('todo:last-account'))).toBeNull();
});

test('does not open the lists for an unapproved Google account', async ({ context, page }) => {
  const household = fakeHousehold();
  household.add('Private household task');
  await household.connect(context, 'outsider');
  await page.goto('./');
  await expect(page.getByText(/hasn’t been approved for the household to-do lists/)).toBeVisible();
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
  await page.getByText('Display settings', { exact: true }).click();
  const menu = page.getByRole('combobox', { name: 'Theme', exact: true });
  const root = page.locator('html');
  await expect(menu).toHaveValue('system');
  await expect(root).toHaveAttribute('data-theme', 'dark');

  for (const theme of ['light', 'dark']) {
    await menu.selectOption(theme);
    await expect(root).toHaveAttribute('data-theme', theme);
    await page.getByText('Display settings', { exact: true }).click();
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
    await page.getByText('Display settings', { exact: true }).click();
  }

  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await page.getByText('Display settings', { exact: true }).click();
  await menu.selectOption('system');
  await expect(root).toHaveAttribute('data-theme', 'light');
});

test('offers browser full screen on Android and only the install hint on iPhone', async ({ page, browser, baseURL }) => {
  await page.goto('./');
  await page.getByText('Display settings', { exact: true }).click();
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
  await page.getByRole('button', { name: 'Exit full screen' }).click();
  await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);

  const iphone = await browser.newContext(devices['iPhone 13']);
  try {
    const phone = await iphone.newPage();
    await phone.goto(baseURL!);
    await phone.getByText('Display settings', { exact: true }).click();
    await expect(phone.getByRole('button', { name: 'Full screen', exact: true })).toBeHidden();
    await expect(phone.getByText('Share → Add to Home Screen')).toBeVisible();
  } finally {
    await iphone.close();
  }
});
