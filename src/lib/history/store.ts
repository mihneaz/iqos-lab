/** Snapshots in localStorage, oldest first. ~2 KB each, so years of daily reads fit. */
import { SNAPSHOT_VERSION, type Snapshot } from './snapshot';

const KEY = 'iqos.snapshots.v1';
/** Hard cap so a runaway loop can't fill storage; oldest go first. */
export const MAX_SNAPSHOTS = 3000;

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;
const defaultStorage = (): Storage | null =>
  typeof localStorage === 'undefined' ? null : localStorage;

export function loadSnapshots(storage: Storage | null = defaultStorage()): Snapshot[] {
  const text = storage?.getItem(KEY);
  if (!text) return [];
  try {
    const list = JSON.parse(text) as unknown;
    return Array.isArray(list)
      ? (list as Snapshot[]).filter((s) => s && s.v === SNAPSHOT_VERSION)
      : [];
  } catch {
    return [];
  }
}

/** Appends one snapshot. Returns false if storage is unavailable or full. */
export function saveSnapshot(s: Snapshot, storage: Storage | null = defaultStorage()): boolean {
  if (!storage) return false;
  const list = [...loadSnapshots(storage), s].slice(-MAX_SNAPSHOTS);
  try {
    storage.setItem(KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

/** Snapshots whose counters belong to this serial (the holder on two-piece models). */
export const snapshotsForCounterSerial = (list: Snapshot[], serial: string) =>
  list.filter((s) => s.counters?.serial === serial);
