/**
 * Write gate. Every write a transport makes must pass through here.
 *
 * 1. Only the SCP control point may be written. Everything else (notably the
 *    undocumented fe272aa0 / 04941060, which could be firmware update) is refused.
 * 2. On SCP, only frames that exactly match a catalogue READ command pass freely.
 *    Anything else is treated as a write and needs a ConfirmToken minted for those
 *    exact bytes (by the ConfirmWrite dialog, after the user says yes). Tokens are
 *    single-use.
 */
import { findCommandByBytes } from '../protocol/commands';
import { toHex } from '../protocol/hex';
import { CHAR } from '../protocol/uuids';

export class GuardError extends Error {
  override name = 'GuardError';
}

const SECRET = Symbol('confirm');

export interface ConfirmToken {
  readonly [SECRET]: true;
  readonly hex: string;
  readonly reason: string;
  used: boolean;
}

/** Only call this from an explicit user confirmation. */
export function createConfirmToken(bytes: ArrayLike<number>, reason: string): ConfirmToken {
  return { [SECRET]: true, hex: toHex(bytes), reason, used: false };
}

export function assertWritableCharacteristic(uuid: string): void {
  if (uuid.toLowerCase() !== CHAR.scp) {
    throw new GuardError(`writes to ${uuid} are blocked: only the SCP control point is writable`);
  }
}

export type ScpClass = { kind: 'read'; id: string } | { kind: 'write'; id?: undefined };

export function classifyScp(bytes: ArrayLike<number>): ScpClass {
  const cmd = findCommandByBytes(bytes);
  return cmd && cmd.kind === 'read' ? { kind: 'read', id: cmd.id } : { kind: 'write' };
}

/** Throws unless these bytes may be written to `uuid`. Consumes the token if one was needed. */
export function guardWrite(
  uuid: string,
  bytes: ArrayLike<number>,
  confirm?: ConfirmToken,
): ScpClass {
  assertWritableCharacteristic(uuid);
  const cls = classifyScp(bytes);
  if (cls.kind === 'read') return cls;
  const hex = toHex(bytes);
  if (!confirm || confirm[SECRET] !== true) {
    throw new GuardError(`refusing unconfirmed write ${hex}: not a known read command`);
  }
  if (confirm.used) throw new GuardError('confirm token already used');
  if (confirm.hex !== hex) {
    throw new GuardError(`confirm token is for ${confirm.hex}, not ${hex}`);
  }
  confirm.used = true;
  return cls;
}
