import { afterEach, describe, expect, test, vi } from 'vitest';
import { READ_COMMANDS, type Command } from '../protocol/commands';
import { buildFrame } from '../protocol/frame';
import { toHex } from '../protocol/hex';
import { CHAR } from '../protocol/uuids';
import type { Transport } from '../transport/types';
import { summarize } from './decode';
import { ScpCancelled, ScpClient, ScpDeviceError, ScpTimeout } from './scp';

/** Fake transport: records calls, lets the test push SCP notifications. */
function fake() {
  let scpCb: ((v: Uint8Array) => void) | undefined;
  const calls = { writes: [] as string[], subs: [] as string[] };
  const t: Transport = {
    kind: 'webbluetooth',
    connect: async () => ({ name: null, id: 'x', characteristics: [] }),
    disconnect: async () => {},
    read: async () => new Uint8Array(),
    onLog: () => () => {},
    subscribe: async (c, cb) => {
      calls.subs.push(c);
      if (c === CHAR.scp) scpCb = cb;
      return () => {};
    },
    writeScp: async (b) => {
      calls.writes.push(toHex(b));
    },
  };
  return { t, calls, push: (b: Uint8Array) => scpCb?.(b) };
}

/** Synthetic R7 response: header 00 C0 88 21, u16le at bytes 5..6. */
const r7Response = (mv: number) =>
  buildFrame({ address: 0xc0, opcode: 0x88, register: 0x21, payload: [0x00, mv & 0xff, mv >> 8] });

afterEach(() => vi.useRealTimers());

describe('ScpClient', () => {
  test('refuses commands whose kind is not read', async () => {
    const { t, calls } = fake();
    const confirm = vi.fn(async () => true);
    const evil: Command = { ...READ_COMMANDS.R7, id: 'W?', kind: 'write' };
    await expect(new ScpClient(t, { confirm }).send(evil)).rejects.toThrow(/only read/);
    expect(confirm).not.toHaveBeenCalled();
    expect(calls.writes).toEqual([]);
  });

  test('first send needs confirmation; cancel sends nothing and subscribes to nothing', async () => {
    const { t, calls } = fake();
    const confirm = vi.fn(async () => false);
    await expect(new ScpClient(t, { confirm }).send(READ_COMMANDS.R7)).rejects.toBeInstanceOf(
      ScpCancelled,
    );
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'R7', hex: '00 C0 00 21 E7' }),
    );
    expect(calls).toEqual({ writes: [], subs: [] });
  });

  test('confirm once per command; lazy single subscription; parses R7', async () => {
    const { t, calls, push } = fake();
    const confirm = vi.fn(async () => true);
    const note = vi.fn();
    const scp = new ScpClient(t, { confirm, note });
    expect(scp.subscribed).toBe(false);

    for (const mv of [3646, 3631]) {
      const p = scp.send(READ_COMMANDS.R7);
      await vi.waitFor(() => expect(calls.writes.length).toBeGreaterThan(0));
      push(r7Response(mv));
      const r = await p;
      expect(r.value.volts).toBeCloseTo(mv / 1000);
      expect(r.frame.checksumOk).toBe(true);
      calls.writes.length = 0;
    }
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(calls.subs).toEqual([CHAR.scp]);
    expect(note).toHaveBeenCalledWith(expect.stringMatching(/subscribed to SCP/));
  });

  test('sends exactly the documented bytes', async () => {
    const { t, calls, push } = fake();
    const scp = new ScpClient(t, { confirm: async () => true });
    const p = scp.send(READ_COMMANDS.R7);
    await vi.waitFor(() => expect(calls.writes).toEqual(['00 C0 00 21 E7']));
    push(r7Response(3600));
    await p;
  });

  test('ignores non-matching frames, resolves on the matching header', async () => {
    const { t, calls, push } = fake();
    const scp = new ScpClient(t, { confirm: async () => true });
    let done = false;
    const p = scp.send(READ_COMMANDS.R7).then((r) => ((done = true), r));
    await vi.waitFor(() => expect(calls.writes.length).toBe(1));
    push(buildFrame({ address: 0xc0, opcode: 0x86, register: 0x23, payload: [0x64] })); // R10-shaped
    await Promise.resolve();
    expect(done).toBe(false);
    push(r7Response(3700));
    expect((await p).value.volts).toBeCloseTo(3.7);
  });

  test('times out after 1 s with no retry', async () => {
    vi.useFakeTimers();
    const { t, calls } = fake();
    const scp = new ScpClient(t, { confirm: async () => true });
    const p = scp.send(READ_COMMANDS.R7);
    const check = expect(p).rejects.toBeInstanceOf(ScpTimeout);
    await vi.advanceTimersByTimeAsync(999);
    await vi.advanceTimersByTimeAsync(2);
    await check;
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.writes).toHaveLength(1);
  });

  test('one request in flight', async () => {
    const { t, calls, push } = fake();
    const scp = new ScpClient(t, { confirm: async () => true });
    const a = scp.send(READ_COMMANDS.R7);
    const b = scp.send(READ_COMMANDS.R7);
    await vi.waitFor(() => expect(calls.writes.length).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.writes.length).toBe(1);
    push(r7Response(3600));
    await a;
    await vi.waitFor(() => expect(calls.writes.length).toBe(2));
    push(r7Response(3601));
    expect((await b).value.volts).toBeCloseTo(3.601);
  });
});

