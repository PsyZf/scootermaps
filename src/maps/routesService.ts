import type { RouteCoordinate } from '../storage/types';
import {
  computePolylineLengthMeters,
  decodePolyline,
  distanceToPolylineMeters,
  haversineDistanceMeters,
} from './polyline';
import type { ComputedRoute, RouteStep } from './types';

export const GOOGLE_ROUTES_COMPUTE_URL =
  'https://routes.googleapis.com/directions/v2:computeRoutes';

export const GOOGLE_ROUTES_FIELD_MASK = [
  'routes.distanceMeters',
  'routes.duration',
  'routes.polyline.encodedPolyline',
  'routes.legs.distanceMeters',
  'routes.legs.duration',
  'routes.legs.startLocation',
  'routes.legs.endLocation',
  'routes.legs.steps.distanceMeters',
  'routes.legs.steps.staticDuration',
  'routes.legs.steps.navigationInstruction',
  'routes.legs.steps.startLocation',
  'routes.legs.steps.endLocation',
  'routes.legs.steps.polyline.encodedPolyline',
].join(',');

export type ScooterTravelMode = 'BICYCLE' | 'TWO_WHEELER' | 'DRIVE';

export const DEFAULT_TRAVEL_MODE: ScooterTravelMode = 'BICYCLE';

export const DEFAULT_ORIGIN: RouteCoordinate = {
  latitude: 37.7749,
  longitude: -122.4194,
};

export interface PresetDestination {
  id: string;
  label: string;
  subtitle: string;
  coordinate: RouteCoordinate;
  approxKm: number;
}

export const PRESET_DESTINATIONS: readonly PresetDestination[] = [
  {
    id: 'dolores-park',
    label: 'Mission Dolores Park',
    subtitle: 'Short city ride • bike lane',
    coordinate: { latitude: 37.7596, longitude: -122.4269 },
    approxKm: 2.3,
  },
  {
    id: 'ferry-building',
    label: 'Ferry Building',
    subtitle: 'Market St corridor',
    coordinate: { latitude: 37.7955, longitude: -122.3937 },
    approxKm: 3.4,
  },
  {
    id: 'golden-gate-park',
    label: 'Conservatory of Flowers',
    subtitle: 'Golden Gate Park cruise',
    coordinate: { latitude: 37.7726, longitude: -122.4602 },
    approxKm: 5.1,
  },
  {
    id: 'sausalito-vista',
    label: 'Golden Gate Vista Point',
    subtitle: 'Long range check',
    coordinate: { latitude: 37.8324, longitude: -122.4795 },
    approxKm: 11.4,
  },
];

/**
 * Returns preset test destinations. When the rider's origin is far (> 50 km) from the
 * default San Francisco coordinates, generates local preset stops anchored around `origin`
 * so offline/range testing works anywhere.
 */
export function getPresetDestinations(
  origin?: RouteCoordinate | null
): PresetDestination[] {
  if (
    !origin ||
    haversineDistanceMeters(origin, DEFAULT_ORIGIN) <= 50_000
  ) {
    return [...PRESET_DESTINATIONS];
  }

  const cosLat = Math.max(0.2, Math.cos((origin.latitude * Math.PI) / 180));
  const degPerKmLat = 1 / 111.32;
  const degPerKmLon = degPerKmLat / cosLat;

  const offsets: Array<{
    id: string;
    label: string;
    subtitle: string;
    northKm: number;
    eastKm: number;
    approxKm: number;
  }> = [
    {
      id: 'local-coffee',
      label: 'Coffee Loop',
      subtitle: 'Short local hop',
      northKm: 1.4,
      eastKm: 1.1,
      approxKm: 2.2,
    },
    {
      id: 'local-waterfront',
      label: 'Downtown Hub',
      subtitle: 'Medium commute test',
      northKm: -2.2,
      eastKm: 2.1,
      approxKm: 3.8,
    },
    {
      id: 'local-park',
      label: 'Cross-Town Park',
      subtitle: 'Extended city cruise',
      northKm: 3.0,
      eastKm: -3.2,
      approxKm: 5.6,
    },
    {
      id: 'local-long-range',
      label: 'Long Range Test',
      subtitle: 'Range margin check',
      northKm: 7.5,
      eastKm: 5.8,
      approxKm: 12.1,
    },
  ];

  return offsets.map((item) => ({
    id: item.id,
    label: item.label,
    subtitle: item.subtitle,
    approxKm: item.approxKm,
    coordinate: {
      latitude: origin.latitude + item.northKm * degPerKmLat,
      longitude: origin.longitude + item.eastKm * degPerKmLon,
    },
  }));
}

