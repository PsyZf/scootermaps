import type { ScooterBrandId, ScooterTelemetry } from '../telemetry/types';

export type PlatformKind = 'android' | 'ios' | 'web';

export interface PermissionChecklistItem {
  id:
    | 'bluetooth-scan'
    | 'bluetooth-connect'
    | 'fine-location'
    | 'notifications'
    | 'battery-optimization';
  label: string;
  requiredOn: PlatformKind[];
  status: 'granted' | 'denied' | 'undetermined' | 'manual-check';
  rationale: string;
}

export interface LiveActivitySnapshot {
  isActive: boolean;
  brand: ScooterBrandId;
  speedDisplay: string;
  batteryPercent: number | null;
  odometerDisplay: string;
  nextTurnText: string | null;
  etaText: string | null;
  updatedAtMs: number;
}

export interface RideSessionState {
  active: boolean;
  startedAtMs: number | null;
  keepAwakeEnabled: boolean;
  lastTelemetry: ScooterTelemetry | null;
  pointsRecorded: number;
}
