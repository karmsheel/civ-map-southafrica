/**
 * Tiny observable store — the single source of truth the UI components read.
 *
 * Deliberately hand-rolled: the app is small and this keeps the dependency
 * graph at zero runtime packages.
 */

import type { AppState, Listener } from './types.ts';

export class Store {
  private state: AppState;
  private listeners = new Set<Listener>();
  private scheduled = false;

  constructor(initial: AppState) {
    this.state = initial;
  }

  get(): AppState {
    return this.state;
  }

  /** Shallow-merge a patch and notify subscribers on the next microtask. */
  set(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    this.schedule();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      const snapshot = this.state;
      for (const listener of this.listeners) listener(snapshot);
    });
  }
}
