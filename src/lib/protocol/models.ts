/**
 * DIS model number (0x2A24) → product. docs/PROTOCOL.md §1 "Tested devices" and §6.
 * Capabilities come from the reference matrix (§6) and are NOT verified on hardware.
 */

export type Capability =
  | 'brightness'
  | 'vibration'
  | 'lock'
  | 'findMy'
  | 'holder'
  | 'chargeStartVibration'
  | 'smartGesture'
  | 'autoStart'
  | 'flexPuff'
  | 'flexBattery'
  | 'pauseMode';

export interface ModelInfo {
  modelNumber: string;
  name: string;
  known: boolean;
  capabilities: readonly Capability[];
  /** Always true for now: the matrix comes from reading code, not from our devices. */
  capabilitiesUnverified: true;
}

const BASE: Capability[] = ['brightness', 'vibration', 'lock', 'findMy'];

const MODELS: Record<string, { name: string; capabilities: Capability[] }> = {
  // Two-piece ILUMA; plain ILUMA vs PRIME not confirmed (PROTOCOL.md §1).
  M0001: {
    name: 'IQOS ILUMA (charger)',
    capabilities: [...BASE, 'holder', 'chargeStartVibration', 'smartGesture'],
  },
  M0004: { name: 'IQOS ILUMA ONE', capabilities: [...BASE] },
  // One-piece IQOS ORIGINAL ONE: USB only, no Bluetooth (2026-12-14).
  M0011: { name: 'IQOS ORIGINAL ONE', capabilities: [] },
  // IQOS 3 DUO pocket chargers (model A1505); DIS model number "DUO" or "IQOS 3.1".
  DUO: { name: 'IQOS 3 DUO', capabilities: ['brightness', 'vibration', 'holder'] },
  'IQOS 3.1': {
    name: 'IQOS 3 DUO (Originals)',
    capabilities: ['brightness', 'vibration', 'holder'],
  },
};

export function lookupModel(modelNumber: string): ModelInfo {
  const key = modelNumber.trim().toUpperCase();
  const hit = MODELS[key];
  return hit
    ? {
        modelNumber: key,
        name: hit.name,
        known: true,
        capabilities: hit.capabilities,
        capabilitiesUnverified: true,
      }
    : {
        modelNumber: key,
        name: `Unknown (${key || '?'})`,
        known: false,
        capabilities: [],
        capabilitiesUnverified: true,
      };
}

export function supports(model: ModelInfo, cap: Capability | undefined): boolean {
  return cap === undefined || model.capabilities.includes(cap);
}
