import type { RealtimeChannel, SupabaseClient } from '@home-improvement/shared/auth';
import { backend, TodoError } from './backend';
import type { Snapshot, Task, TaskDetails } from './model';

type Toggle = { task: string; done: boolean; at: string };
type Cache = { snapshot: Snapshot; toggles: Toggle[] };
type Addition = { id: string; at: string; details: TaskDetails };
const accountKey = 'todo:last-account';
// Unscoped caches and snapshots predate multi-household access and belong to Our home.
const ourHome = '00000000-0000-4000-8000-000000000001';
const householdKey = (user: string) => `todo:household:${user}`;
const cachedHousehold = (user: string) => localStorage.getItem(householdKey(user)) ?? ourHome;
const legacyCacheKey = (user: string) => `todo:lists:${user}`;
const cacheKey = (user: string, household: string) => `${legacyCacheKey(user)}:${household}`;
const legacyAddPrefix = (user: string) => `todo:add:${user}:`;
const addPrefix = (user: string, household: string) => `${legacyAddPrefix(user)}${household}:`;
const addKey = (user: string, household: string, id: string) => `${addPrefix(user, household)}${id}`;
function additionKeys(user: string, household: string) {
  const legacy = legacyAddPrefix(user);
  const scoped = addPrefix(user, household);
  return Object.keys(localStorage).filter(key =>
    key.startsWith(scoped) || (household === ourHome && key.startsWith(legacy) && !key.slice(legacy.length).includes(':')));
}
const readCache = (user: string, household: string) => localStorage.getItem(cacheKey(user, household))
  ?? (household === ourHome ? localStorage.getItem(legacyCacheKey(user)) : null);

export function cachedAccount() {
  try {
    return localStorage.getItem(accountKey);
  } catch (error) {
    console.error('Reading the offline to-do account failed', error);
    return null;
  }
}

export function pendingOffline(user: string) {
  try {
    const household = cachedHousehold(user);
    const raw = readCache(user, household);
    const toggles = raw ? (JSON.parse(raw) as Partial<Cache>).toggles : undefined;
    return additionKeys(user, household).length + (Array.isArray(toggles) ? toggles.length : 0);
  } catch (error) {
    console.error('Reading offline to-do changes failed', error);
    return 0;
  }
}

export function forgetOffline(user: string, notice?: (message: string) => void) {
  try {
    localStorage.removeItem(householdKey(user));
    localStorage.removeItem(legacyCacheKey(user));
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(`${legacyCacheKey(user)}:`) || key.startsWith(legacyAddPrefix(user))) localStorage.removeItem(key);
    }
    if (localStorage.getItem(accountKey) === user) localStorage.removeItem(accountKey);
  } catch (error) {
    notice?.('Couldn’t clear saved to-do data from this device.');
    console.error('Clearing offline to-do data failed', error);
  }
}

export class TodoSync {
  readonly api;
  snapshot: Snapshot | null = null;
  ready = false;
  live = false;
  problem = '';
  private readonly queue = new Map<string, Toggle>();
  private readonly additions = new Map<string, Addition>();
  private household = ourHome;
  private channel?: RealtimeChannel;
  private channelHousehold?: string;
  private closed = false;
  private run?: Promise<void>;
  private dirty = false;
  private timer?: number;

  constructor(
    private readonly client: SupabaseClient,
    readonly user: string,
    private authenticated: boolean,
    private readonly changed: () => void,
    private readonly notice: (message: string) => void,
  ) {
    this.api = backend(client);
    try {
      this.household = cachedHousehold(user);
      const raw = readCache(user, this.household);
      if (raw) {
        const { snapshot, toggles } = JSON.parse(raw) as Cache;
        if (snapshot?.member && Array.isArray(snapshot.tasks) && Array.isArray(toggles)) {
          this.snapshot = snapshot;
          for (const toggle of toggles) this.queue.set(toggle.task, toggle);
          for (const key of additionKeys(user, this.household)) {
            const value = localStorage.getItem(key);
            if (!value) continue;
            const addition = JSON.parse(value) as Addition;
            this.additions.set(addition.id, addition);
          }
        }
      }
    } catch (error) {
      this.notice('Couldn’t open the saved lists on this device.');
      console.error('Reading offline to-do lists failed', error);
    }
  }

  get pending() { return this.queue.size + this.additions.size; }

