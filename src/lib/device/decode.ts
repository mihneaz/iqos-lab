/** One-line human summary of a frame, for the raw log. Unknown stays raw. */
import { findCommandByBytes } from '../protocol/commands';
import { parseFrame } from '../protocol/frame';
import { decodeDisString, parseBattery, parseStatus } from '../protocol/gatt';
import { toHex } from '../protocol/hex';
import { CHAR, charName } from '../protocol/uuids';

export function summarize(uuid: string | undefined, bytes: Uint8Array | undefined): string {
  if (!uuid || !bytes) return '';
  const u = uuid.toLowerCase();
  try {
    switch (u) {
      case CHAR.battery: {
        const b = parseBattery(bytes);
        const holder = b.holderPercent !== null ? ` · holder ${b.holderPercent}%` : '';
        return `battery ${b.chargerPercent}%${holder}${b.holderConnected ? ' · holder connected' : ''}`;
      }
      case CHAR.status: {
        const s = parseStatus(bytes);
        return `status ${s.length} B · byte0 0x${toHex([bytes[0] ?? 0])} bits [${s.byte0SetBits.join(',')}]`;
      }
      case CHAR.modelNumber:
      case CHAR.softwareRevision:
      case CHAR.manufacturerName:
        return `${charName(u)}: "${decodeDisString(bytes)}"`;
      case CHAR.serialNumber:
        return 'serial (hidden)';
      case CHAR.scp: {
        const f = parseFrame(bytes);
        const w = f.checksumBits === 16 ? 4 : 2;
        const hx = (n: number) => n.toString(16).toUpperCase().padStart(w, '0');
        const crc =
          f.checksumOk === null
            ? 'crc ? (multi-part)'
            : `crc rx ${hx(f.checksum)} / calc ${hx(f.expectedChecksum)} ${f.checksumOk ? 'ok' : 'MISMATCH'}`;
        const cmd = findCommandByBytes(bytes);
        const what = cmd ? `${cmd.id} ${cmd.name} · ` : f.isResponse ? 'response · ' : '';
        return `${what}scp addr ${toHex([f.address])} op ${toHex([f.opcode])} reg ${toHex([f.register])} · ${crc}`;
      }
      default:
        return charName(u) ?? 'unknown characteristic';
    }
  } catch (e) {
    return `undecodable: ${(e as Error).message}`;
  }
}
