import type { Snapshot } from './snapshot';

export interface SnapshotRow {
  at: string;
  transport: Snapshot['transport'];
  /** Lifetime totals, when the model's counters are decoded. */
  sticks?: number;
  puffs?: number;
  /** Change since the previous (older) snapshot of the same counters. */
  delta?: { sticks: number; puffs?: number; usageSeconds: number };
}

/** Snapshots of one device: same C0 serial, or the same counters (holder) serial. */
export const deviceSnapshots = (
  all: Snapshot[],
  unitSerial: string | null,
  counterSerial: string | null,
) =>
  all.filter(
    (s) =>
      (unitSerial !== null && s.unit?.serial === unitSerial) ||
      (counterSerial !== null && s.counters?.serial === counterSerial),
  );

/**
 * One row per snapshot, newest first, each with the change since the previous snapshot that has
 * counters for the same unit. A drop in sticks (reset, other holder) gives no change.
 */
export function snapshotRows(list: Snapshot[]): SnapshotRow[] {
  const sorted = [...list].sort((a, b) => a.at.localeCompare(b.at));
  const prevBySerial = new Map<string, NonNullable<Snapshot['counters']>>();
  const rows = sorted.map((s): SnapshotRow => {
    const c = s.counters;
    const row: SnapshotRow = { at: s.at, transport: s.transport };
    if (!c) return row;
    row.sticks = c.sticks;
    if (c.puffs !== undefined) row.puffs = c.puffs;
    const key = c.serial ?? '';
    const prev = prevBySerial.get(key);
    if (prev && c.sticks >= prev.sticks)
      row.delta = {
        sticks: c.sticks - prev.sticks,
        usageSeconds: Math.max(0, c.usageSeconds - prev.usageSeconds),
        ...(c.puffs !== undefined && prev.puffs !== undefined && c.puffs >= prev.puffs
          ? { puffs: c.puffs - prev.puffs }
          : {}),
      };
    prevBySerial.set(key, c);
    return row;
  });
  return rows.reverse();
}
