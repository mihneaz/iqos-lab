/**
 * SCP client (M2). Sends catalogue READ commands to the control point, one at a time,
 * and matches the response by header. Rules:
 *
 * - Only commands whose catalogue kind is 'read'. Anything else is refused here,
 *   before the transport guard is even reached.
 * - The first send of each command in a session needs the user's confirmation.
 * - The SCP notification subscription is made lazily, on the first send.
 * - One request in flight, and one GATT write in flight: a slow write is awaited before the
 *   next command starts. Write timeout 5 s, response timeout 1 s after the ack. No polling.
 * - ILUMA devices refuse the first control-point write of every connection with ATT
 *   error 0x90 (docs/PROTOCOL.md), and again after a few idle minutes (seen live
 *   2026-12-12). So a refused write is retried once. Only read commands reach this point.
 * - A response with the error bit (opcode & 0x20) for the same register is reported as
 *   ScpDeviceError with the device's error code (payload byte 0).
 */
import type { Command } from '../protocol/commands';
import { matchesErrorReply, matchesHeader } from '../protocol/commands';
import { parseFrame, type ParsedFrame } from '../protocol/frame';
import { Reassembler } from '../protocol/reassemble';
import { toHex } from '../protocol/hex';
import { CHAR } from '../protocol/uuids';
import type { Transport, Unsubscribe } from '../transport/types';

export interface ConfirmRequest {
  id: string;
  name: string;
  bytes: Uint8Array;
  hex: string;
}

export interface ScpResult<T> {
  value: T;
  raw: Uint8Array;
  frame: ParsedFrame;
}

export class ScpCancelled extends Error {
  override name = 'ScpCancelled';
}

export class ScpTimeout extends Error {
  override name = 'ScpTimeout';
  constructor(
    message: string,
    /** First SCP notification that arrived during the wait but didn't match the header. */
    readonly unmatched?: Uint8Array,
    /** Whether the device acknowledged the write before the timeout. */
    readonly writeAcked = false,
  ) {
    super(message);
  }
}

/**
 * The GATT write to the control point was rejected by the device. In Chrome this is how an
 * ATT application error surfaces (the raw code isn't exposed). ILUMA devices reject the first
 * write of each connection with 0x90; ScpClient retries that one, so this error means a
 * write after that was refused too.
 */
export class ScpWriteRejected extends Error {
  override name = 'ScpWriteRejected';
  constructor(
    message: string,
    override readonly cause: unknown,
  ) {
    super(message);
  }
}

/** The device answered with an error reply (opcode bit 0x20), e.g. code 2 = not supported here. */
export class ScpDeviceError extends Error {
  override name = 'ScpDeviceError';
  constructor(
    message: string,
    readonly code: number,
    readonly raw: Uint8Array,
  ) {
    super(message);
  }
}

export interface ScpOptions {
  /** Ask the user. Resolve true to send. */
  confirm: (req: ConfirmRequest) => Promise<boolean>;
  note?: (message: string) => void;
  /** Wait for the matching response, counted from the write's acknowledgement. */
  timeoutMs?: number;
  /** Wait for the write itself to be acknowledged (or refused). */
  writeTimeoutMs?: number;
}

interface Pending {
  cmd: Command;
  resolve: (raw: Uint8Array) => void;
  reject: (e: Error) => void;
  unmatched?: Uint8Array;
}

export class ScpClient {
  private readonly confirmed = new Set<string>();
  private unsub?: Unsubscribe;
  private pending?: Pending;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly timeoutMs: number;
  private readonly writeTimeoutMs: number;
  /** The last control-point write, settled either way. */
  private inflight: Promise<void> = Promise.resolve();

  constructor(
    private readonly transport: Transport,
    private readonly opts: ScpOptions,
  ) {
    this.timeoutMs = opts.timeoutMs ?? 1000;
    this.writeTimeoutMs = opts.writeTimeoutMs ?? 5000;
  }

  get subscribed(): boolean {
    return this.unsub !== undefined;
  }

  hasConfirmed(id: string): boolean {
    return this.confirmed.has(id);
  }

  /**
   * Ask once for a whole set of read commands (e.g. "read device info"). On yes, each of
   * them counts as confirmed for this session. Resolves false if the user cancels.
   */
  /**
   * Skip the confirm for read commands already read on this exact model (see docs/DEVICES.md).
   * Only reads: anything else still goes through confirm().
   */
  preapproveReads(cmds: readonly Command[], why: string): void {
    const reads = cmds.filter((c) => c.kind === 'read');
    for (const c of reads) this.confirmed.add(c.id);
    if (reads.length) this.opts.note?.(`${reads.length} reads run without confirm: ${why}`);
  }

