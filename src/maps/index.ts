export type {
  CardinalDirection,
  ComputedRoute,
  HudBounds,
  OfflineBearingInfo,
  RangeAssessment,
  RouteStep,
} from './types';

export {
  bearingToCardinal,
  computeOfflineBearing,
} from './compass';

export {
  EARTH_RADIUS_METERS,
  computePolylineLengthMeters,
  decodePolyline,
  distancePointToSegmentMeters,
  distanceToPolylineMeters,
  encodePolyline,
  estimateRemainingRouteMeters,
  haversineDistanceMeters,
} from './polyline';

export {
  DEFAULT_ORIGIN,
  DEFAULT_TRAVEL_MODE,
  GOOGLE_ROUTES_COMPUTE_URL,
  GOOGLE_ROUTES_FIELD_MASK,
  PRESET_DESTINATIONS,
  RerouteGuard,
  buildRoutesApiRequestBody,
  computeRoute,
  generateOfflineDemoRoute,
  getPresetDestinations,
  parseGoogleDurationSeconds,
  parseRoutesApiResponse,
} from './routesService';
export type {
  ComputeRouteRequest,
  GoogleComputeRoutesResponse,
  GoogleLatLngPayload,
  GoogleLocationWrapper,
  GoogleRouteLegPayload,
  GoogleRoutePayload,
  GoogleRouteStepPayload,
  PresetDestination,
  RerouteDecision,
  RerouteGuardConfig,
  ScooterTravelMode,
} from './routesService';

export {
  KM_TO_MILES,
  METERS_TO_FEET,
  assessRouteRange,
  convertDistance,
  convertSpeed,
  formatDistance,
  formatDurationEta,
  formatSpeed,
  formatStepDistance,
} from './rangeAnalyzer';
export type { DistanceUnit } from './rangeAnalyzer';

export {
  clampHudPosition,
  getDefaultHudPosition,
  getHudSafeRect,
  snapHudToNearestCorner,
} from './hudMath';
export type { HudPosition, HudSafeRect } from './hudMath';