describe('ScpClient failure modes', () => {
  test('a write that is never acknowledged still times out, and is logged', async () => {
    vi.useFakeTimers();
    const { t } = fake();
    t.writeScp = () => new Promise(() => {}); // hangs forever
    const note = vi.fn();
    const p = new ScpClient(t, { confirm: async () => true, note }).send(READ_COMMANDS.R7);
    const check = expect(p).rejects.toMatchObject({ name: 'ScpTimeout', writeAcked: false });
    await vi.advanceTimersByTimeAsync(5001);
    await check;
    expect(note).toHaveBeenCalledWith(
      expect.stringMatching(/timeout after 5000 ms.*not acknowledged/),
    );
  });

  // Live 2026-12-12 19:25: a refused write took ~1.3 s to fail; the old client timed out at
  // 1 s and sent the next command while it was pending, so all of them failed with
  // "GATT operation already in progress".
  test('a slow write is awaited before the next command is sent', async () => {
    vi.useFakeTimers();
    const { t, calls, push } = fake();
    let release!: () => void;
    let n = 0;
    t.writeScp = (b) => {
      calls.writes.push(toHex(b));
      if (n++ === 0) return new Promise<void>((r) => (release = r));
      return Promise.resolve();
    };
    const scp = new ScpClient(t, { confirm: async () => true, writeTimeoutMs: 1000 });
    const a = scp.send(READ_COMMANDS.R7).catch((e: unknown) => e);
    const b = scp.send(READ_COMMANDS.R7);
    await vi.advanceTimersByTimeAsync(1001);
    expect(await a).toBeInstanceOf(ScpTimeout);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls.writes).toHaveLength(1); // b waits for the stuck write
    release();
    await vi.waitFor(() => expect(calls.writes).toHaveLength(2));
    push(r7Response(3600));
    await expect(b).resolves.toBeTruthy();
  });

  test('timeout surfaces the first unmatched SCP notification', async () => {
    vi.useFakeTimers();
    const { t, calls, push } = fake();
    const p = new ScpClient(t, { confirm: async () => true }).send(READ_COMMANDS.R7);
    const err = p.catch((e: unknown) => e);
    await vi.waitFor(() => expect(calls.writes.length).toBe(1));
    const odd = buildFrame({ address: 0xc0, opcode: 0x81, register: 0x00, payload: [0x01] });
    const odd2 = buildFrame({ address: 0xc0, opcode: 0x82, register: 0x00, payload: [0x02] });
    push(odd);
    push(odd2);
    await vi.advanceTimersByTimeAsync(1001);
    const e = (await err) as ScpTimeout;
    expect(e).toBeInstanceOf(ScpTimeout);
    expect(e.writeAcked).toBe(true);
    expect(toHex(e.unmatched!)).toBe(toHex(odd));
  });

  test('a write error rejects at once', async () => {
    const { t } = fake();
    t.writeScp = async () => {
      throw new Error('GATT operation failed');
    };
    await expect(
      new ScpClient(t, { confirm: async () => true }).send(READ_COMMANDS.R7),
    ).rejects.toThrow(/GATT operation failed/);
  });
});