  get tasks(): Task[] {
    const tasks = [...this.snapshot?.tasks ?? []];
    for (const { id, at, details } of this.additions.values()) {
      if (tasks.some(task => task.id === id) || this.snapshot?.history.some(task => task.id === id)) continue;
      tasks.push({
        id, owner_id: details.personal ? this.user : null, title: details.title, notes: details.notes,
        due_date: details.dueDate, due_time: details.dueTime, repeat_days: details.repeatDays,
        created_by: this.user, created_at: at, done_at: null, done_by: null, archived_at: null, archived_by: null,
      });
    }
    return tasks.map(task => {
      const toggle = this.queue.get(task.id);
      if (!toggle || toggle.done === !!task.done_at) return task;
      return toggle.done ? { ...task, done_at: toggle.at, done_by: this.user } : { ...task, done_at: null, done_by: null };
    });
  }

  start() {
    window.addEventListener('online', this.online);
    window.addEventListener('offline', this.offline);
    document.addEventListener('visibilitychange', this.visible);
    if (this.authenticated) this.authenticate();
    else void this.refresh();
  }

  authenticate() {
    if (this.closed) return;
    this.authenticated = true;
    void this.refresh();
  }

  private subscribe(household?: string) {
    if (this.channel && this.channelHousehold === household) return;
    this.unsubscribe();
    const task = { schema: 'public', table: 'todo_tasks' };
    const revision = { schema: 'public', table: 'todo_household' };
    const channel = this.client.channel(`todo-${this.user}-${household ?? 'legacy'}`);
    const refresh = () => {
      // Don't immediately replay a failed write because its own Realtime event arrived.
      if (this.channel === channel && this.ready) void this.refresh();
    };
    if (household) {
      const filter = `household_id=eq.${household}`;
      channel.on('postgres_changes', { ...task, event: 'INSERT', filter }, refresh)
        .on('postgres_changes', { ...task, event: 'UPDATE', filter }, refresh)
        // Supabase can't filter DELETEs; these carry only the task's UUID.
        .on('postgres_changes', { ...task, event: 'DELETE' }, refresh)
        .on('postgres_changes', { ...revision, event: 'UPDATE', filter }, refresh);
    } else {
      // Pages can deploy before the database migration adds household_id.
      channel.on('postgres_changes', { ...task, event: '*' }, refresh)
        .on('postgres_changes', { ...revision, event: '*' }, refresh);
    }
    this.channel = channel;
    this.channelHousehold = household;
    channel.subscribe(status => {
      if (this.closed || this.channel !== channel) return;
      this.live = status === 'SUBSCRIBED' && navigator.onLine;
      this.changed();
      refresh();
    });
  }

  private unsubscribe() {
    const channel = this.channel;
    this.channel = undefined;
    this.live = false;
    if (channel) void this.client.removeChannel(channel);
  }

  private online = () => { void this.refresh(); };
  private offline = () => {
    this.live = false;
    this.ready = false;
    this.problem = 'Offline · changes sync when you reconnect';
    this.changed();
  };
  private visible = () => {
    if (document.visibilityState === 'visible') void this.refresh();
  };

  private persist(): boolean {
    if (!this.snapshot?.member) return false;
    try {
      const state: Cache = { snapshot: this.snapshot, toggles: [...this.queue.values()] };
      localStorage.setItem(cacheKey(this.user, this.household), JSON.stringify(state));
      localStorage.setItem(householdKey(this.user), this.household);
      localStorage.setItem(accountKey, this.user);
      if (this.household === ourHome) localStorage.removeItem(legacyCacheKey(this.user));
      return true;
    } catch (error) {
      this.notice('This browser couldn’t save your lists for offline use.');
      console.error('Saving offline to-do data failed', error);
      return false;
    }
  }

  queuedAddition(id: string) { return this.additions.has(id); }

  add(details: TaskDetails): boolean {
    if (this.closed || !this.snapshot?.member) {
      this.notice('Open your lists before adding a task.');
      return false;
    }
    const addition = { id: crypto.randomUUID(), at: new Date().toISOString(), details };
    try {
      localStorage.setItem(addKey(this.user, this.household, addition.id), JSON.stringify(addition));
    } catch (error) {
      this.notice('The task wasn’t added because it couldn’t be saved on this device.');
      console.error('Queuing a to-do task failed', error);
      return false;
    }
    this.additions.set(addition.id, addition);
    this.changed();
    void this.refresh();
    return true;
  }

  toggle(task: Task) {
    if (this.closed || !this.snapshot?.member || !this.tasks.some(entry => entry.id === task.id)) return;
    const previous = this.queue.get(task.id);
    this.queue.set(task.id, { task: task.id, done: !task.done_at, at: new Date().toISOString() });
    if (!this.persist()) {
      if (previous) this.queue.set(task.id, previous);
      else this.queue.delete(task.id);
      this.notice('The task wasn’t changed because it couldn’t be saved on this device.');
    }
    this.changed();
    if (this.queue.has(task.id)) void this.refresh();
  }

