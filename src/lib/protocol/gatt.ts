/** Parsers for plain GATT characteristics (docs/PROTOCOL.md §1). No SCP involved. */

export interface BatteryReading {
  raw: Uint8Array;
  flags: number;
  /**
   * flags bit 3 (0x08): holder connected to the charger's contacts. Cleared when the
   * cap is opened even with the holder still inside (observed 2026-12-12, M0001).
   */
  holderConnected: boolean;
  /** byte 2: charger / one-piece battery %. ✅ both references. */
  chargerPercent: number;
  /** byte 6, only in 7-byte frames: holder battery %. ✅ [J] + our captures. */
  holderPercent: number | null;
  /** 🔬 Unverified guesses. Show dimmed. */
  hypothesis: {
    /** byte 3, slowly drifting value; maybe °C. */
    temperatureC: number | null;
    /** u16le bytes 4..5; maybe cell voltage in mV. */
    voltageMv: number | null;
  };
  /** Set when built from SCP register reads (USB) instead of the GATT notification. */
  source?: string;
  /** One-piece device (no holder): the card shows no holder line. */
  onePiece?: boolean;
}

export function parseBattery(input: ArrayLike<number>): BatteryReading {
  const raw = Uint8Array.from(input);
  if (raw.length < 3) throw new Error(`battery frame too short (${raw.length} bytes)`);
  const flags = raw[0]!;
  return {
    raw,
    flags,
    holderConnected: (flags & 0x08) !== 0,
    chargerPercent: raw[2]!,
    holderPercent: raw.length === 7 ? raw[6]! : null,
    hypothesis: {
      temperatureC: raw.length >= 4 ? raw[3]! : null,
      voltageMv: raw.length >= 6 ? raw[4]! | (raw[5]! << 8) : null,
    },
  };
}

export interface StatusReading {
  raw: Uint8Array;
  length: number;
  /** byte 0 as a bit list, LSB first. Meaning not known; see PROTOCOL.md §8 4c. */
  byte0Bits: boolean[];
  /** Indices of the bits set in byte 0. */
  byte0SetBits: number[];
}

export function parseStatus(input: ArrayLike<number>): StatusReading {
  const raw = Uint8Array.from(input);
  const b0 = raw[0] ?? 0;
  const byte0Bits = Array.from({ length: 8 }, (_, i) => ((b0 >> i) & 1) === 1);
  return {
    raw,
    length: raw.length,
    byte0Bits,
    byte0SetBits: byte0Bits.flatMap((on, i) => (on ? [i] : [])),
  };
}

/** Decode a NUL-terminated DIS string. */
export function decodeDisString(input: ArrayLike<number>): string {
  const raw = Uint8Array.from(input);
  let end = raw.length;
  while (end > 0 && raw[end - 1] === 0) end--;
  return new TextDecoder().decode(raw.subarray(0, end));
}

export interface DeviceInfo {
  modelNumber?: string;
  softwareRevision?: string;
  manufacturerName?: string;
  /** Sensitive. Never log, render or commit it. Blocked in Web Bluetooth anyway. */
  sensitive: { serialNumber?: string };
}

export interface DeviceInfoRaw {
  modelNumber?: ArrayLike<number>;
  serialNumber?: ArrayLike<number>;
  softwareRevision?: ArrayLike<number>;
  manufacturerName?: ArrayLike<number>;
}

export function parseDeviceInfo(raw: DeviceInfoRaw): DeviceInfo {
  const s = (v?: ArrayLike<number>) => (v ? decodeDisString(v) : undefined);
  return {
    modelNumber: s(raw.modelNumber),
    softwareRevision: s(raw.softwareRevision),
    manufacturerName: s(raw.manufacturerName),
    sensitive: { serialNumber: s(raw.serialNumber) },
  };
}

/**
 * 🔬 Status byte 3 bit 0 (0x01) = USB power connected (charging), on the models seen so far.
 * Observed on 2026-12-12:
 * - M0001 (ILUMA charger): 00→01 on plug-in (rawlog-20261212T184831Z) and 01→00 on unplug
 *   (rawlog-20261212T185605Z), each with a jump in battery u16le[4..5] (suspected voltage).
 *   Stays set while the cap is open.
 * - M0004 (ILUMA ONE): 02→01 on plug-in (rawlog-20261212T190937Z): bit 0 set and bit 1
 *   cleared, voltage 3.56→3.67. Bit 1 (0x02) was set in every unplugged ONE reading so far.
 * Returns null for other models or frames too short to tell.
 */
const USB_BIT_MODELS = new Set(['M0001', 'M0004']);
export function usbPowered(modelNumber: string | undefined, status: StatusReading): boolean | null {
  if (!modelNumber || !USB_BIT_MODELS.has(modelNumber) || status.length < 4) return null;
  return (status.raw[3]! & 0x01) !== 0;
}

/**
 * 🔬 ILUMA ONE (M0004) only: status byte 3 bit 3 (0x08) = stick inserted.
 * Observed once each way on 2026-12-12 (PROTOCOL.md §1). Returns null for other models
 * or frames too short to tell.
 */
export function stickInserted(
  modelNumber: string | undefined,
  status: StatusReading,
): boolean | null {
  if (modelNumber !== 'M0004' || status.length < 4) return null;
  return (status.raw[3]! & 0x08) !== 0;
}
