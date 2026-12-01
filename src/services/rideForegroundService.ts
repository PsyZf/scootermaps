import { isNodeRuntime } from '../storage/sqliteAdapter';
import type { RideRecord, RouteCoordinate } from '../storage/types';
import type {
  ScooterBrandId,
  ScooterTelemetry,
  TelemetrySourceKind,
} from '../telemetry/types';
import type { RideSessionState } from './types';

const DEFAULT_KEEP_AWAKE_TAG = 'scootermaps-active-ride';
const DEFAULT_TRACKPOINT_INTERVAL_MS = 2000;
const EARTH_RADIUS_KM = 6371;

export interface KeepAwakeAdapter {
  activate(tag?: string): Promise<void>;
  deactivate(tag?: string): Promise<void>;
}

export interface RideLocationSample extends RouteCoordinate {
  timestampMs?: number;
  speedKmh?: number;
}

export interface StartRideParams {
  id?: string;
  startedAtMs?: number;
  brand?: ScooterBrandId;
  source?: TelemetrySourceKind;
  scooterName?: string;
  destinationLabel?: string | null;
  keepScreenAwake?: boolean;
  initialTelemetry?: ScooterTelemetry | null;
}

export interface RideSessionRecorderOptions {
  trackPointMinIntervalMs?: number;
  keepAwakeTag?: string;
  keepAwakeAdapter?: KeepAwakeAdapter;
  idGenerator?: (startedAtMs: number) => string;
  now?: () => number;
}