describe('ILUMA quirks (0x90 refusal)', () => {
  test('first write refused with 0x90 is retried once, then succeeds', async () => {
    const { t, calls, push } = fake();
    let n = 0;
    t.writeScp = async (b) => {
      calls.writes.push(toHex(b));
      if (n++ === 0) throw new Error('GATT Error: 0x90');
    };
    const note = vi.fn();
    const scp = new ScpClient(t, { confirm: async () => true, note });
    const p = scp.send(READ_COMMANDS.R7);
    await vi.waitFor(() => expect(calls.writes).toHaveLength(2));
    push(r7Response(3600));
    await expect(p).resolves.toBeTruthy();
    expect(note).toHaveBeenCalledWith(expect.stringMatching(/retrying once/));
  });

  test('a refused write is retried once, on any command (refusals also follow idling)', async () => {
    const { t, calls, push } = fake();
    let n = 0;
    t.writeScp = async (b) => {
      calls.writes.push(toHex(b));
      if (n++ !== 0) throw new Error('GATT Error: 0x90');
    };
    const scp = new ScpClient(t, { confirm: async () => true });
    const a = scp.send(READ_COMMANDS.R7);
    await vi.waitFor(() => expect(calls.writes).toHaveLength(1));
    push(r7Response(3600));
    await a;
    await expect(scp.send(READ_COMMANDS.R7)).rejects.toMatchObject({ name: 'ScpWriteRejected' });
    expect(calls.writes).toHaveLength(3); // the second command: write + one retry, no more
  });

  test('an error reply rejects with the device error code', async () => {
    const { t, calls, push } = fake();
    const scp = new ScpClient(t, { confirm: async () => true });
    const p = scp.send(READ_COMMANDS.R10);
    await vi.waitFor(() => expect(calls.writes).toHaveLength(1));
    push(buildFrame({ address: 0xc0, opcode: 0xa6, register: 0x23, payload: [2, 0, 0, 0] }));
    const e = (await p.catch((x: unknown) => x)) as ScpDeviceError;
    expect(e).toBeInstanceOf(ScpDeviceError);
    expect(e.code).toBe(2);
    expect(e.message).toMatch(/not supported/);
  });

  test('confirmBatch asks once for all, then sends without asking', async () => {
    const { t, calls, push } = fake();
    const confirm = vi.fn(async () => true);
    const scp = new ScpClient(t, { confirm });
    const cmds = [READ_COMMANDS.S1, READ_COMMANDS.R7];
    expect(await scp.confirmBatch('INFO', 'Read device info', cmds)).toBe(true);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'INFO', hex: 'S1  00 C0 01 00 15\nR7  00 C0 00 21 E7' }),
    );
    const p = scp.send(READ_COMMANDS.R7);
    await vi.waitFor(() => expect(calls.writes).toHaveLength(1));
    push(r7Response(3600));
    await p;
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(await scp.confirmBatch('INFO', 'again', cmds)).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe('raw log summary for SCP', () => {
  test('names the command and shows rx vs calc checksum', () => {
    expect(summarize(CHAR.scp, READ_COMMANDS.R7.build())).toMatch(
      /^R7 Register 0x84 \(temperature\?\) · .*crc rx E7 \/ calc E7 ok$/,
    );
    const bad = r7Response(3600);
    bad[bad.length - 1] = bad.at(-1)! ^ 0xff;
    expect(summarize(CHAR.scp, bad)).toMatch(/response · .*MISMATCH$/);
  });
});