export interface ComputeRouteRequest {
  origin: RouteCoordinate;
  destination: RouteCoordinate | string;
  destinationLabel?: string;
  travelMode?: ScooterTravelMode;
  fallbackTravelModes?: ScooterTravelMode[];
  apiKey?: string;
  forceOfflineDemo?: boolean;
  fallbackToOfflineOnError?: boolean;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

export interface GoogleLatLngPayload {
  latitude?: number;
  longitude?: number;
}

export interface GoogleLocationWrapper {
  latLng?: GoogleLatLngPayload;
}

export interface GoogleRouteStepPayload {
  distanceMeters?: number;
  staticDuration?: string;
  polyline?: { encodedPolyline?: string };
  startLocation?: GoogleLocationWrapper;
  endLocation?: GoogleLocationWrapper;
  navigationInstruction?: {
    maneuver?: string;
    instructions?: string;
  };
}

export interface GoogleRouteLegPayload {
  distanceMeters?: number;
  duration?: string;
  startLocation?: GoogleLocationWrapper;
  endLocation?: GoogleLocationWrapper;
  steps?: GoogleRouteStepPayload[];
}

export interface GoogleRoutePayload {
  distanceMeters?: number;
  duration?: string;
  polyline?: { encodedPolyline?: string };
  legs?: GoogleRouteLegPayload[];
}

export interface GoogleComputeRoutesResponse {
  routes?: GoogleRoutePayload[];
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

function getEnvRoutesApiKey(): string {
  if (
    typeof process !== 'undefined' &&
    process.env &&
    typeof process.env.EXPO_PUBLIC_GOOGLE_ROUTES_API_KEY === 'string'
  ) {
    return process.env.EXPO_PUBLIC_GOOGLE_ROUTES_API_KEY.trim();
  }
  return '';
}

/**
 * Parses a Google Protobuf Duration string (e.g. "612s" or "12.5s") into seconds.
 */
export function parseGoogleDurationSeconds(duration?: string): number {
  if (!duration || typeof duration !== 'string') {
    return 0;
  }
  const trimmed = duration.trim();
  if (!trimmed.endsWith('s')) {
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }
  const numeric = Number(trimmed.slice(0, -1));
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : 0;
}

function extractLatLng(
  wrapper?: GoogleLocationWrapper
): RouteCoordinate | null {
  const lat = wrapper?.latLng?.latitude;
  const lng = wrapper?.latLng?.longitude;
  if (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng)
  ) {
    return { latitude: lat, longitude: lng };
  }
  return null;
}

function formatManeuverFallback(maneuver: string): string {
  switch (maneuver) {
    case 'TURN_LEFT':
      return 'Turn left';
    case 'TURN_RIGHT':
      return 'Turn right';
    case 'TURN_SLIGHT_LEFT':
      return 'Keep slight left';
    case 'TURN_SLIGHT_RIGHT':
      return 'Keep slight right';
    case 'TURN_SHARP_LEFT':
      return 'Make a sharp left turn';
    case 'TURN_SHARP_RIGHT':
      return 'Make a sharp right turn';
    case 'UTURN_LEFT':
    case 'UTURN_RIGHT':
      return 'Make a U-turn';
    case 'ROUNDABOUT_LEFT':
    case 'ROUNDABOUT_RIGHT':
      return 'Continue through roundabout';
    case 'DEPART':
      return 'Depart toward route';
    case 'ARRIVE':
      return 'Arrive at destination';
    default:
      return 'Continue straight';
  }
}

function getDefaultFallbackModes(
  primary: ScooterTravelMode
): ScooterTravelMode[] {
  if (primary === 'TWO_WHEELER') {
    return ['BICYCLE', 'DRIVE'];
  }
  if (primary === 'BICYCLE') {
    return ['DRIVE'];
  }
  return [];
}

/**
 * Builds the JSON request body for Google Routes API v2 `directions/v2:computeRoutes`.
 */
export function buildRoutesApiRequestBody(params: {
  origin: RouteCoordinate;
  destination: RouteCoordinate | string;
  travelMode?: ScooterTravelMode;
}): Record<string, unknown> {
  const travelMode = params.travelMode ?? DEFAULT_TRAVEL_MODE;
  const destinationWaypoint =
    typeof params.destination === 'string'
      ? { address: params.destination }
      : {
          location: {
            latLng: {
              latitude: params.destination.latitude,
              longitude: params.destination.longitude,
            },
          },
        };

  return {
    origin: {
      location: {
        latLng: {
          latitude: params.origin.latitude,
          longitude: params.origin.longitude,
        },
      },
    },
    destination: destinationWaypoint,
    travelMode,
    polylineQuality: 'HIGH_QUALITY',
    polylineEncoding: 'ENCODED_POLYLINE',
    computeAlternativeRoutes: false,
    languageCode: 'en-US',
    units: 'METRIC',
  };
}

/**
 * Parses a Google Routes API v2 response payload into a normalized ComputedRoute.
 */
export function parseRoutesApiResponse(
  payload: GoogleComputeRoutesResponse,
  context: {
    origin: RouteCoordinate;
    destination: RouteCoordinate | string;
    destinationLabel?: string;
    computedAtMs: number;
  }
): ComputedRoute {
  const primaryRoute = payload.routes?.[0];
  if (!primaryRoute) {
    throw new Error('Google Routes API returned no routes');
  }

  let polyline = decodePolyline(
    primaryRoute.polyline?.encodedPolyline ?? ''
  );

  const steps: RouteStep[] = [];
  const legs = primaryRoute.legs ?? [];
  let previousStepEnd: RouteCoordinate = context.origin;

  for (const leg of legs) {
    for (const rawStep of leg.steps ?? []) {
      const stepPolyline = decodePolyline(
        rawStep.polyline?.encodedPolyline ?? ''
      );
      const maneuver =
        rawStep.navigationInstruction?.maneuver ?? 'STRAIGHT';
      const instruction =
        rawStep.navigationInstruction?.instructions?.trim() ||
        formatManeuverFallback(maneuver);

      const stepFirstPoint = stepPolyline[0];
      const stepLastPoint =
        stepPolyline.length > 0
          ? stepPolyline[stepPolyline.length - 1]
          : undefined;

      const startLocation =
        extractLatLng(rawStep.startLocation) ??
        stepFirstPoint ??
        previousStepEnd;
      const endLocation =
        extractLatLng(rawStep.endLocation) ??
        stepLastPoint ??
        (typeof context.destination === 'string'
          ? startLocation
          : context.destination);

      const stepDistance =
        typeof rawStep.distanceMeters === 'number' &&
        Number.isFinite(rawStep.distanceMeters)
          ? rawStep.distanceMeters
          : Math.round(haversineDistanceMeters(startLocation, endLocation));

      const stepDuration = parseGoogleDurationSeconds(rawStep.staticDuration);

      steps.push({
        instruction,
        maneuver,
        distanceMeters: stepDistance,
        durationSeconds: stepDuration,
        startLocation,
        endLocation,
      });

      previousStepEnd = endLocation;

      if (
        !primaryRoute.polyline?.encodedPolyline &&
        stepPolyline.length > 0
      ) {
        for (const pt of stepPolyline) {
          const prev = polyline[polyline.length - 1];
          if (
            !prev ||
            prev.latitude !== pt.latitude ||
            prev.longitude !== pt.longitude
          ) {
            polyline.push(pt);
          }
        }
      }
    }
  }

  const firstLeg = legs[0];
  const lastLeg = legs.length > 0 ? legs[legs.length - 1] : undefined;
  const resolvedOrigin =
    extractLatLng(firstLeg?.startLocation) ?? context.origin;
  const lastPolylinePoint =
    polyline.length > 0 ? polyline[polyline.length - 1] : undefined;
  const resolvedDestination =
    typeof context.destination !== 'string'
      ? context.destination
      : extractLatLng(lastLeg?.endLocation) ??
        lastPolylinePoint ??
        previousStepEnd;

  if (polyline.length === 0) {
    polyline = [resolvedOrigin, resolvedDestination];
  }

  const stepDistanceSum = steps.reduce((acc, s) => acc + s.distanceMeters, 0);
  const stepDurationSum = steps.reduce((acc, s) => acc + s.durationSeconds, 0);

  const distanceMeters =
    typeof primaryRoute.distanceMeters === 'number' &&
    Number.isFinite(primaryRoute.distanceMeters)
      ? primaryRoute.distanceMeters
      : stepDistanceSum > 0
        ? stepDistanceSum
        : Math.round(computePolylineLengthMeters(polyline));

  const parsedRouteDuration = parseGoogleDurationSeconds(primaryRoute.duration);
  const durationSeconds =
    parsedRouteDuration > 0
      ? parsedRouteDuration
      : stepDurationSum > 0
        ? stepDurationSum
        : Math.max(60, Math.round(distanceMeters / 5.5));

  if (steps.length === 0) {
    steps.push({
      instruction: `Head toward ${
        context.destinationLabel ?? 'destination'
      }`,
      maneuver: 'DEPART',
      distanceMeters,
      durationSeconds,
      startLocation: resolvedOrigin,
      endLocation: resolvedDestination,
    });
  }

  const destinationLabel =
    context.destinationLabel?.trim() ||
    (typeof context.destination === 'string'
      ? context.destination.trim()
      : 'Selected Destination');

  return {
    destinationLabel: destinationLabel || 'Selected Destination',
    origin: resolvedOrigin,
    destination: resolvedDestination,
    polyline,
    distanceMeters,
    durationSeconds,
    steps,
    source: 'google-routes-api',
    computedAtMs: context.computedAtMs,
  };
}

function hashStringToUnit(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0xffffffff;
}

function resolveOfflineDestination(
  origin: RouteCoordinate,
  destination: RouteCoordinate | string,
  explicitLabel?: string
): { coordinate: RouteCoordinate; label: string } {
  if (typeof destination !== 'string') {
    return {
      coordinate: destination,
      label: explicitLabel?.trim() || 'Pinned Destination',
    };
  }

  const query = destination.trim();
  const normalized = query.toLowerCase();
  const presets = getPresetDestinations(origin);

  const matchedPreset = presets.find(
    (preset) =>
      preset.id.toLowerCase() === normalized ||
      preset.label.toLowerCase() === normalized ||
      (normalized.length >= 3 &&
        preset.label.toLowerCase().includes(normalized))
  );

  if (matchedPreset) {
    return {
      coordinate: matchedPreset.coordinate,
      label: explicitLabel?.trim() || matchedPreset.label,
    };
  }

  // Deterministic pseudo-random offset (1.8 km - 4.4 km) for arbitrary text queries offline
  const u1 = hashStringToUnit(normalized || 'demo-route');
  const u2 = hashStringToUnit(`${normalized}:bearing`);
  const distanceKm = 1.8 + u1 * 2.6;
  const bearingRad = u2 * Math.PI * 2;
  const cosLat = Math.max(0.2, Math.cos((origin.latitude * Math.PI) / 180));

  const dNorthKm = Math.cos(bearingRad) * distanceKm;
  const dEastKm = Math.sin(bearingRad) * distanceKm;

  return {
    coordinate: {
      latitude: origin.latitude + dNorthKm / 111.32,
      longitude: origin.longitude + dEastKm / (111.32 * cosLat),
    },
    label: explicitLabel?.trim() || query || 'Demo Destination',
  };
}

function interpolateSegment(
  start: RouteCoordinate,
  end: RouteCoordinate,
  subdivisions: number
): RouteCoordinate[] {
  const pts: RouteCoordinate[] = [];
  for (let i = 0; i <= subdivisions; i += 1) {
    const t = i / subdivisions;
    pts.push({
      latitude: start.latitude + t * (end.latitude - start.latitude),
      longitude: start.longitude + t * (end.longitude - start.longitude),
    });
  }
  return pts;
}

/**
 * Generates a realistic multi-turn scooter demo route locally when no API key is set
 * or when operating offline.
 */
export function generateOfflineDemoRoute(params: {
  origin: RouteCoordinate;
  destination: RouteCoordinate | string;
  destinationLabel?: string;
  nowMs?: () => number;
}): ComputedRoute {
  const nowFn = params.nowMs ?? Date.now;
  const { origin } = params;
  const resolved = resolveOfflineDestination(
    origin,
    params.destination,
    params.destinationLabel
  );
  const target = resolved.coordinate;

  const directDistance = haversineDistanceMeters(origin, target);
  if (directDistance < 30) {
    return {
      destinationLabel: resolved.label,
      origin,
      destination: target,
      polyline: [origin, target],
      distanceMeters: Math.round(directDistance),
      durationSeconds: Math.max(10, Math.round(directDistance / 4)),
      steps: [
        {
          instruction: `Arrive at ${resolved.label}`,
          maneuver: 'ARRIVE',
          distanceMeters: Math.round(directDistance),
          durationSeconds: Math.max(10, Math.round(directDistance / 4)),
          startLocation: origin,
          endLocation: target,
        },
      ],
      source: 'offline-demo',
      computedAtMs: nowFn(),
    };
  }

  const dLat = target.latitude - origin.latitude;
  const dLon = target.longitude - origin.longitude;

  // Build realistic street-grid style bends between origin and destination
  const wp1: RouteCoordinate = {
    latitude: origin.latitude + dLat * 0.28 + dLon * 0.08,
    longitude: origin.longitude + dLon * 0.14 - dLat * 0.08,
  };
  const wp2: RouteCoordinate = {
    latitude: origin.latitude + dLat * 0.62 - dLon * 0.06,
    longitude: origin.longitude + dLon * 0.56 + dLat * 0.06,
  };
  const wp3: RouteCoordinate = {
    latitude: origin.latitude + dLat * 0.85 + dLon * 0.03,
    longitude: origin.longitude + dLon * 0.88 - dLat * 0.03,
  };

  const waypoints: RouteCoordinate[] = [origin, wp1, wp2, wp3, target];
  const polyline: RouteCoordinate[] = [];

  for (let i = 0; i < waypoints.length - 1; i += 1) {
    const start = waypoints[i];
    const end = waypoints[i + 1];
    if (!start || !end) {
      continue;
    }
    const segPoints = interpolateSegment(start, end, 4);
    for (let j = i === 0 ? 0 : 1; j < segPoints.length; j += 1) {
      const pt = segPoints[j];
      if (pt) {
        polyline.push(pt);
      }
    }
  }

  const stepDefinitions: Array<{
    start: RouteCoordinate;
    end: RouteCoordinate;
    maneuver: string;
    instruction: string;
  }> = [
    {
      start: origin,
      end: wp1,
      maneuver: 'DEPART',
      instruction: 'Head along main bike corridor',
    },
    {
      start: wp1,
      end: wp2,
      maneuver: 'TURN_RIGHT',
      instruction: 'Turn onto protected scooter lane',
    },
    {
      start: wp2,
      end: wp3,
      maneuver: 'TURN_LEFT',
      instruction: 'Turn toward greenway avenue',
    },
    {
      start: wp3,
      end: target,
      maneuver: 'ARRIVE',
      instruction: `Arrive at ${resolved.label}`,
    },
  ];

  // ~20 km/h (5.556 m/s) scooter urban cruising speed + 15s intersection signal per leg
  const avgSpeedMps = 5.556;
  const steps: RouteStep[] = stepDefinitions.map((def) => {
    const dist = Math.max(10, Math.round(haversineDistanceMeters(def.start, def.end)));
    const dur = Math.max(10, Math.round(dist / avgSpeedMps) + 15);
    return {
      instruction: def.instruction,
      maneuver: def.maneuver,
      distanceMeters: dist,
      durationSeconds: dur,
      startLocation: def.start,
      endLocation: def.end,
    };
  });

  const distanceMeters = steps.reduce((sum, s) => sum + s.distanceMeters, 0);
  const durationSeconds = steps.reduce((sum, s) => sum + s.durationSeconds, 0);

  return {
    destinationLabel: resolved.label,
    origin,
    destination: target,
    polyline,
    distanceMeters,
    durationSeconds,
    steps,
    source: 'offline-demo',
    computedAtMs: nowFn(),
  };
}

/**
 * Computes a route using Google Routes API v2 when an API key is available, or falls back
 * cleanly to the built-in offline/demo route generator when unconfigured/offline.
 */
export async function computeRoute(
  request: ComputeRouteRequest
): Promise<ComputedRoute> {
  const nowFn = request.nowMs ?? Date.now;
  const apiKey = (request.apiKey ?? getEnvRoutesApiKey()).trim();

  if (request.forceOfflineDemo || apiKey.length === 0) {
    return generateOfflineDemoRoute({
      origin: request.origin,
      destination: request.destination,
      destinationLabel: request.destinationLabel,
      nowMs: nowFn,
    });
  }

  const fetchImpl = request.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    if (request.fallbackToOfflineOnError) {
      return generateOfflineDemoRoute({
        origin: request.origin,
        destination: request.destination,
        destinationLabel: request.destinationLabel,
        nowMs: nowFn,
      });
    }
    throw new Error('Fetch implementation unavailable for Google Routes API');
  }