async function resolveKeepAwakeAdapter(
  customAdapter?: KeepAwakeAdapter
): Promise<KeepAwakeAdapter | null> {
  if (customAdapter) {
    return customAdapter;
  }
  if (isNodeRuntime()) {
    return null;
  }
  try {
    const mod = await import('expo-keep-awake');
    if (
      typeof mod.activateKeepAwakeAsync === 'function' &&
      typeof mod.deactivateKeepAwake === 'function'
    ) {
      return {
        activate: (tag?: string) => mod.activateKeepAwakeAsync(tag),
        deactivate: (tag?: string) => mod.deactivateKeepAwake(tag),
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Safely toggles expo-keep-awake without crashing in pure Node, web browsers lacking
 * WakeLock support, or unlinked native test environments.
 */
export async function setRideKeepAwake(
  enabled: boolean,
  options: { tag?: string; adapter?: KeepAwakeAdapter } = {}
): Promise<boolean> {
  const adapter = await resolveKeepAwakeAdapter(options.adapter);
  if (!adapter) {
    return false;
  }
  const tag = options.tag ?? DEFAULT_KEEP_AWAKE_TAG;
  try {
    if (enabled) {
      await adapter.activate(tag);
      return true;
    }
    await adapter.deactivate(tag);
    return false;
  } catch {
    return false;
  }
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function haversineKm(a: RouteCoordinate, b: RouteCoordinate): number {
  const dLat = toRadians(b.latitude - a.latitude);
  const dLon = toRadians(b.longitude - a.longitude);
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);

  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function isValidCoordinate(coord: RouteCoordinate): boolean {
  return (
    Number.isFinite(coord.latitude) &&
    Number.isFinite(coord.longitude) &&
    Math.abs(coord.latitude) <= 90 &&
    Math.abs(coord.longitude) <= 180
  );
}

/**
 * Coordinates active ride recording: manages keep-screen-awake lifecycle, ingests BLE/GPS
 * telemetry and throttled GPS trackpoints, and produces a completed RideRecord on stop.
 */
export class RideSessionRecorder {
  private readonly trackPointMinIntervalMs: number;
  private readonly keepAwakeTag: string;
  private readonly keepAwakeAdapter?: KeepAwakeAdapter;
  private readonly idGenerator: (startedAtMs: number) => string;
  private readonly now: () => number;
  private rideCounter = 0;

  private active = false;
  private rideId: string | null = null;
  private startedAtMs: number | null = null;
  private keepAwakeEnabled = false;
  private brand: ScooterBrandId = 'gps-fallback';
  private source: TelemetrySourceKind = 'gps-fallback';
  private scooterName: string | null = null;
  private destinationLabel: string | null = null;
  private lastTelemetry: ScooterTelemetry | null = null;

  private trackPoints: Array<RouteCoordinate & { timestampMs: number; speedKmh: number }> = [];
  private lastRawLocation: RouteCoordinate | null = null;
  private gpsDistanceKm = 0;

  private telemetrySampleCount = 0;
  private telemetrySpeedSum = 0;
  private locationSpeedCount = 0;
  private locationSpeedSum = 0;
  private maxSpeedKmh = 0;

  private odometerStartKm: number | null = null;
  private odometerEndKm: number | null = null;
  private tripStartKm: number | null = null;
  private tripEndKm: number | null = null;
  private batteryStartPercent: number | null = null;
  private batteryEndPercent: number | null = null;

  constructor(options: RideSessionRecorderOptions = {}) {
    this.trackPointMinIntervalMs = Math.max(
      0,
      options.trackPointMinIntervalMs ?? DEFAULT_TRACKPOINT_INTERVAL_MS
    );
    this.keepAwakeTag = options.keepAwakeTag ?? DEFAULT_KEEP_AWAKE_TAG;
    this.keepAwakeAdapter = options.keepAwakeAdapter;
    this.now = options.now ?? (() => Date.now());
    this.idGenerator =
      options.idGenerator ??
      ((startedAtMs) => {
        this.rideCounter += 1;
        return `ride-${startedAtMs}-${this.rideCounter}`;
      });
  }

  private resetSessionState(): void {
    this.rideId = null;
    this.startedAtMs = null;
    this.keepAwakeEnabled = false;
    this.brand = 'gps-fallback';
    this.source = 'gps-fallback';
    this.scooterName = null;
    this.destinationLabel = null;
    this.lastTelemetry = null;
    this.trackPoints = [];
    this.lastRawLocation = null;
    this.gpsDistanceKm = 0;
    this.telemetrySampleCount = 0;
    this.telemetrySpeedSum = 0;
    this.locationSpeedCount = 0;
    this.locationSpeedSum = 0;
    this.maxSpeedKmh = 0;
    this.odometerStartKm = null;
    this.odometerEndKm = null;
    this.tripStartKm = null;
    this.tripEndKm = null;
    this.batteryStartPercent = null;
    this.batteryEndPercent = null;
  }

  async startRide(params: StartRideParams = {}): Promise<RideSessionState> {
    if (this.active) {
      throw new Error('Cannot start ride: a ride session is already active.');
    }

    this.resetSessionState();

    const startedAtMs = params.startedAtMs ?? this.now();
    this.active = true;
    this.startedAtMs = startedAtMs;
    this.rideId = params.id ?? this.idGenerator(startedAtMs);
    this.brand = params.brand ?? params.initialTelemetry?.brand ?? 'gps-fallback';
    this.source = params.source ?? params.initialTelemetry?.source ?? 'gps-fallback';
    this.scooterName = params.scooterName ?? null;
    this.destinationLabel = params.destinationLabel ?? null;

    if (params.keepScreenAwake ?? true) {
      this.keepAwakeEnabled = await setRideKeepAwake(true, {
        tag: this.keepAwakeTag,
        adapter: this.keepAwakeAdapter,
      });
    }

    if (params.initialTelemetry) {
      this.ingestTelemetry(params.initialTelemetry);
    }

    return this.getState();
  }

  ingestTelemetry(telemetry: ScooterTelemetry): RideSessionState {
    if (!this.active) {
      return this.getState();
    }

    this.lastTelemetry = telemetry;
    this.brand = telemetry.brand;
    this.source = telemetry.source;
    if (this.scooterName === null && telemetry.driverName.trim().length > 0) {
      this.scooterName = telemetry.driverName;
    }

    const speedKmh = Number.isFinite(telemetry.speedKmh)
      ? Math.max(0, telemetry.speedKmh)
      : 0;
    this.telemetrySampleCount += 1;
    this.telemetrySpeedSum += speedKmh;
    if (speedKmh > this.maxSpeedKmh) {
      this.maxSpeedKmh = speedKmh;
    }

    if (Number.isFinite(telemetry.odometerKm)) {
      if (this.odometerStartKm === null) {
        this.odometerStartKm = telemetry.odometerKm;
      }
      this.odometerEndKm = telemetry.odometerKm;
    }

    if (Number.isFinite(telemetry.tripKm)) {
      if (this.tripStartKm === null) {
        this.tripStartKm = telemetry.tripKm;
      }
      this.tripEndKm = telemetry.tripKm;
    }

    if (
      telemetry.batteryPercent !== null &&
      Number.isFinite(telemetry.batteryPercent)
    ) {
      const clampedBattery = Math.max(0, Math.min(100, telemetry.batteryPercent));
      if (this.batteryStartPercent === null) {
        this.batteryStartPercent = clampedBattery;
      }
      this.batteryEndPercent = clampedBattery;
    }

    return this.getState();
  }

  ingestLocation(sample: RideLocationSample): RideSessionState {
    if (!this.active || !isValidCoordinate(sample)) {
      return this.getState();
    }

    const timestampMs =
      sample.timestampMs !== undefined && Number.isFinite(sample.timestampMs)
        ? sample.timestampMs
        : this.now();

    if (this.lastRawLocation !== null) {
      this.gpsDistanceKm += haversineKm(this.lastRawLocation, sample);
    }
    this.lastRawLocation = {
      latitude: sample.latitude,
      longitude: sample.longitude,
    };

    const sampleSpeedKmh =
      sample.speedKmh !== undefined && Number.isFinite(sample.speedKmh)
        ? Math.max(0, sample.speedKmh)
        : undefined;

    if (sampleSpeedKmh !== undefined) {
      this.locationSpeedCount += 1;
      this.locationSpeedSum += sampleSpeedKmh;
      if (sampleSpeedKmh > this.maxSpeedKmh) {
        this.maxSpeedKmh = sampleSpeedKmh;
      }
    }

    const effectiveSpeedKmh =
      sampleSpeedKmh ??
      (this.lastTelemetry && Number.isFinite(this.lastTelemetry.speedKmh)
        ? Math.max(0, this.lastTelemetry.speedKmh)
        : 0);

    const lastRecorded = this.trackPoints[this.trackPoints.length - 1];
    if (
      !lastRecorded ||
      timestampMs - lastRecorded.timestampMs >= this.trackPointMinIntervalMs
    ) {
      this.trackPoints.push({
        latitude: sample.latitude,
        longitude: sample.longitude,
        timestampMs,
        speedKmh: effectiveSpeedKmh,
      });
    }

    return this.getState();
  }

  async stopRide(endedAtMs?: number): Promise<RideRecord> {
    if (!this.active || this.startedAtMs === null || this.rideId === null) {
      throw new Error('Cannot stop ride: no active ride session.');
    }

    const startedAtMs = this.startedAtMs;
    const rawEndedAtMs = endedAtMs ?? this.now();
    const resolvedEndedAtMs = Math.max(startedAtMs, rawEndedAtMs);

    if (this.keepAwakeEnabled) {
      await setRideKeepAwake(false, {
        tag: this.keepAwakeTag,
        adapter: this.keepAwakeAdapter,
      });
    }

    const odometerDelta =
      this.odometerStartKm !== null &&
      this.odometerEndKm !== null &&
      this.odometerEndKm > this.odometerStartKm
        ? this.odometerEndKm - this.odometerStartKm
        : 0;

    const tripDelta =
      this.tripStartKm !== null &&
      this.tripEndKm !== null &&
      this.tripEndKm > this.tripStartKm
        ? this.tripEndKm - this.tripStartKm
        : this.telemetrySampleCount === 1 &&
            this.tripEndKm !== null &&
            this.tripEndKm > 0
          ? this.tripEndKm
          : 0;

    const tripDistanceKm =
      odometerDelta > 0
        ? odometerDelta
        : tripDelta > 0
          ? tripDelta
          : this.gpsDistanceKm;

    const odometerStartKm = this.odometerStartKm ?? 0;
    const odometerEndKm =
      this.odometerEndKm !== null
        ? Math.max(odometerStartKm, this.odometerEndKm)
        : odometerStartKm + tripDistanceKm;

    const durationHours = (resolvedEndedAtMs - startedAtMs) / 3_600_000;
    const avgSpeedKmh =
      this.telemetrySampleCount > 0
        ? this.telemetrySpeedSum / this.telemetrySampleCount
        : this.locationSpeedCount > 0
          ? this.locationSpeedSum / this.locationSpeedCount
          : tripDistanceKm > 0 && durationHours > 0
            ? tripDistanceKm / durationHours
            : 0;

    const completed: RideRecord = {
      id: this.rideId,
      startedAtMs,
      endedAtMs: resolvedEndedAtMs,
      brand: this.brand,
      source: this.source,
      scooterName: this.scooterName ?? this.lastTelemetry?.driverName ?? 'ScooterMaps Ride',
      odometerStartKm,
      odometerEndKm,
      tripDistanceKm,
      maxSpeedKmh: this.maxSpeedKmh,
      avgSpeedKmh,
      batteryStartPercent: this.batteryStartPercent,
      batteryEndPercent: this.batteryEndPercent,
      destinationLabel: this.destinationLabel,
      trackPoints: this.trackPoints.map((point) => ({ ...point })),
    };

    this.active = false;
    this.resetSessionState();

    return completed;
  }

  getState(): RideSessionState {
    return {
      active: this.active,
      startedAtMs: this.startedAtMs,
      keepAwakeEnabled: this.keepAwakeEnabled,
      lastTelemetry: this.lastTelemetry,
      pointsRecorded: this.trackPoints.length,
    };
  }

  getTrackPoints(): Array<RouteCoordinate & { timestampMs: number; speedKmh: number }> {
    return this.trackPoints.map((point) => ({ ...point }));
  }
}

export function createRideSessionRecorder(
  options: RideSessionRecorderOptions = {}
): RideSessionRecorder {
  return new RideSessionRecorder(options);
}
