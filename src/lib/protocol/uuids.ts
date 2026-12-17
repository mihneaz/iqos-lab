/** GATT UUIDs (docs/PROTOCOL.md §1). Lower-case, full 128-bit form. */

const base16 = (short: number) =>
  `0000${short.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;

export const IQOS_CORE_SERVICE = 'daebb240-b041-11e4-9e45-0002a5d5c51b';
export const DEVICE_INFORMATION_SERVICE = base16(0x180a);

export const CHAR = {
  scp: 'e16c6e20-b041-11e4-a4c3-0002a5d5c51b',
  battery: 'f8a54120-b041-11e4-9be7-0002a5d5c51b',
  status: 'ecdfa4c0-b041-11e4-8b67-0002a5d5c51b',
  /** Undocumented, read-only in our survey. */
  unknown0aff: '0aff6f80-b042-11e4-9b66-0002a5d5c51b',
  /** Undocumented and writable. Never write: could be DFU/config. */
  unknownFe27: 'fe272aa0-b041-11e4-87cb-0002a5d5c51b',
  /** Undocumented and writable. Never write: could be DFU/config. */
  unknown0494: '04941060-b042-11e4-8bf6-0002a5d5c51b',
  unknown15c3: '15c32c40-b042-11e4-a643-0002a5d5c51b',
  modelNumber: base16(0x2a24),
  /** Serial number: sensitive, and on the Web Bluetooth blocklist. */
  serialNumber: base16(0x2a25),
  softwareRevision: base16(0x2a28),
  manufacturerName: base16(0x2a29),
} as const;

export type CharKey = keyof typeof CHAR;

const NAMES: Record<string, string> = Object.fromEntries(
  Object.entries(CHAR).map(([k, v]) => [v, k]),
);

export function charName(uuid: string): string | undefined {
  return NAMES[uuid.toLowerCase()];
}

/** First 8 hex digits for 128-bit vendor UUIDs, 4 for SIG ones ("2a24"). */
export function shortUuid(uuid: string): string {
  const u = uuid.toLowerCase();
  if (u.startsWith('0000') && u.endsWith('-0000-1000-8000-00805f9b34fb')) return u.slice(4, 8);
  return u.slice(0, 8);
}