  const primaryMode = request.travelMode ?? DEFAULT_TRAVEL_MODE;
  const fallbackModes =
    request.fallbackTravelModes ?? getDefaultFallbackModes(primaryMode);
  const candidateModes: ScooterTravelMode[] = [
    primaryMode,
    ...fallbackModes.filter((mode) => mode !== primaryMode),
  ];

  let lastError: Error | null = null;

  for (let i = 0; i < candidateModes.length; i += 1) {
    const mode = candidateModes[i];
    if (!mode) {
      continue;
    }
    const isLastCandidate = i === candidateModes.length - 1;

    try {
      const response = await fetchImpl(GOOGLE_ROUTES_COMPUTE_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': GOOGLE_ROUTES_FIELD_MASK,
        },
        body: JSON.stringify(
          buildRoutesApiRequestBody({
            origin: request.origin,
            destination: request.destination,
            travelMode: mode,
          })
        ),
      });

      const responseText = await response.text();
      let payload: GoogleComputeRoutesResponse = {};
      if (responseText.length > 0) {
        payload = JSON.parse(responseText) as GoogleComputeRoutesResponse;
      }

      if (!response.ok) {
        const apiMessage =
          payload.error?.message || `HTTP ${response.status} from Routes API`;
        const canRetryMode =
          !isLastCandidate &&
          (response.status === 400 || response.status === 404);
        lastError = new Error(apiMessage);
        if (canRetryMode) {
          continue;
        }
        throw lastError;
      }

