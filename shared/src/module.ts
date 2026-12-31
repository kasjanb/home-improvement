import type { SupabaseClient } from './auth';

/** The signed-in, approved account a module runs under. */
export interface ModuleSession {
  client: SupabaseClient;
  user: string;
  /** False while the shell is showing a cached account offline; `authenticate()` follows once the session is confirmed. */
  authenticated: boolean;
}

export interface MountedModule {
  authenticate(): void;
  /** Changes made offline that haven't synced yet. */
  pending(): number;
  unmount(): void;
}

export interface ModuleImplementation {
  mount(root: HTMLElement, session: ModuleSession): MountedModule;
  /** Offline changes saved on this device for a user, even when the module isn't open. */
  pendingOffline(user: string): number;
  /** Removes the module's offline data for a user when they sign out. */
  forgetOffline(user: string): void;
}

export interface ModuleDefinition {
  /** Route and folder name, e.g. `todo` opens at `#/todo`. */
  id: string;
  name: string;
  eyebrow: string;
  description: string;
  /** SVG path data drawn on a 24×24 grid. */
  icon: string;
  load(): Promise<ModuleImplementation>;
}

export const defineModule = (definition: ModuleDefinition) => definition;