  async confirmBatch(id: string, name: string, cmds: readonly Command[]): Promise<boolean> {
    const todo = cmds.filter((c) => !this.confirmed.has(c.id));
    if (!todo.length) return true;
    if (todo.some((c) => c.kind !== 'read'))
      throw new Error(`${id}: only read commands are allowed`);
    const frames = todo.map((c) => c.build());
    const ok = await this.opts.confirm({
      id,
      name,
      bytes: Uint8Array.from(frames.flatMap((f) => Array.from(f))),
      hex: todo.map((c, i) => `${c.id}  ${toHex(frames[i]!)}`).join('\n'),
    });
    if (ok) for (const c of todo) this.confirmed.add(c.id);
    return ok;
  }

  private readonly joiner = new Reassembler();

  private onNotify = (chunk: Uint8Array) => {
    // Long replies arrive in 20-byte pieces; match only complete frames.
    const v = this.joiner.push(chunk);
    if (!v) return;
    const p = this.pending;
    if (!p) return;
    if (matchesErrorReply(p.cmd, v)) {
      this.pending = undefined;
      const code = v[4] ?? 0;
      const msg = `${p.cmd.id}: device answered with error code ${code}${code === 2 ? ' (not supported here)' : ''}`;
      this.opts.note?.(msg);
      p.reject(new ScpDeviceError(msg, code, v));
    } else if (matchesHeader(p.cmd, v)) {
      this.pending = undefined;
      p.resolve(v);
    } else {
      p.unmatched ??= v;
    }
    // Non-matching frames are still logged raw by the transport.
  };

  private async ensureSubscribed() {
    if (this.unsub) return;
    this.unsub = await this.transport.subscribe(CHAR.scp, this.onNotify);
    this.opts.note?.('subscribed to SCP notifications (e16c6e20)');
  }

  send<T>(cmd: Command<T>): Promise<ScpResult<T>> {
    const run = () => this.run(cmd);
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async run<T>(cmd: Command<T>): Promise<ScpResult<T>> {
    if (cmd.kind !== 'read') throw new Error(`${cmd.id}: only read commands are allowed`);
    const bytes = cmd.build();
    if (!this.confirmed.has(cmd.id)) {
      const ok = await this.opts.confirm({ id: cmd.id, name: cmd.name, bytes, hex: toHex(bytes) });
      if (!ok) throw new ScpCancelled(`${cmd.id}: cancelled`);
      this.confirmed.add(cmd.id);
    }
    await this.ensureSubscribed();
    // Chrome allows one GATT operation at a time. A write that outlived its command's timeout
    // must settle before the next one starts, or every following write fails with
    // "GATT operation already in progress" (seen live, 2026-12-12 19:25).
    await this.inflight;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = new Promise<Uint8Array>((resolve, reject) => {
        this.pending = { cmd, resolve, reject };
      });
      response.catch(() => undefined);

      // 1. The write, retried once if refused. ILUMA devices refuse the first control-point
      //    write of a connection, and again after a few idle minutes (seen live), with ATT 0x90
      //    ("NotSupportedError" in Chrome). Only read commands get here, so a retry is safe.
      const attempt = async () => {
        try {
          await this.transport.writeScp(bytes);
        } catch {
          this.opts.note?.(
            `${cmd.id}: control-point write refused (ILUMA does this after connecting or idling); retrying once`,
          );
          await this.transport.writeScp(bytes);
        }
      };
      const write = attempt();
      this.inflight = write.then(
        () => undefined,
        () => undefined,
      );
      const acked = await Promise.race([
        write.then(
          () => true,
          (e: unknown) => {
            const cause = e instanceof Error ? e.message : String(e);
            const msg = `${cmd.id}: device rejected the write (${cause}).`;
            this.opts.note?.(msg);
            throw new ScpWriteRejected(msg, e);
          },
        ),
        new Promise<false>((r) => (timer = setTimeout(() => r(false), this.writeTimeoutMs))),
      ]);
      clearTimeout(timer);
      if (!acked) {
        const msg = `${cmd.id}: timeout after ${this.writeTimeoutMs} ms (write not acknowledged)`;
        this.opts.note?.(msg);
        throw new ScpTimeout(msg, this.pending?.unmatched, false);
      }

      // 2. The response, counted from the acknowledgement.
      const raw = await Promise.race([
        response,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const msg = `${cmd.id}: timeout after ${this.timeoutMs} ms (no matching response)`;
            this.opts.note?.(msg);
            reject(new ScpTimeout(msg, this.pending?.unmatched, true));
          }, this.timeoutMs);
        }),
      ]);
      return { value: cmd.parse(raw), raw, frame: parseFrame(raw) };
    } finally {
      clearTimeout(timer);
      this.pending = undefined;
    }
  }

  dispose() {
    this.unsub?.();
    this.unsub = undefined;
    this.pending = undefined;
  }
}