      if (!payload.routes || payload.routes.length === 0) {
        lastError = new Error(
          `No routes found for travel mode ${mode}`
        );
        if (!isLastCandidate) {
          continue;
        }
        throw lastError;
      }

      return parseRoutesApiResponse(payload, {
        origin: request.origin,
        destination: request.destination,
        destinationLabel: request.destinationLabel,
        computedAtMs: nowFn(),
      });
    } catch (error) {
      lastError =
        error instanceof Error ? error : new Error('Unknown routing failure');
      if (!isLastCandidate) {
        continue;
      }
    }
  }

  if (request.fallbackToOfflineOnError) {
    return generateOfflineDemoRoute({
      origin: request.origin,
      destination: request.destination,
      destinationLabel: request.destinationLabel,
      nowMs: nowFn,
    });
  }

  throw lastError ?? new Error('Unable to compute route');
}

export interface RerouteGuardConfig {
  /** Off-route distance threshold in meters (strictly > threshold triggers). Default: 35 */
  offRouteThresholdMeters?: number;
  /** Minimum cooldown between reroutes in milliseconds. Default: 20_000 */
  cooldownMs?: number;
  /** Consecutive off-route samples required before triggering. Default: 1 */
  consecutiveOffRouteSamples?: number;
}

export interface RerouteDecision {
  shouldReroute: boolean;
  reason:
    | 'off-route-reroute'
    | 'on-route'
    | 'cooldown-active'
    | 'no-active-route'
    | 'insufficient-samples';
  distanceFromRouteMeters: number;
  cooldownRemainingMs: number;
}

