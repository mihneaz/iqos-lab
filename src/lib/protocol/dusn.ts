/**
 * DUSN (device unique serial number), the reply to S1/S2 (docs/PROTOCOL.md):
 * platform code u16le, product code u16le, site code u16le, device number u32le, then
 * bytes we don't understand yet.
 */
export interface Dusn {
  platform: number;
  product: number;
  site: number;
  number: number;
  /** 0x + platform, product, site (4 hex digits each) + number (8). */
  text: string;
  /** Trailing payload bytes after the 10 known ones. */
  extra: Uint8Array;
  /** What our own devices with this platform/product pair are, if we've seen one. */
  kind?: string;
  /** PMI family name for this platform/product pair, where known (docs/PRIOR_ART.md). */
  family?: string;
}

/**
 * Platform/product pairs seen on our own devices (2026-12-12). Grows as we test more models;
 * deliberately not a copy of anyone else's table.
 */
export const KNOWN_KINDS: Record<string, string> = {
  '52/92': 'ILUMA ONE (one-piece)',
  '41/100': 'ILUMA ONE inner unit',
  '51/90': 'ILUMA pocket charger',
  '50/85': 'ILUMA holder',
  '54/94': 'IQOS ORIGINAL ONE', // M0011, read over USB only (no Bluetooth), 2026-12-14
};

/**
 * Model number (as DIS 2A24 reports it) for whole-device serials we've read on both channels.
 * Used when the browser hides the Device Information service (Bluefy, 2026-12-14).
 */
export const MODEL_BY_KIND: Record<string, string> = {
  '52/92': 'M0004',
  '51/90': 'M0001',
  // IQOS 3 DUO chargers, both "DUO" and "IQOS 3.1" (Originals): same 40/83 serial kind, so on
  // Bluefy (no DIS) they are told apart only by the advertised name (2026-12-14).
  '40/83': 'DUO',
  '54/94': 'M0011',
};

/**
 * PMI serial families by platform/product (decimal), as listed in okhsunrog's unmerged
 * `iqos` USB branch, 2026-10 (facts only, docs/PRIOR_ART.md). P1_40 = ILUMA, P1_41 = ILUMA i.
 * Two of them are our own devices: 51/90 = ILUMA charger M0001, 52/92 = ILUMA ONE M0004.
 */
export const FAMILY_BY_KIND: Record<string, string> = {
  '51/87': 'P1_40',
  '51/90': 'P1_40M',
  '52/92': 'P1_40D',
  '51/105': 'P1_41P',
  '51/106': 'P1_41M',
  '52/104': 'P1_41J',
  '58/114': 'P1_41A',
};

const h = (n: number, w: number) => n.toString(16).padStart(w, '0');

export function parseDusn(p: Uint8Array): Dusn {
  if (p.length < 10) throw new Error(`DUSN: payload too short (${p.length} < 10)`);
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const platform = dv.getUint16(0, true);
  const product = dv.getUint16(2, true);
  const site = dv.getUint16(4, true);
  const number = dv.getUint32(6, true);
  return {
    platform,
    product,
    site,
    number,
    text: `0x${h(platform, 4)}${h(product, 4)}${h(site, 4)}${h(number, 8)}`,
    extra: p.slice(10),
    kind: KNOWN_KINDS[`${platform}/${product}`],
    family: FAMILY_BY_KIND[`${platform}/${product}`],
  };
}
