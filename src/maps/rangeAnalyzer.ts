import type { RangeAssessment } from './types';

export type DistanceUnit = 'km' | 'mi';

export const KM_TO_MILES = 0.621371192237334;
export const METERS_TO_FEET = 3.280839895013123;

function sanitizeNonNegative(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return value;
}

function roundToMilli(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Converts a distance in kilometers into the requested display unit ('km' or 'mi').
 */
export function convertDistance(km: number, unit: DistanceUnit): number {
  const safeKm = sanitizeNonNegative(km);
  return unit === 'mi' ? safeKm * KM_TO_MILES : safeKm;
}

/**
 * Converts a speed in km/h into km/h or mph.
 */
export function convertSpeed(kmh: number, unit: DistanceUnit): number {
  const safeKmh = sanitizeNonNegative(kmh);
  return unit === 'mi' ? safeKmh * KM_TO_MILES : safeKmh;
}

/**
 * Formats a kilometer distance into 'km' or 'mi' with configurable decimal places.
 */
export function formatDistance(
  km: number,
  unit: DistanceUnit,
  decimals = 1
): string {
  const converted = convertDistance(km, unit);
  const safeDecimals = Math.max(0, Math.min(4, Math.floor(decimals)));
  return `${converted.toFixed(safeDecimals)} ${unit}`;
}

/**
 * Formats a speed in km/h into 'km/h' or 'mph'.
 */
export function formatSpeed(kmh: number, unit: DistanceUnit): string {
  const converted = convertSpeed(kmh, unit);
  const suffix = unit === 'mi' ? 'mph' : 'km/h';
  return `${Math.round(converted)} ${suffix}`;
}

/**
 * Formats a short turn-by-turn maneuver distance in m/km or ft/mi.
 */
export function formatStepDistance(meters: number, unit: DistanceUnit): string {
  const safeMeters = sanitizeNonNegative(meters);
  if (safeMeters === 0) {
    return unit === 'mi' ? '0 ft' : '0 m';
  }

  if (unit === 'mi') {
    const miles = (safeMeters / 1000) * KM_TO_MILES;
    if (miles < 0.1) {
      const feet = Math.round((safeMeters * METERS_TO_FEET) / 10) * 10;
      return `${Math.max(10, feet)} ft`;
    }
    return `${miles.toFixed(1)} mi`;
  }

  if (safeMeters < 1000) {
    const roundedMeters = Math.round(safeMeters / 10) * 10;
    return `${Math.max(10, roundedMeters)} m`;
  }

  return `${(safeMeters / 1000).toFixed(1)} km`;
}

/**
 * Formats a duration in seconds into a concise ETA string (e.g. "14 min" or "1h 12m").
 */
export function formatDurationEta(durationSeconds: number): string {
  const safeSeconds = sanitizeNonNegative(durationSeconds);
  const totalMinutes = Math.max(1, Math.round(safeSeconds / 60));

  if (safeSeconds === 0) {
    return '0 min';
  }

  if (totalMinutes < 60) {
    return `${totalMinutes} min`;
  }

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

/**
 * Evaluates whether the scooter's estimated remaining range covers the remaining route
 * plus the rider's preferred reserve margin.
 */
export function assessRouteRange(
  remainingRouteKm: number,
  estimatedRangeKm: number | null,
  reserveMarginKm: number,
  unit: DistanceUnit = 'km'
): RangeAssessment {
  const safeRemainingKm = roundToMilli(sanitizeNonNegative(remainingRouteKm));
  const safeReserveKm = roundToMilli(sanitizeNonNegative(reserveMarginKm));

  if (
    estimatedRangeKm === null ||
    !Number.isFinite(estimatedRangeKm) ||
    estimatedRangeKm < 0
  ) {
    return {
      status: 'unknown',
      remainingRouteKm: safeRemainingKm,
      estimatedRangeKm: null,
      marginKm: null,
      message: 'Range unknown — telemetry unavailable',
    };
  }

  const safeRangeKm = roundToMilli(estimatedRangeKm);
  const marginKm = roundToMilli(safeRangeKm - safeRemainingKm);

  if (marginKm < 0) {
    return {
      status: 'insufficient',
      remainingRouteKm: safeRemainingKm,
      estimatedRangeKm: safeRangeKm,
      marginKm,
      message: `Insufficient range — short by ${formatDistance(
        Math.abs(marginKm),
        unit
      )}`,
    };
  }

  if (marginKm < safeReserveKm) {
    return {
      status: 'tight',
      remainingRouteKm: safeRemainingKm,
      estimatedRangeKm: safeRangeKm,
      marginKm,
      message: `Tight range — ${formatDistance(marginKm, unit)} reserve left`,
    };
  }

  return {
    status: 'ok',
    remainingRouteKm: safeRemainingKm,
    estimatedRangeKm: safeRangeKm,
    marginKm,
    message: `Range OK — +${formatDistance(marginKm, unit)} reserve`,
  };
}
