/**
 * Store + geo helpers — unit tests.
 *
 * The store is the single source of truth for the app shell: shallow-merge
 * semantics, microtask-batched notifications and unsubscribe behaviour are
 * load-bearing, so pin them. The projection round-trip keeps every lat/lon on
 * the map honest (and is used by the classifier's real-bundle assertions).
 */

import { describe, expect, it, vi } from 'vitest';
import { Store } from '../src/core/store.ts';
import {
  M_PER_DEG_LAT,
  clamp,
  createProjection,
  distanceM,
  formatLatLon,
  lerp,
  project,
  projectBounds,
  unproject,
} from '../src/core/geo.ts';
import { makeAppState, makeView } from './helpers.ts';

describe('Store', () => {
  it('returns the initial state and shallow-merges patches', () => {
    const initial = makeAppState();
    const store = new Store(initial);
    expect(store.get()).toBe(initial);
    const selected = makeView();
    store.set({ selected });
    expect(store.get().selected).toBe(selected);
    // Untouched keys survive the patch.
    expect(store.get().world).toBe(initial.world);
    expect(store.get().layers).toBe(initial.layers);
  });

  it('notifies subscribers once per microtask batch with the latest state', async () => {
    const store = new Store(makeAppState());
    const seen: string[] = [];
    store.subscribe((state) => seen.push(state.settings.units));
    store.set({ settings: { units: 'metric' } });
    store.set({ settings: { units: 'imperial' } });
    expect(seen).toEqual([]); // not synchronous
    await Promise.resolve();
    expect(seen).toEqual(['imperial']); // one notification, latest state
  });

  it('stops notifying after unsubscribe', async () => {
    const store = new Store(makeAppState());
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.set({ settings: { units: 'imperial' } });
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    store.set({ settings: { units: 'metric' } });
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('supports multiple subscribers and tolerates a listener that unsubscribes mid-notify', async () => {
    const store = new Store(makeAppState());
    const a = vi.fn();
    const b = vi.fn();
    const unsubscribeA = store.subscribe((state) => {
      a(state);
      unsubscribeA();
    });
    store.subscribe(b);
    store.set({ settings: { units: 'imperial' } });
    await Promise.resolve();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });
});

describe('geo projection', () => {
  const projection = createProjection({ lat: -30.3225, lon: 30.7377778 });

  it('projects the centre to the origin and round-trips arbitrary points', () => {
    const origin = project(projection, -30.3225, 30.7377778);
    expect(origin.x).toBeCloseTo(0, 9);
    expect(origin.y).toBeCloseTo(0, 9);
    for (const [lat, lon] of [
      [-30.375, 30.695],
      [-30.275, 30.795],
      [-30.31, 30.75],
    ]) {
      const point = project(projection, lat!, lon!);
      const back = unproject(projection, point.x, point.y);
      expect(back.lat).toBeCloseTo(lat!, 9);
      expect(back.lon).toBeCloseTo(lon!, 9);
    }
  });

  it('grows +x east and +y south', () => {
    const east = project(projection, -30.3225, 30.75);
    const south = project(projection, -30.34, 30.7377778);
    expect(east.x).toBeGreaterThan(0);
    expect(east.y).toBeCloseTo(0, 9);
    expect(south.y).toBeGreaterThan(0);
    expect(south.x).toBeCloseTo(0, 9);
  });

  it('measures a degree of latitude in metres consistently', () => {
    const a = project(projection, -30.3225, 30.7377778);
    const b = project(projection, -30.3225 + 1, 30.7377778);
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(M_PER_DEG_LAT, 3);
  });

  it('projects a geographic bounding box to a positive-size metric rect centred on it', () => {
    const bounds = { minLat: -30.375, minLon: 30.695, maxLat: -30.275, maxLon: 30.795 };
    const projected = projectBounds(bounds);
    expect(projected.widthM).toBeGreaterThan(0);
    expect(projected.heightM).toBeGreaterThan(0);
    expect(projected.center.lat).toBeCloseTo(-30.325, 9);
    expect(projected.center.lon).toBeCloseTo(30.745, 9);
    // ~0.1° lat ≈ 11 km; ~0.1° lon at 30°S ≈ 9.6 km.
    expect(projected.heightM).toBeGreaterThan(10_000);
    expect(projected.widthM).toBeGreaterThan(9_000);
  });

  it('computes equirectangular distance between two points', () => {
    const a = { lat: -30.3225, lon: 30.7377778 };
    const b = { lat: -30.3225, lon: 30.7477778 };
    const expected = (30.7477778 - 30.7377778) * 111_320 * Math.cos((30.3225 * Math.PI) / 180);
    expect(distanceM(a, b)).toBeCloseTo(expected, 3);
    expect(distanceM(a, a)).toBe(0);
  });

  it('clamps and lerps', () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-1, 0, 3)).toBe(0);
    expect(clamp(2, 0, 3)).toBe(2);
    expect(lerp(0, 10, 0.25)).toBe(2.5);
    expect(lerp(0, 10, 0)).toBe(0);
    expect(lerp(0, 10, 1)).toBe(10);
  });

  it('formats lat/lon with hemispheres and fixed digits', () => {
    expect(formatLatLon(-30.3225, 30.7378)).toBe('30.3225°S, 30.7378°E');
    expect(formatLatLon(30.3225, -30.7378)).toBe('30.3225°N, 30.7378°W');
    expect(formatLatLon(-30.3225, 30.7378, 2)).toBe('30.32°S, 30.74°E');
  });
});
