import type { RouteCoordinate } from '../storage/types';
import { haversineDistanceMeters } from './polyline';
import type { CardinalDirection, OfflineBearingInfo } from './types';

const CARDINAL_DIRECTIONS: readonly CardinalDirection[] = [
  'N',
  'NE',
  'E',
  'SE',
  'S',
  'SW',
  'W',
  'NW',
];

// 18 km/h = 18,000 meters / 60 minutes = 300 meters per minute
const METERS_PER_MINUTE_AT_18_KMH = 300;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Maps a bearing in degrees [0, 360) to an 8-point compass cardinal direction.
 */
export function bearingToCardinal(bearingDegrees: number): CardinalDirection {
  const normalized = ((bearingDegrees % 360) + 360) % 360;
  const sector = Math.floor(((normalized + 22.5) % 360) / 45);
  return CARDINAL_DIRECTIONS[sector] ?? 'N';
}

/**
 * Computes forward great-circle bearing (0..360 deg), 8-point cardinal direction,
 * straight-line Haversine distance, and estimated riding time at 18 km/h.
 */
export function computeOfflineBearing(
  from: RouteCoordinate,
  to: RouteCoordinate
): OfflineBearingInfo {
  const distanceMeters = haversineDistanceMeters(from, to);

  if (
    distanceMeters === 0 ||
    (from.latitude === to.latitude && from.longitude === to.longitude)
  ) {
    return {
      bearingDegrees: 0,
      cardinal: 'N',
      distanceMeters: 0,
      estimatedMinutesAt18Kmh: 0,
    };
  }

  const lat1 = toRadians(from.latitude);
  const lat2 = toRadians(to.latitude);
  const dLon = toRadians(to.longitude - from.longitude);

  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);

  const rawDegrees = (Math.atan2(y, x) * 180) / Math.PI;
  const wrapped = ((rawDegrees % 360) + 360) % 360;
  const bearingDegrees = wrapped >= 360 ? 0 : wrapped;

  return {
    bearingDegrees,
    cardinal: bearingToCardinal(bearingDegrees),
    distanceMeters,
    estimatedMinutesAt18Kmh:
      Math.round((distanceMeters / METERS_PER_MINUTE_AT_18_KMH) * 100) / 100,
  };
}
