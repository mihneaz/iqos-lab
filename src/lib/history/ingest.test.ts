import { describe, expect, it, vi } from 'vitest';
import { buildSnapshot } from './snapshot';
import { BATCH, flush, pending } from './ingest';

const URL = 'https://ingest.example.test/v1/payloads';

const mem = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
};
const snap = (i: number) => ({
  ...buildSnapshot({
    at: new Date(Date.UTC(2026, 11, 1) + i * 60000),
    transport: 'ble' as const,
    model: 'M0001',
    results: new Map(),
  }),
  unit: { serial: 'C' },
  counters: { serial: 'H', sticks: i, heatCounts: 0, usageSeconds: 0 },
});

describe('ingest flush', () => {
  it('does nothing without an endpoint or a token', async () => {
    const fetchFn = vi.fn();
    for (const [url, token] of [
      [URL, ''],
      ['', 't0k'],
    ])
      expect(await flush([snap(1)], { storage: mem(), fetchFn, url, token })).toEqual({
        status: 'off',
      });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('sends envelopes in batches, marks them sent, and skips them next time', async () => {
    const storage = mem();
    const all = Array.from({ length: BATCH + 3 }, (_, i) => snap(i));
    const fetchFn = vi.fn(async () => new Response('[]', { status: 200 }));
    expect(await flush(all, { storage, fetchFn, url: URL, token: 't0k' })).toEqual({
      status: 'ok',
      sent: BATCH + 3,
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(URL);
    expect(init.headers).toMatchObject({ Authorization: 'Bearer t0k' });
    const body = JSON.parse(init.body as string);
    expect(body[0]).toMatchObject({
      subject: 'iqos.snapshot',
      entity: 'H',
      captured_at: all[0]!.at,
    });
    expect(body[0].data.counters.sticks).toBe(0);
    expect(pending(all, storage)).toHaveLength(0);
    expect(await flush(all, { storage, fetchFn, url: URL, token: 't0k' })).toEqual({
      status: 'ok',
      sent: 0,
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('keeps snapshots pending on 401 and on network errors', async () => {
    const storage = mem();
    const all = [snap(1)];
    const r401 = await flush(all, {
      storage,
      url: URL,
      token: 'bad',
      fetchFn: async () => new Response('', { status: 401 }),
    });
    expect(r401.status).toBe('bad-token');
    const rNet = await flush(all, {
      storage,
      url: URL,
      token: 'bad',
      fetchFn: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    expect(rNet.status).toBe('failed');
    expect(pending(all, storage)).toHaveLength(1);
  });
});
