import type { Capture } from '../transport/capture';
import ilumaOne from './iluma-one-m0004.json';
import iluma from './iluma-m0001.json';

export interface Fixture {
  id: string;
  label: string;
  capture: Capture;
}

export const FIXTURES: Fixture[] = [
  { id: 'iluma-one-m0004', label: 'ILUMA ONE (M0004) · idle', capture: ilumaOne as Capture },
  { id: 'iluma-m0001', label: 'ILUMA charger (M0001) · holder in/out', capture: iluma as Capture },
];
