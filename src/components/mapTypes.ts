import type { ComputedRoute } from '../maps/types';
import type { RouteCoordinate } from '../storage/types';
import type { ScooterBrandId } from '../telemetry/types';

export interface LiveRiderMarker {
  id: string;
  label: string;
  brand: ScooterBrandId;
  coordinate: RouteCoordinate;
  speedKmh: number;
  updatedAtMs: number;
  isDemo?: boolean;
}

export interface MapCanvasEdgeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface MapCanvasProps {
  /** Current rider/scooter position */
  riderLocation: RouteCoordinate | null;
  /** Optional rider heading in degrees (0 = North) */
  riderHeadingDeg?: number | null;
  /** Active computed route to display */
  route: ComputedRoute | null;
  /** Optional recorded trip breadcrumb trail */
  breadcrumbCoordinates?: readonly RouteCoordinate[];
  /** Optional slow-updating nearby Waze-style scooter riders */
  liveRiders?: readonly LiveRiderMarker[];
  /** High-contrast dark/night styling toggle */
  highContrastMap?: boolean;
  /** Whether the camera follows riderLocation updates */
  followRider?: boolean;
  /** Triggered on long-press (native) or map tap/pin (web) to set destination */
  onSelectCoordinate?: (coordinate: RouteCoordinate) => void;
  /** Triggered when user taps the Recenter button */
  onRecenterPress?: () => void;
  /** Padding inside the map viewport for route fitting */
  edgeInsets?: MapCanvasEdgeInsets;
}

export interface CustomMapStyleElement {
  featureType?: string;
  elementType?: string;
  stylers: Array<Record<string, string | number | boolean>>;
}

/**
 * High-contrast dark/night Google Maps style designed for rider legibility and glare reduction.
 */
export const HIGH_CONTRAST_DARK_MAP_STYLE: CustomMapStyleElement[] = [
  { elementType: 'geometry', stylers: [{ color: '#0e1621' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0a0f16' }, { weight: 3 }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#9fb3c8' }] },
  {
    featureType: 'administrative.locality',
    elementType: 'labels.text.fill',
    stylers: [{ color: '#e2e8f0' }],
  },
  {
    featureType: 'poi',
    elementType: 'labels',
    stylers: [{ visibility: 'off' }],
  },
  {
    featureType: 'poi.park',
    elementType: 'geometry',
    stylers: [{ color: '#11241e' }],
  },
  {
    featureType: 'road',
    elementType: 'geometry',
    stylers: [{ color: '#243447' }],
  },
  {
    featureType: 'road',
    elementType: 'geometry.stroke',
    stylers: [{ color: '#121b26' }],
  },
  {
    featureType: 'road',
    elementType: 'labels.text.fill',
    stylers: [{ color: '#cbd5e1' }],
  },
  {
    featureType: 'road.arterial',
    elementType: 'geometry',
    stylers: [{ color: '#334861' }],
  },
  {
    featureType: 'road.highway',
    elementType: 'geometry',
    stylers: [{ color: '#475f7d' }],
  },
  {
    featureType: 'road.highway',
    elementType: 'geometry.stroke',
    stylers: [{ color: '#1e293b' }],
  },
  {
    featureType: 'transit',
    elementType: 'geometry',
    stylers: [{ color: '#1a2636' }],
  },
  {
    featureType: 'water',
    elementType: 'geometry',
    stylers: [{ color: '#070c14' }],
  },
  {
    featureType: 'water',
    elementType: 'labels.text.fill',
    stylers: [{ color: '#475569' }],
  },
];
