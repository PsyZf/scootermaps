import type { RouteCoordinate } from '../storage/types';

export interface RouteStep {
  instruction: string;
  maneuver: string;
  distanceMeters: number;
  durationSeconds: number;
  startLocation: RouteCoordinate;
  endLocation: RouteCoordinate;
}

export interface ComputedRoute {
  destinationLabel: string;
  origin: RouteCoordinate;
  destination: RouteCoordinate;
  polyline: RouteCoordinate[];
  distanceMeters: number;
  durationSeconds: number;
  steps: RouteStep[];
  source: 'google-routes-api' | 'offline-demo';
  computedAtMs: number;
}

export interface RangeAssessment {
  status: 'ok' | 'tight' | 'insufficient' | 'unknown';
  remainingRouteKm: number;
  estimatedRangeKm: number | null;
  marginKm: number | null;
  message: string;
}

export interface HudBounds {
  containerWidth: number;
  containerHeight: number;
  cardWidth: number;
  cardHeight: number;
  topInset: number;
  bottomInset: number;
  edgePadding: number;
}

export type CardinalDirection =
  | 'N'
  | 'NE'
  | 'E'
  | 'SE'
  | 'S'
  | 'SW'
  | 'W'
  | 'NW';

export interface OfflineBearingInfo {
  bearingDegrees: number;
  cardinal: CardinalDirection;
  distanceMeters: number;
  estimatedMinutesAt18Kmh: number;
}
