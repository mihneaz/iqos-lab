import { afterEach, describe, expect, test, vi } from 'vitest';
import { READ_COMMANDS } from '../protocol/commands';
import { fromHex } from '../protocol/hex';
import { CHAR } from '../protocol/uuids';
import { IqosSession } from '../device/iqos';
import iluma from '../fixtures/iluma-m0001.json';
import ilumaOne from '../fixtures/iluma-one-m0004.json';
import type { Capture } from './capture';
import { GuardError, createConfirmToken, guardWrite } from './guard';
import { ReplayTransport } from './replay';
import type { LogEntry } from './types';

describe('guard', () => {
  test.each([CHAR.unknownFe27, CHAR.unknown0494, CHAR.battery, CHAR.modelNumber])(
    'blocks writes to %s',
    (uuid) => {
      expect(() => guardWrite(uuid, READ_COMMANDS.R7.build())).toThrow(GuardError);
    },
  );
  test('catalogue reads pass without a token', () => {
    expect(guardWrite(CHAR.scp, READ_COMMANDS.R7.build())).toEqual({ kind: 'read', id: 'R7' });
  });
  const findMy = fromHex('00 C0 45 22 01 1E 00 00 C3');
  test('anything else needs a token', () => {
    expect(() => guardWrite(CHAR.scp, findMy)).toThrow(/unconfirmed/);
  });
  test('token must match the bytes and is single-use', () => {
    expect(() =>
      guardWrite(CHAR.scp, findMy, createConfirmToken(READ_COMMANDS.R7.build(), 'x')),
    ).toThrow(/token is for/);
    const t = createConfirmToken(findMy, 'test');
    expect(guardWrite(CHAR.scp, findMy, t).kind).toBe('write');
    expect(() => guardWrite(CHAR.scp, findMy, t)).toThrow(/already used/);
  });
  test('forged token objects are rejected', () => {
    const forged = { hex: '00 C0 45 22 01 1E 00 00 C3', reason: '', used: false } as never;
    expect(() => guardWrite(CHAR.scp, findMy, forged)).toThrow(GuardError);
  });
});

describe('ReplayTransport', () => {
  afterEach(() => vi.useRealTimers());

  test('reads captured values and refuses the serial', async () => {
    const t = new ReplayTransport(ilumaOne as Capture);
    await t.connect();
    expect(await t.read(CHAR.battery)).toEqual(fromHex('07 00 41 23 3E 0E'));
    await expect(t.read(CHAR.serialNumber)).rejects.toThrow(/blocked/);
  });

  test('replays notifications in order with scaled timing', async () => {
    vi.useFakeTimers();
    const t = new ReplayTransport(iluma as Capture, { speed: 10 });
    await t.connect();
    const got: string[] = [];
    await t.subscribe(CHAR.battery, (v) => got.push(`b${v.length}`));
    await t.subscribe(CHAR.status, (v) => got.push(`s${v.length}`));
    const done = t.play();
    await vi.advanceTimersByTimeAsync(380); // first pair at 3.926 s / 10 ≈ 393 ms
    expect(got).toEqual([]);
    await vi.advanceTimersByTimeAsync(20);
    expect(got).toEqual(['b7', 's9']);
    await vi.advanceTimersByTimeAsync(3000);
    await done;
    expect(got).toHaveLength(13);
  });

  test('writes go through the guard and are logged', async () => {
    const t = new ReplayTransport(ilumaOne as Capture);
    const log: LogEntry[] = [];
    t.onLog((e) => log.push(e));
    await t.connect();
    await t.writeScp(READ_COMMANDS.R5.build());
    await expect(t.writeScp(fromHex('00 C9 44 04 02 FF 00 00 5A'))).rejects.toThrow(GuardError);
    expect(log.filter((e) => e.op === 'write')).toHaveLength(1);
    expect(log.filter((e) => e.op === 'error')).toHaveLength(1);
  });
});

describe('IqosSession over replay', () => {
  test.each([
    [ilumaOne, 'IQOS ILUMA ONE', 65, null],
    [iluma, 'IQOS ILUMA (charger)', 53, 0],
  ] as const)('%#: %s', async (cap, name, pct, holder) => {
    const s = new IqosSession(new ReplayTransport(cap as Capture));
    await s.start();
    expect(s.state.model?.name).toBe(name);
    expect(s.state.battery?.chargerPercent).toBe(pct);
    expect(s.state.battery?.holderPercent).toBe(holder);
    expect(s.state.info?.sensitive.serialNumber).toBeUndefined();
    expect(s.state.errors).toEqual([]);
    await s.stop();
  });
});

describe('M1 session safety', () => {
  /** Wraps a replay transport and records every call. */
  function spy(cap: Capture) {
    const inner = new ReplayTransport(cap);
    const calls = { writeScp: 0, reads: [] as string[], subs: [] as string[] };
    const t = {
      kind: 'webbluetooth' as const,
      connect: () => inner.connect(),
      disconnect: () => inner.disconnect(),
      onLog: inner.onLog.bind(inner),
      read: (c: string) => (calls.reads.push(c), inner.read(c)),
      subscribe: (c: string, cb: (v: Uint8Array) => void) => (
        calls.subs.push(c),
        inner.subscribe(c, cb)
      ),
      writeScp: async () => {
        calls.writeScp++;
      },
    };
    return { t, calls };
  }

  test.each([ilumaOne, iluma])('%#: never writes, never touches SCP or the serial', async (cap) => {
    const { t, calls } = spy(cap as Capture);
    const s = new IqosSession(t);
    await s.start();
    await s.start(); // reconnect path
    await s.stop();
    expect(calls.writeScp).toBe(0);
    expect(calls.reads).not.toContain(CHAR.scp);
    expect(calls.reads).not.toContain(CHAR.serialNumber);
    expect(calls.subs).not.toContain(CHAR.scp);
    expect(new Set(calls.subs)).toEqual(new Set([CHAR.battery, CHAR.status, CHAR.unknown15c3]));
  });

  test('15c32c40 is read and shown raw', async () => {
    const s = new IqosSession(new ReplayTransport(ilumaOne as Capture));
    await s.start();
    expect(Array.from(s.state.unknown15c3 ?? [])).toEqual([0]);
  });
});
