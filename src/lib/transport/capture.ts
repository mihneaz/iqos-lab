/** Shape of the JSON written by tools/ble_survey.py (only the fields we use). */

export interface CaptureCharacteristic {
  uuid: string;
  description?: string;
  properties: string[];
  value: string | null;
  read_error?: string | null;
}

export interface CaptureService {
  uuid: string;
  description?: string;
  characteristics: CaptureCharacteristic[];
}

export interface CaptureNotification {
  t: number;
  uuid: string;
  hex: string;
}

export interface CaptureDevice {
  address: string;
  name: string | null;
  rssi?: number;
  services: CaptureService[];
  notifications?: CaptureNotification[];
}

export interface Capture {
  when: string;
  label?: string;
  devices: CaptureDevice[];
}
