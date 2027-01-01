import type { RealtimeChannel, SupabaseClient } from '@home-improvement/shared/auth';
import { backend, ShopError } from './backend';
import type { Item, Snapshot } from './model';

type Toggle = { trip: string; item: string; checked: boolean };
type Cache = { snapshot: Snapshot; toggles: Toggle[] };
const accountKey = 'shopping-list-pal:last-account';
const cacheKey = (user: string) => `shopping-list-pal:list:${user}`;

export function cachedAccount() {
  try {
    return localStorage.getItem(accountKey);
  } catch (error) {
    console.error('Reading offline shopping account failed', error);
    return null;
  }
}

export function pendingOffline(user: string) {
  try {
    const raw = localStorage.getItem(cacheKey(user));
    const toggles = raw ? (JSON.parse(raw) as Partial<Cache>).toggles : undefined;
    return Array.isArray(toggles) ? toggles.length : 0;
  } catch (error) {
    console.error('Reading offline shopping changes failed', error);
    return 0;
  }
}

export function forgetOffline(user: string) {
  try {
    localStorage.removeItem(cacheKey(user));
    if (localStorage.getItem(accountKey) === user) localStorage.removeItem(accountKey);
  } catch (error) {
    console.error('Clearing offline shopping data failed', error);
  }
}

export class ShopSync {
  readonly api;
  snapshot: Snapshot | null = null;
  ready = false;
  live = false;
  problem = '';
  /** Increases after every successful server snapshot, so related views know to reload. */
  version = 0;
  private readonly queue = new Map<string, Toggle>();
  private channel?: RealtimeChannel;
  private realtimeHousehold?: string;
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
        if (snapshot?.member && Array.isArray(snapshot.items) && Array.isArray(toggles)) {
          this.snapshot = snapshot;
          for (const toggle of toggles) this.queue.set(toggle.item, toggle);
        }
      }
    } catch (error) {
      this.notice('Couldn’t open the saved list on this device.');
      console.error('Reading offline shopping list failed', error);
    }
  }

  get pending() { return this.queue.size; }

  get items() {
    return (this.snapshot?.items ?? []).map(item => {
      const toggle = this.queue.get(item.id);
      return toggle?.trip === item.trip_id ? { ...item, checked: toggle.checked } : item;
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
    if (household === this.realtimeHousehold) return;
    const previous = this.channel;
    this.channel = undefined;
    this.realtimeHousehold = household;
    this.live = false;
    if (previous) void this.client.removeChannel(previous);
    if (!household) return;

    const filter = `household_id=eq.${household}`;
    const channel = this.client.channel(`shopping-${this.user}-${household}`);
    this.channel = channel;
    const refresh = () => { if (this.channel === channel) void this.refresh(); };
    channel
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shopping_items', filter }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shopping_trips', filter }, refresh)
      .subscribe(status => {
        if (this.channel !== channel) return;
        this.live = status === 'SUBSCRIBED' && navigator.onLine;
        this.changed();
        void this.refresh();
      });
  }

  private online = () => { void this.refresh(); };
  private offline = () => {
    this.live = false;
    this.ready = false;
    this.problem = 'Offline · saved checkmarks sync when you reconnect';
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
      this.notice('This browser couldn’t save offline shopping data.');
      console.error('Saving offline shopping data failed', error);
      return false;
    }
  }

  private clearCache() {
    try {
      localStorage.removeItem(cacheKey(this.user));
      if (localStorage.getItem(accountKey) === this.user) localStorage.removeItem(accountKey);
    } catch (error) {
      this.notice('Couldn’t clear saved shopping data from this device.');
      console.error('Clearing offline shopping data failed', error);
    }
  }

  toggle(item: Item) {
    if (this.closed || !this.snapshot?.member || item.trip_id !== this.snapshot.tripId) return;
    const previous = this.queue.get(item.id);
    this.queue.set(item.id, { trip: item.trip_id, item: item.id, checked: !item.checked });
    if (!this.persist()) {
      if (previous) this.queue.set(item.id, previous);
      else this.queue.delete(item.id);
      this.notice('Checkmark wasn’t changed because it couldn’t be saved on this device.');
    }
    this.changed();
    if (this.queue.has(item.id)) void this.refresh();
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
      this.problem = 'Waiting for sign-in · showing your saved list';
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
      this.version++;
      this.subscribe(snapshot.member ? snapshot.householdId ?? undefined : undefined);
      if (!snapshot.member) {
        this.queue.clear();
        this.clearCache();
        this.changed();
        return;
      }
      let discarded = false;
      for (const [id, toggle] of this.queue) {
        if (toggle.trip !== snapshot.tripId || !snapshot.items.some(item => item.id === id)) {
          this.queue.delete(id);
          discarded = true;
        }
      }
      if (discarded) this.notice('Some pending checkmarks were not saved because the trip or item is no longer active.');
      this.persist();
      this.changed();
      while (!this.closed && navigator.onLine && this.queue.size) {
        const next = this.queue.values().next().value;
        if (!next) break;
        try {
          await this.api.check(next.trip, next.item, next.checked);
          if (this.closed) return;
          this.snapshot = { ...snapshot, items: this.snapshot.items.map(item => item.id === next.item ? { ...item, checked: next.checked } : item) };
        } catch (error) {
          if (this.closed) return;
          if (!(error instanceof ShopError) || !['SL001', 'SL003'].includes(error.code)) throw error;
          this.notice('A pending checkmark was not saved because the trip or item is no longer active.');
        }
        // A second tap may have replaced this intention while the request was in flight.
        if (this.queue.get(next.item) === next) this.queue.delete(next.item);
        this.persist();
        this.dirty = true;
        this.changed();
      }
    } catch (error) {
      if (this.closed) return;
      this.ready = false;
      if (!navigator.onLine) { this.offline(); return; }
      if (error instanceof ShopError && (error.code === '42501' || error.code === 'PGRST301')) {
        this.subscribe();
        this.snapshot = null;
        this.queue.clear();
        this.clearCache();
        this.problem = 'Your session couldn’t access the list. Retry or sign in again.';
      } else {
        this.problem = this.snapshot ? 'Sync paused · showing your saved list' : 'Couldn’t connect to the shopping list.';
      }
      console.error('Synchronizing shopping list failed', error);
      this.changed();
    }
  }

  dispose(clear: boolean) {
    this.closed = true;
    window.clearTimeout(this.timer);
    window.removeEventListener('online', this.online);
    window.removeEventListener('offline', this.offline);
    document.removeEventListener('visibilitychange', this.visible);
    this.subscribe();
    if (clear) this.clearCache();
  }
}
