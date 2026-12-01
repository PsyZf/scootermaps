export interface GpxPoint {
  latitude: number;
  longitude: number;
  elevationM: number | null;
  timestampMs: number | null;
  timeIso: string | null;
  speedKmh: number;
  speedSource: 'extension' | 'computed' | 'none';
  cumulativeDistanceKm: number;
}

export interface GpxBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export interface GpxRideStats {
  distanceKm: number;
  durationSeconds: number;
  maxSpeedKmh: number;
  avgSpeedKmh: number;
  elevationGainM: number;
  pointCount: number;
  bounds: GpxBounds | null;
}

export interface ParsedGpxRide {
  name: string;
  description: string;
  points: GpxPoint[];
  stats: GpxRideStats;
}

export function parseGpx(xmlText: string): ParsedGpxRide;

export function haversineDistanceKm(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number }
): number;

export function unescapeXml(value: string): string;

export const SAMPLE_NINEBOT_GPX: string;
