import type { LiveRiderMarker } from '../components/mapTypes';
import { haversineDistanceMeters } from '../maps/polyline';
import type { RouteCoordinate } from '../storage/types';
import type { ScooterBrandId } from '../telemetry/types';

export const MIN_LIVE_RIDERS_POLL_SECONDS = 30;
export const DEFAULT_LIVE_RIDERS_POLL_SECONDS = 45;
export const DEFAULT_RIDER_TTL_MS = 180_000;
export const DEFAULT_MAX_VISIBLE_RIDERS = 20;
export const DEFAULT_RADIUS_KM = 5;

export interface LiveRidersClientOptions {
  baseUrl?: string;
  pollSeconds?: number;
  maxVisibleRiders?: number;
  radiusKm?: number;
  ttlMs?: number;
  fetchFn?: typeof fetch;
  now?: () => number;
}

export interface RiderHeartbeatPayload {
  anonymousId: string;
  brand: ScooterBrandId;
  coordinate: RouteCoordinate;
  speedKmh: number;
  timestampMs: number;
}

/**
 * Enforces a hard minimum polling interval (>= 30s, default 45s) so community
 * map updates stay very light on server bandwidth and phone battery.
 */
export function clampLiveRidersPollSeconds(seconds: number | undefined): number {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) {
    return DEFAULT_LIVE_RIDERS_POLL_SECONDS;
  }
  return Math.max(MIN_LIVE_RIDERS_POLL_SECONDS, Math.round(seconds));
}

/**
 * Snaps coordinates to a ~110m spatial grid (3 decimal places by default)
 * to protect exact home/driveway privacy and improve backend spatial cache hits.
 */
export function quantizeCoordinate(
  coord: RouteCoordinate,
  decimals = 3
): RouteCoordinate {
  const factor = 10 ** Math.max(1, Math.min(5, Math.floor(decimals)));
  return {
    latitude: Math.round(coord.latitude * factor) / factor,
    longitude: Math.round(coord.longitude * factor) / factor,
  };
}

/**
 * Filters out stale rider pins older than ttlMs.
 */
export function pruneStaleRiders(
  riders: readonly LiveRiderMarker[],
  nowMs: number,
  ttlMs = DEFAULT_RIDER_TTL_MS
): LiveRiderMarker[] {
  return riders.filter(
    (rider) =>
      Number.isFinite(rider.updatedAtMs) &&
      nowMs - rider.updatedAtMs <= ttlMs &&
      rider.updatedAtMs <= nowMs + 30_000
  );
}

/**
 * Keeps at most maxCount riders within maxRadiusKm sorted nearest-first.
 */
export function capNearbyRiders(
  riders: readonly LiveRiderMarker[],
  origin: RouteCoordinate,
  maxCount = DEFAULT_MAX_VISIBLE_RIDERS,
  maxRadiusKm = DEFAULT_RADIUS_KM
): LiveRiderMarker[] {
  const maxMeters = maxRadiusKm * 1000;
  return riders
    .map((rider) => ({
      rider,
      dist: haversineDistanceMeters(origin, rider.coordinate),
    }))
    .filter((entry) => entry.dist <= maxMeters)
    .sort((a, b) => a.dist - b.dist)
    .slice(0, Math.max(0, maxCount))
    .map((entry) => entry.rider);
}

const DEMO_OFFSETS: Array<{
  id: string;
  label: string;
  brand: ScooterBrandId;
  dLat: number;
  dLon: number;
  baseSpeedKmh: number;
}> = [
  {
    id: 'demo-nb-1',
    label: 'Ninebot G30',
    brand: 'ninebot',
    dLat: 0.0042,
    dLon: 0.0056,
    baseSpeedKmh: 23,
  },
  {
    id: 'demo-xm-2',
    label: 'Xiaomi Pro 2',
    brand: 'xiaomi',
    dLat: -0.0031,
    dLon: 0.0044,
    baseSpeedKmh: 19,
  },
  {
    id: 'demo-vs-3',
    label: 'VESC Custom',
    brand: 'vesc',
    dLat: 0.0061,
    dLon: -0.0039,
    baseSpeedKmh: 28,
  },
  {
    id: 'demo-nb-4',
    label: 'Ninebot F2',
    brand: 'ninebot',
    dLat: -0.0052,
    dLon: -0.0048,
    baseSpeedKmh: 21,
  },
];

/**
 * Generates slow-drifting demo riders around the user's location when no
 * community backend URL is configured.
 */
export function createDemoNearbyRiders(
  origin: RouteCoordinate,
  nowMs: number
): LiveRiderMarker[] {
  const phase = Math.floor(nowMs / 45_000);
  return DEMO_OFFSETS.map((item, idx) => {
    const driftLat = Math.sin(phase * 0.7 + idx) * 0.0012;
    const driftLon = Math.cos(phase * 0.5 + idx * 1.3) * 0.0012;
    return {
      id: item.id,
      label: item.label,
      brand: item.brand,
      coordinate: {
        latitude: origin.latitude + item.dLat + driftLat,
        longitude: origin.longitude + item.dLon + driftLon,
      },
      speedKmh: Math.max(
        8,
        Math.round(item.baseSpeedKmh + Math.sin(phase + idx) * 3)
      ),
      updatedAtMs: nowMs,
      isDemo: true,
    };
  });
}

