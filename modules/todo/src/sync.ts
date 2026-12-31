import type { RealtimeChannel, SupabaseClient } from '@home-improvement/shared/auth';
import { backend, TodoError } from './backend';
import type { Snapshot, Task } from './model';

type Toggle = { task: string; done: boolean; at: string };
type Cache = { snapshot: Snapshot; toggles: Toggle[] };
const accountKey = 'todo:last-account';
const cacheKey = (user: string) => `todo:lists:${user}`;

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
    const raw = localStorage.getItem(cacheKey(user));
    const toggles = raw ? (JSON.parse(raw) as Partial<Cache>).toggles : undefined;
    return Array.isArray(toggles) ? toggles.length : 0;
  } catch (error) {
    console.error('Reading offline to-do changes failed', error);
    return 0;
  }
}

export function forgetOffline(user: string) {
  try {
    localStorage.removeItem(cacheKey(user));
    if (localStorage.getItem(accountKey) === user) localStorage.removeItem(accountKey);
  } catch (error) {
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
  private channel?: RealtimeChannel;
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
      const raw = localStorage.getItem(cacheKey(user));
      if (raw) {
        const { snapshot, toggles } = JSON.parse(raw) as Cache;
        if (snapshot?.member && Array.isArray(snapshot.tasks) && Array.isArray(toggles)) {
          this.snapshot = snapshot;
          for (const toggle of toggles) this.queue.set(toggle.task, toggle);
        }
      }
    } catch (error) {
      this.notice('Couldn’t open the saved lists on this device.');
      console.error('Reading offline to-do lists failed', error);
    }
  }

  get pending() { return this.queue.size; }

  get tasks(): Task[] {
    return (this.snapshot?.tasks ?? []).map(task => {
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
    if (!this.channel) {
      this.channel = this.client.channel(`todo-${this.user}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'todo_tasks' }, () => void this.refresh())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'todo_household' }, () => void this.refresh())
        .subscribe(status => {
          if (this.closed) return;
          this.live = status === 'SUBSCRIBED' && navigator.onLine;
          this.changed();
          void this.refresh();
        });
    }
    void this.refresh();
  }

  private online = () => { void this.refresh(); };
  private offline = () => {
    this.live = false;
    this.ready = false;
    this.problem = 'Offline · ticks sync when you reconnect';
    this.changed();
  };
  private visible = () => {
    if (document.visibilityState === 'visible') void this.refresh();
  };

  private persist(): boolean {
    if (!this.snapshot?.member) return false;
    try {
      const state: Cache = { snapshot: this.snapshot, toggles: [...this.queue.values()] };
      localStorage.setItem(cacheKey(this.user), JSON.stringify(state));
      localStorage.setItem(accountKey, this.user);
      return true;
    } catch (error) {
      this.notice('This browser couldn’t save your lists for offline use.');
      console.error('Saving offline to-do data failed', error);
      return false;
    }
  }

  private clearCache() {
    try {
      localStorage.removeItem(cacheKey(this.user));
      if (localStorage.getItem(accountKey) === this.user) localStorage.removeItem(accountKey);
    } catch (error) {
      this.notice('Couldn’t clear saved to-do data from this device.');
      console.error('Clearing offline to-do data failed', error);
    }
  }

  toggle(task: Task) {
    if (this.closed || !this.snapshot?.member || !this.snapshot.tasks.some(entry => entry.id === task.id)) return;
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
        this.queue.clear();
        this.clearCache();
        this.changed();
        return;
      }
      let discarded = false;
      for (const [id] of this.queue) {
        if (!snapshot.tasks.some(task => task.id === id)) {
          this.queue.delete(id);
          discarded = true;
        }
      }
      if (discarded) this.notice('Some offline ticks weren’t saved because those tasks were archived or deleted.');
      this.persist();
      this.changed();
      while (!this.closed && navigator.onLine && this.queue.size) {
        const next = this.queue.values().next().value;
        if (!next) break;
        try {
          await this.api.setDone(next.task, next.done, next.at);
          if (this.closed) return;
          this.snapshot = {
            ...snapshot,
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
        this.queue.clear();
        this.clearCache();
        this.problem = 'Your session couldn’t open the lists. Retry or sign in again.';
      } else if (error instanceof TodoError && error.code === 'PGRST202') {
        this.problem = 'To Do isn’t set up in the database yet. Ask the owner to run the To Do database update.';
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
    if (this.channel) void this.client.removeChannel(this.channel);
    if (clear) this.clearCache();
  }
}