  refresh(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.dirty = true;
    if (!this.run) {
      this.run = this.drain().finally(() => {
        this.run = undefined;
        if (this.closed) return;
        if (this.dirty && this.ready) void this.refresh();
        else this.schedule();
      });
    }
    return this.run;
  }

  private async drain() {
    do {
      await this.reconcile();
    } while (this.dirty && this.ready && !this.closed);
  }

  private schedule() {
    window.clearTimeout(this.timer);
    if (!this.authenticated || !navigator.onLine || this.snapshot?.member === false) return;
    this.timer = window.setTimeout(() => { void this.refresh(); }, this.ready && this.live ? 45_000 : 6_000);
  }

  private async reconcile() {
    this.dirty = false;
    if (!navigator.onLine) { this.offline(); return; }
    if (!this.authenticated) {
      this.ready = false;
      this.problem = 'Waiting for sign-in · showing your saved lists';
      this.changed();
      return;
    }
    try {
      const snapshot = await this.api.snapshot();
      if (this.closed) return;
      if (!navigator.onLine) { this.offline(); return; }
      this.ready = true;
      this.problem = '';
      this.snapshot = snapshot;
      if (!snapshot.member) {
        this.unsubscribe();
        this.queue.clear();
        this.additions.clear();
        forgetOffline(this.user, this.notice);
        this.changed();
        return;
      }
      const household = snapshot.household_id ?? ourHome;
      if (household !== this.household) {
        if (this.pending) this.notice('Offline changes from your previous household weren’t synced.');
        this.queue.clear();
        this.additions.clear();
        forgetOffline(this.user, this.notice);
        this.household = household;
      }
      this.subscribe(snapshot.household_id);
      let discarded = false;
      for (const [id] of this.queue) {
        if (!this.additions.has(id) && !snapshot.tasks.some(task => task.id === id)) {
          this.queue.delete(id);
          discarded = true;
        }
      }
      if (discarded) this.notice('Some offline ticks weren’t saved because those tasks were archived or deleted.');
      this.persist();
      this.changed();
      for (const next of this.additions.values()) {
        if (this.closed || !navigator.onLine) return;
        const task = await this.api.create(next.id, next.at, next.details);
        if (this.closed) return;
        if (task && !this.snapshot.tasks.some(entry => entry.id === task.id)) this.snapshot.tasks.push(task);
        // Save the acknowledged row before removing the receipt needed to replay the add.
        if (!this.persist()) throw new Error('Could not cache the synced task');
        localStorage.removeItem(addKey(this.user, this.household, next.id));
        if (this.household === ourHome) localStorage.removeItem(`${legacyAddPrefix(this.user)}${next.id}`);
        this.additions.delete(next.id);
        this.dirty = true;
        this.changed();
      }
      while (!this.closed && navigator.onLine && this.queue.size) {
        const next = this.queue.values().next().value;
        if (!next) break;
        try {
          await this.api.setDone(next.task, next.done, next.at);
          if (this.closed) return;
          this.snapshot = {
            ...this.snapshot,
            tasks: (this.snapshot ?? snapshot).tasks.map(task => task.id !== next.task || next.done === !!task.done_at ? task
              : next.done ? { ...task, done_at: next.at, done_by: this.user } : { ...task, done_at: null, done_by: null }),
          };
        } catch (error) {
          if (this.closed) return;
          if (!(error instanceof TodoError) || !['TD001', 'TD002'].includes(error.code)) throw error;
          this.notice('An offline tick wasn’t saved because that task was archived or deleted.');
        }
        // A second tap may have replaced this intention while the request was in flight.
        if (this.queue.get(next.task) === next) this.queue.delete(next.task);
        this.persist();
        this.dirty = true;
        this.changed();
      }
    } catch (error) {
      if (this.closed) return;
      this.ready = false;
      if (!navigator.onLine) { this.offline(); return; }
      if (error instanceof TodoError && (error.code === '42501' || error.code === 'PGRST301')) {
        this.snapshot = null;
        this.problem = 'Your session couldn’t open the lists. Retry or sign in again.';
      } else if (error instanceof TodoError && error.code === 'PGRST202') {
        this.problem = 'Waiting for the To Do database update · changes stay on this device';
      } else {
        this.problem = this.snapshot ? 'Sync paused · showing your saved lists' : 'Couldn’t connect to your lists.';
      }
      console.error('Synchronizing to-do lists failed', error);
      this.changed();
    }
  }

  dispose(clear: boolean) {
    this.closed = true;
    window.clearTimeout(this.timer);
    window.removeEventListener('online', this.online);
    window.removeEventListener('offline', this.offline);
    document.removeEventListener('visibilitychange', this.visible);
    this.unsubscribe();
    if (clear) forgetOffline(this.user, this.notice);
  }
}
