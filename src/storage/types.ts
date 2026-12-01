import type { ScooterBrandId, TelemetrySourceKind } from '../telemetry/types';

export interface RouteCoordinate {
  latitude: number;
  longitude: number;
}

export interface RideRecord {
  id: string;
  startedAtMs: number;
  endedAtMs: number;
  brand: ScooterBrandId;
  source: TelemetrySourceKind;
  scooterName: string;
  odometerStartKm: number;
  odometerEndKm: number;
  tripDistanceKm: number;
  maxSpeedKmh: number;
  avgSpeedKmh: number;
  batteryStartPercent: number | null;
  batteryEndPercent: number | null;
  destinationLabel: string | null;
  trackPoints: Array<RouteCoordinate & { timestampMs: number; speedKmh: number }>;
}

export interface UserPreferences {
  distanceUnit: 'km' | 'mi';
  hudLocked: boolean;
  hudCompact: boolean;
  hudPosition: { x: number; y: number } | null;
  highContrastMap: boolean;
  keepScreenAwake: boolean;
  warnOnTightRange: boolean;
  rangeReserveMarginKm: number;
  gpsBatteryCapacityWh: number;
  gpsConsumptionWhPerKm: number;
  /** Automatically enable GPS odometer backup when no scooter BLE is connected */
  autoEnableGpsBackup: boolean;
  /** Persisted cumulative odometer in km used by GPS backup mode */
  gpsBackupOdometerKm: number;
  /** Calibrated starting battery percentage (0-100) for GPS backup estimation */
  gpsBackupBatteryPercent: number;
  /** Show slow-updating Waze-style nearby scooter riders on the map */
  showLiveRiders: boolean;
  /** Opt-in to broadcast coarse (~100m) anonymous position every 45s+ */
  shareLiveLocation: boolean;
  /** Minimum polling interval in seconds for nearby live riders (>= 30s) */
  liveRidersPollSeconds: number;
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  distanceUnit: 'km',
  hudLocked: false,
  hudCompact: false,
  hudPosition: null,
  highContrastMap: false,
  keepScreenAwake: true,
  warnOnTightRange: true,
  rangeReserveMarginKm: 4,
  gpsBatteryCapacityWh: 551,
  gpsConsumptionWhPerKm: 16,
  autoEnableGpsBackup: true,
  gpsBackupOdometerKm: 0,
  gpsBackupBatteryPercent: 100,
  showLiveRiders: true,
  shareLiveLocation: false,
  liveRidersPollSeconds: 45,
};

export interface OfflineWaypoint {
  id: string;
  label: string;
  coordinate: RouteCoordinate;
  createdAtMs: number;
}
