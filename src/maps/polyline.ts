import type { RouteCoordinate } from '../storage/types';

export const EARTH_RADIUS_METERS = 6_371_000;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Decodes a Google Encoded Polyline string into RouteCoordinate points.
 * Uses 1e5 precision by default (Google Encoded Polyline Algorithm Format).
 */
export function decodePolyline(
  encoded: string,
  precision = 1e5
): RouteCoordinate[] {
  if (!encoded || precision <= 0) {
    return [];
  }

  const coordinates: RouteCoordinate[] = [];
  const length = encoded.length;
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < length) {
    let shift = 0;
    let result = 0;
    let byte = 0;

    do {
      if (index >= length) {
        return coordinates;
      }
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);

    const deltaLat = (result & 1) !== 0 ? ~(result >>> 1) : result >>> 1;
    lat += deltaLat;

    shift = 0;
    result = 0;

    do {
      if (index >= length) {
        return coordinates;
      }
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);

    const deltaLng = (result & 1) !== 0 ? ~(result >>> 1) : result >>> 1;
    lng += deltaLng;

    coordinates.push({
      latitude: lat / precision,
      longitude: lng / precision,
    });
  }

  return coordinates;
}

function encodeSignedValue(value: number): string {
  let shifted = value < 0 ? ~(value << 1) : value << 1;
  let output = '';

  while (shifted >= 0x20) {
    output += String.fromCharCode((0x20 | (shifted & 0x1f)) + 63);
    shifted >>>= 5;
  }

  output += String.fromCharCode(shifted + 63);
  return output;
}

/**
 * Encodes RouteCoordinate points using Google Encoded Polyline Algorithm Format.
 */
export function encodePolyline(
  coordinates: readonly RouteCoordinate[],
  precision = 1e5
): string {
  if (coordinates.length === 0 || precision <= 0) {
    return '';
  }

  let lastLat = 0;
  let lastLng = 0;
  let result = '';

  for (const coord of coordinates) {
    const latInt = Math.round(coord.latitude * precision);
    const lngInt = Math.round(coord.longitude * precision);

    result += encodeSignedValue(latInt - lastLat);
    result += encodeSignedValue(lngInt - lastLng);

    lastLat = latInt;
    lastLng = lngInt;
  }

  return result;
}

/**
 * Computes great-circle distance between two coordinates in meters via Haversine.
 */
export function haversineDistanceMeters(
  a: RouteCoordinate,
  b: RouteCoordinate
): number {
  if (a.latitude === b.latitude && a.longitude === b.longitude) {
    return 0;
  }

  const dLat = toRadians(b.latitude - a.latitude);
  const dLon = toRadians(b.longitude - a.longitude);
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);

  const h =
    sinDLat * sinDLat +
    Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;

  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return EARTH_RADIUS_METERS * c;
}

function closestPointOnSegment(
  point: RouteCoordinate,
  start: RouteCoordinate,
  end: RouteCoordinate
): RouteCoordinate {
  if (start.latitude === end.latitude && start.longitude === end.longitude) {
    return start;
  }

  // Local tangent-plane projection centered at the query point for accurate segment projection
  const metersPerDegLat = (Math.PI / 180) * EARTH_RADIUS_METERS;
  const metersPerDegLon = Math.max(
    1e-6,
    metersPerDegLat * Math.cos(toRadians(point.latitude))
  );

  const ax = (start.longitude - point.longitude) * metersPerDegLon;
  const ay = (start.latitude - point.latitude) * metersPerDegLat;
  const bx = (end.longitude - point.longitude) * metersPerDegLon;
  const by = (end.latitude - point.latitude) * metersPerDegLat;

  const abx = bx - ax;
  const aby = by - ay;
  const abLenSq = abx * abx + aby * aby;

  if (abLenSq <= 1e-12) {
    return start;
  }

  const tRaw = -(ax * abx + ay * aby) / abLenSq;
  const t = Math.max(0, Math.min(1, tRaw));

  return {
    latitude: start.latitude + t * (end.latitude - start.latitude),
    longitude: start.longitude + t * (end.longitude - start.longitude),
  };
}

/**
 * Shortest great-circle distance in meters from a point to a polyline segment [start, end].
 */
export function distancePointToSegmentMeters(
  point: RouteCoordinate,
  start: RouteCoordinate,
  end: RouteCoordinate
): number {
  const closest = closestPointOnSegment(point, start, end);
  return haversineDistanceMeters(point, closest);
}

/**
 * Shortest great-circle distance in meters from a point to any segment of a polyline.
 * Returns Infinity if the polyline has no points.
 */
export function distanceToPolylineMeters(
  point: RouteCoordinate,
  polyline: readonly RouteCoordinate[]
): number {
  if (polyline.length === 0) {
    return Infinity;
  }

  const first = polyline[0];
  if (!first) {
    return Infinity;
  }
  if (polyline.length === 1) {
    return haversineDistanceMeters(point, first);
  }

  let minDistance = Infinity;
  for (let i = 0; i < polyline.length - 1; i += 1) {
    const start = polyline[i];
    const end = polyline[i + 1];
    if (!start || !end) {
      continue;
    }
    const dist = distancePointToSegmentMeters(point, start, end);
    if (dist < minDistance) {
      minDistance = dist;
    }
  }

  return minDistance;
}

/**
 * Sums total length along a polyline in meters.
 */
export function computePolylineLengthMeters(
  polyline: readonly RouteCoordinate[]
): number {
  if (polyline.length < 2) {
    return 0;
  }

  let total = 0;
  for (let i = 0; i < polyline.length - 1; i += 1) {
    const a = polyline[i];
    const b = polyline[i + 1];
    if (a && b) {
      total += haversineDistanceMeters(a, b);
    }
  }
  return total;
}

/**
 * Estimates remaining distance along a route polyline from the rider's closest point on the route.
 */
export function estimateRemainingRouteMeters(
  position: RouteCoordinate,
  polyline: readonly RouteCoordinate[]
): number {
  if (polyline.length === 0) {
    return 0;
  }
  const first = polyline[0];
  if (!first) {
    return 0;
  }
  if (polyline.length === 1) {
    return haversineDistanceMeters(position, first);
  }

  let bestSegIndex = 0;
  let bestPoint: RouteCoordinate = first;
  let bestDistance = Infinity;

  for (let i = 0; i < polyline.length - 1; i += 1) {
    const start = polyline[i];
    const end = polyline[i + 1];
    if (!start || !end) {
      continue;
    }
    const candidate = closestPointOnSegment(position, start, end);
    const dist = haversineDistanceMeters(position, candidate);
    if (dist < bestDistance) {
      bestDistance = dist;
      bestSegIndex = i;
      bestPoint = candidate;
    }
  }

  const segEnd = polyline[bestSegIndex + 1];
  if (!segEnd) {
    return 0;
  }

  let remaining = haversineDistanceMeters(bestPoint, segEnd);
  for (let i = bestSegIndex + 1; i < polyline.length - 1; i += 1) {
    const a = polyline[i];
    const b = polyline[i + 1];
    if (a && b) {
      remaining += haversineDistanceMeters(a, b);
    }
  }

  return remaining;
}
