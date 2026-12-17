/**
 * Sends local snapshots to an ingest endpoint set at build time (VITE_INGEST_URL and
 * VITE_INGEST_TOKEN in .env.local, see .env.example). With either one empty, uploads are off
 * and snapshots stay in the browser. Every stored snapshot that hasn't been
 * acknowledged yet is pending, so readings taken offline, or before a token was set, go out
 * on the next flush (backfill). The server doesn't dedupe: a snapshot is marked sent only
 * after a 200, and only one flush runs at a time.
 */
import type { Snapshot } from './snapshot';

const SENT_KEY = 'iqos.ingest.sent.v1';
/** ~2 KB per snapshot: 50 per request stays far below the 256 KB limit. */
export const BATCH = 50;

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;
const defaultStorage = (): Storage | null =>
  typeof localStorage === 'undefined' ? null : localStorage;

export interface Envelope {
  subject: 'iqos.snapshot';
  entity: string | null;
  captured_at: string;
  data: Snapshot;
}

export const envelope = (s: Snapshot): Envelope => ({
  subject: 'iqos.snapshot',
  entity: s.counters?.serial ?? s.unit?.serial ?? null,
  captured_at: s.at,
  data: s,
});

/** Stable id of a snapshot for the sent list. */
export const snapshotId = (s: Snapshot) => `${s.at}|${s.unit?.serial ?? ''}`;

/** Set at build time from .env.local (not in git). Both end up readable in the built JS. */
const BUILD_URL: string = (import.meta.env.VITE_INGEST_URL ?? '').trim();
const BUILD_TOKEN: string = (import.meta.env.VITE_INGEST_TOKEN ?? '').trim();

/** True when this build was given an endpoint and a token. */
export const uploadsEnabled = Boolean(BUILD_URL && BUILD_TOKEN);

function sentIds(storage: Storage | null): Set<string> {
  try {
    const list = JSON.parse(storage?.getItem(SENT_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(list) ? (list as string[]) : []);
  } catch {
    return new Set();
  }
}

export const pending = (all: Snapshot[], storage = defaultStorage()) => {
  const sent = sentIds(storage);
  return all.filter((s) => !sent.has(snapshotId(s)));
};

export type FlushResult =
  | { status: 'ok'; sent: number }
  | { status: 'off' | 'busy' }
  | { status: 'bad-token' | 'failed'; sent: number; detail: string };

let inFlight = false;

/** Sends every pending snapshot, oldest first, in batches. Stops at the first failure. */
export async function flush(
  all: Snapshot[],
  opts: { storage?: Storage | null; fetchFn?: typeof fetch; url?: string; token?: string } = {},
): Promise<FlushResult> {
  const storage = opts.storage === undefined ? defaultStorage() : opts.storage;
  const fetchFn = opts.fetchFn ?? fetch;
  const url = opts.url ?? BUILD_URL;
  const token = opts.token ?? BUILD_TOKEN;
  if (!url || !token) return { status: 'off' };
  if (inFlight) return { status: 'busy' };
  inFlight = true;
  let sent = 0;
  try {
    const queue = pending(all, storage).sort((a, b) => a.at.localeCompare(b.at));
    for (let i = 0; i < queue.length; i += BATCH) {
      const batch = queue.slice(i, i + BATCH);
      let res: Response;
      try {
        res = await fetchFn(url, {
          method: 'POST',
          mode: 'cors',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(batch.map(envelope)),
        });
      } catch (e) {
        return { status: 'failed', sent, detail: `network error: ${(e as Error).message}` };
      }
      if (res.status === 401) return { status: 'bad-token', sent, detail: 'HTTP 401' };
      if (res.status !== 200) return { status: 'failed', sent, detail: `HTTP ${res.status}` };
      const ids = sentIds(storage);
      for (const s of batch) ids.add(snapshotId(s));
      storage?.setItem(SENT_KEY, JSON.stringify([...ids]));
      sent += batch.length;
    }
    return { status: 'ok', sent };
  } finally {
    inFlight = false;
  }
}