/**
 * Throttles automatic reroutes by requiring both a minimum off-route deviation (> 35m default)
 * and a minimum cooldown window (>= 20s default) between Google Routes API requests.
 */
export class RerouteGuard {
  readonly offRouteThresholdMeters: number;
  readonly cooldownMs: number;
  readonly consecutiveOffRouteSamples: number;

  private lastRerouteAtMs: number | null = null;
  private consecutiveOffRouteCount = 0;

  constructor(config: RerouteGuardConfig = {}) {
    this.offRouteThresholdMeters =
      typeof config.offRouteThresholdMeters === 'number' &&
      Number.isFinite(config.offRouteThresholdMeters) &&
      config.offRouteThresholdMeters >= 0
        ? config.offRouteThresholdMeters
        : 35;

    this.cooldownMs =
      typeof config.cooldownMs === 'number' &&
      Number.isFinite(config.cooldownMs) &&
      config.cooldownMs >= 0
        ? config.cooldownMs
        : 20_000;

    this.consecutiveOffRouteSamples =
      typeof config.consecutiveOffRouteSamples === 'number' &&
      Number.isFinite(config.consecutiveOffRouteSamples) &&
      config.consecutiveOffRouteSamples >= 1
        ? Math.floor(config.consecutiveOffRouteSamples)
        : 1;
  }