function readConfiguredLiveRidersUrl(): string {
  if (
    typeof process !== 'undefined' &&
    process.env &&
    typeof process.env.EXPO_PUBLIC_LIVE_RIDERS_URL === 'string'
  ) {
    return process.env.EXPO_PUBLIC_LIVE_RIDERS_URL.trim().replace(/\/+$/, '');
  }
  return '';
}

/**
 * Low-bandwidth Waze-style community rider client. Enforces >= 30s fetch cadence,
 * 100m grid coordinate quantization, TTL pruning, and capped marker counts.
 */
export class LiveRidersClient {
  private readonly baseUrl: string;
  private pollSeconds: number;
  private readonly maxVisibleRiders: number;
  private readonly radiusKm: number;
  private readonly ttlMs: number;
  private readonly fetchFn?: typeof fetch;
  private readonly now: () => number;
  private lastFetchAtMs = -Infinity;
  private lastHeartbeatAtMs = -Infinity;
  private cachedRiders: LiveRiderMarker[] = [];

  constructor(options: LiveRidersClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? readConfiguredLiveRidersUrl()).replace(
      /\/+$/,
      ''
    );
    this.pollSeconds = clampLiveRidersPollSeconds(options.pollSeconds);
    this.maxVisibleRiders = options.maxVisibleRiders ?? DEFAULT_MAX_VISIBLE_RIDERS;
    this.radiusKm = options.radiusKm ?? DEFAULT_RADIUS_KM;
    this.ttlMs = options.ttlMs ?? DEFAULT_RIDER_TTL_MS;
    this.fetchFn =
      options.fetchFn ?? (typeof fetch === 'function' ? fetch : undefined);
    this.now = options.now ?? (() => Date.now());
  }

  getPollIntervalMs(): number {
    return this.pollSeconds * 1000;
  }

  setPollSeconds(seconds: number): void {
    this.pollSeconds = clampLiveRidersPollSeconds(seconds);
  }

  isRemoteConfigured(): boolean {
    return this.baseUrl.length > 0;
  }

  /**
   * Fetches nearby riders at most once per clamped poll interval (>= 30s),
   * returning cached pruned riders between intervals to avoid server load.
   */
  async fetchNearbyRiders(
    origin: RouteCoordinate,
    options: { force?: boolean } = {}
  ): Promise<{ riders: LiveRiderMarker[]; fromCache: boolean }> {
    const nowMs = this.now();
    const minIntervalMs = this.getPollIntervalMs();

    if (!options.force && nowMs - this.lastFetchAtMs < minIntervalMs) {
      const pruned = capNearbyRiders(
        pruneStaleRiders(this.cachedRiders, nowMs, this.ttlMs),
        origin,
        this.maxVisibleRiders,
        this.radiusKm
      );
      this.cachedRiders = pruned;
      return { riders: pruned, fromCache: true };
    }

    this.lastFetchAtMs = nowMs;
    const quantized = quantizeCoordinate(origin, 3);

    if (!this.baseUrl || !this.fetchFn) {
      const demo = capNearbyRiders(
        createDemoNearbyRiders(quantized, nowMs),
        origin,
        this.maxVisibleRiders,
        this.radiusKm
      );
      this.cachedRiders = demo;
      return { riders: demo, fromCache: false };
    }

    const url = `${this.baseUrl}/v1/riders?lat=${encodeURIComponent(
      String(quantized.latitude)
    )}&lon=${encodeURIComponent(
      String(quantized.longitude)
    )}&radiusKm=${encodeURIComponent(String(this.radiusKm))}`;

    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as { riders?: LiveRiderMarker[] };
      const list = Array.isArray(data.riders) ? data.riders : [];
      const filtered = capNearbyRiders(
        pruneStaleRiders(list, nowMs, this.ttlMs),
        origin,
        this.maxVisibleRiders,
        this.radiusKm
      );
      this.cachedRiders = filtered;
      return { riders: filtered, fromCache: false };
    } catch {
      const fallback = capNearbyRiders(
        pruneStaleRiders(this.cachedRiders, nowMs, this.ttlMs),
        origin,
        this.maxVisibleRiders,
        this.radiusKm
      );
      return { riders: fallback, fromCache: true };
    }
  }

  /**
   * Sends a coarse (~100m quantized) anonymous heartbeat at most once per poll
   * interval when the rider opts into sharing their location.
   */
  async sendHeartbeat(
    payload: RiderHeartbeatPayload
  ): Promise<{ sent: boolean; quantizedCoordinate: RouteCoordinate }> {
    const nowMs = payload.timestampMs || this.now();
    const quantizedCoordinate = quantizeCoordinate(payload.coordinate, 3);

    if (nowMs - this.lastHeartbeatAtMs < this.getPollIntervalMs()) {
      return { sent: false, quantizedCoordinate };
    }

    this.lastHeartbeatAtMs = nowMs;
    if (!this.baseUrl || !this.fetchFn) {
      return { sent: false, quantizedCoordinate };
    }

    try {
      const res = await this.fetchFn(`${this.baseUrl}/v1/riders/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          anonymousId: payload.anonymousId,
          brand: payload.brand,
          coordinate: quantizedCoordinate,
          speedKmh: Math.round(payload.speedKmh),
          timestampMs: nowMs,
        }),
      });
      return { sent: res.ok, quantizedCoordinate };
    } catch {
      return { sent: false, quantizedCoordinate };
    }
  }
}