  evaluate(
    position: RouteCoordinate,
    polyline: readonly RouteCoordinate[],
    nowMs: number = Date.now(),
    options?: { commit?: boolean }
  ): RerouteDecision {
    if (polyline.length < 2) {
      this.consecutiveOffRouteCount = 0;
      return {
        shouldReroute: false,
        reason: 'no-active-route',
        distanceFromRouteMeters: 0,
        cooldownRemainingMs: 0,
      };
    }

    const distanceFromRouteMeters = distanceToPolylineMeters(position, polyline);
    const cooldownRemainingMs =
      this.lastRerouteAtMs === null
        ? 0
        : Math.max(0, this.cooldownMs - Math.max(0, nowMs - this.lastRerouteAtMs));

    if (distanceFromRouteMeters <= this.offRouteThresholdMeters) {
      this.consecutiveOffRouteCount = 0;
      return {
        shouldReroute: false,
        reason: 'on-route',
        distanceFromRouteMeters,
        cooldownRemainingMs,
      };
    }

    this.consecutiveOffRouteCount += 1;

    if (cooldownRemainingMs > 0) {
      return {
        shouldReroute: false,
        reason: 'cooldown-active',
        distanceFromRouteMeters,
        cooldownRemainingMs,
      };
    }

    if (this.consecutiveOffRouteCount < this.consecutiveOffRouteSamples) {
      return {
        shouldReroute: false,
        reason: 'insufficient-samples',
        distanceFromRouteMeters,
        cooldownRemainingMs: 0,
      };
    }

    if (options?.commit !== false) {
      this.lastRerouteAtMs = nowMs;
      this.consecutiveOffRouteCount = 0;
    }

    return {
      shouldReroute: true,
      reason: 'off-route-reroute',
      distanceFromRouteMeters,
      cooldownRemainingMs: 0,
    };
  }

  shouldReroute(
    position: RouteCoordinate,
    polyline: readonly RouteCoordinate[],
    nowMs: number = Date.now()
  ): boolean {
    return this.evaluate(position, polyline, nowMs).shouldReroute;
  }

  recordReroute(nowMs: number = Date.now()): void {
    this.lastRerouteAtMs = nowMs;
    this.consecutiveOffRouteCount = 0;
  }

  reset(): void {
    this.lastRerouteAtMs = null;
    this.consecutiveOffRouteCount = 0;
  }

  getLastRerouteAtMs(): number | null {
    return this.lastRerouteAtMs;
  }

  getConsecutiveOffRouteCount(): number {
    return this.consecutiveOffRouteCount;
  }
}
