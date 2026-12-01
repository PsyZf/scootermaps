import React, { useCallback, useMemo, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { DEFAULT_ORIGIN } from '../maps/routesService';
import type { RouteCoordinate } from '../storage/types';
import type { MapCanvasProps } from './mapTypes';

interface ViewportBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  centerLat: number;
  centerLon: number;
  cosLat: number;
}

function computeViewportBounds(
  coords: readonly RouteCoordinate[],
  zoomMultiplier: number
): ViewportBounds {
  const safeCoords = coords.length > 0 ? coords : [DEFAULT_ORIGIN];

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (const c of safeCoords) {
    if (c.latitude < minLat) minLat = c.latitude;
    if (c.latitude > maxLat) maxLat = c.latitude;
    if (c.longitude < minLon) minLon = c.longitude;
    if (c.longitude > maxLon) maxLon = c.longitude;
  }

  const centerLat = (minLat + maxLat) / 2;
  const centerLon = (minLon + maxLon) / 2;
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));

  const rawLatSpan = Math.max(0.012, maxLat - minLat);
  const rawLonSpan = Math.max(0.012 / cosLat, maxLon - minLon);

  const paddedLatSpan = (rawLatSpan * 1.45) / zoomMultiplier;
  const paddedLonSpan = (rawLonSpan * 1.45) / zoomMultiplier;

  return {
    minLat: centerLat - paddedLatSpan / 2,
    maxLat: centerLat + paddedLatSpan / 2,
    minLon: centerLon - paddedLonSpan / 2,
    maxLon: centerLon + paddedLonSpan / 2,
    centerLat,
    centerLon,
    cosLat,
  };
}

function projectCoord(
  coord: RouteCoordinate,
  bounds: ViewportBounds,
  width: number,
  height: number
): { x: number; y: number } {
  const padX = 56;
  const padY = 88;
  const usableW = Math.max(40, width - padX * 2);
  const usableH = Math.max(40, height - padY * 2);

  const latSpan = Math.max(1e-6, bounds.maxLat - bounds.minLat);
  const lonSpan = Math.max(1e-6, bounds.maxLon - bounds.minLon);

  // Uniform scale preserving true ground aspect ratio
  const scaleX = usableW / (lonSpan * bounds.cosLat);
  const scaleY = usableH / latSpan;
  const scale = Math.min(scaleX, scaleY);

  const cx = width / 2;
  const cy = height / 2;

  const dx = (coord.longitude - bounds.centerLon) * bounds.cosLat * scale;
  const dy = (coord.latitude - bounds.centerLat) * scale;

  return {
    x: cx + dx,
    y: cy - dy,
  };
}

function unprojectPoint(
  x: number,
  y: number,
  bounds: ViewportBounds,
  width: number,
  height: number
): RouteCoordinate {
  const padX = 56;
  const padY = 88;
  const usableW = Math.max(40, width - padX * 2);
  const usableH = Math.max(40, height - padY * 2);

  const latSpan = Math.max(1e-6, bounds.maxLat - bounds.minLat);
  const lonSpan = Math.max(1e-6, bounds.maxLon - bounds.minLon);

  const scaleX = usableW / (lonSpan * bounds.cosLat);
  const scaleY = usableH / latSpan;
  const scale = Math.min(scaleX, scaleY);

  const cx = width / 2;
  const cy = height / 2;

  const dLon = (x - cx) / (scale * bounds.cosLat);
  const dLat = (cy - y) / scale;

  return {
    latitude: bounds.centerLat + dLat,
    longitude: bounds.centerLon + dLon,
  };
}

/**
 * Interactive Web/SVG fallback for MapCanvas so web previews work cleanly
 * without native Google Maps crashes.
 */
export const MapCanvas: React.FC<MapCanvasProps> = ({
  riderLocation,
  riderHeadingDeg = 0,
  route,
  breadcrumbCoordinates,
  liveRiders = [],
  highContrastMap = false,
  onSelectCoordinate,
  onRecenterPress,
}) => {
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [zoomMultiplier, setZoomMultiplier] = useState(1);

  const effectiveRider = riderLocation ?? route?.origin ?? DEFAULT_ORIGIN;

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setSize({ width, height });
    }
  }, []);

  const allCoords = useMemo(() => {
    const list: RouteCoordinate[] = [effectiveRider];
    if (route) {
      list.push(route.origin, route.destination, ...route.polyline);
    }
    if (breadcrumbCoordinates) {
      list.push(...breadcrumbCoordinates);
    }
    return list;
  }, [breadcrumbCoordinates, effectiveRider, route]);

  const bounds = useMemo(
    () => computeViewportBounds(allCoords, zoomMultiplier),
    [allCoords, zoomMultiplier]
  );

  const routePointsAttr = useMemo(() => {
    if (!route || route.polyline.length < 2) {
      return '';
    }
    return route.polyline
      .map((coord) => {
        const pt = projectCoord(coord, bounds, size.width, size.height);
        return `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
      })
      .join(' ');
  }, [bounds, route, size.height, size.width]);

  const breadcrumbPointsAttr = useMemo(() => {
    if (!breadcrumbCoordinates || breadcrumbCoordinates.length < 2) {
      return '';
    }
    return breadcrumbCoordinates
      .map((coord) => {
        const pt = projectCoord(coord, bounds, size.width, size.height);
        return `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
      })
      .join(' ');
  }, [bounds, breadcrumbCoordinates, size.height, size.width]);

  const riderPt = useMemo(
    () => projectCoord(effectiveRider, bounds, size.width, size.height),
    [bounds, effectiveRider, size.height, size.width]
  );

  const originPt = useMemo(
    () =>
      route
        ? projectCoord(route.origin, bounds, size.width, size.height)
        : null,
    [bounds, route, size.height, size.width]
  );

  const destPt = useMemo(
    () =>
      route
        ? projectCoord(route.destination, bounds, size.width, size.height)
        : null,
    [bounds, route, size.height, size.width]
  );

  const liveRiderPoints = useMemo(
    () =>
      liveRiders.map((rider) => ({
        rider,
        pt: projectCoord(rider.coordinate, bounds, size.width, size.height),
      })),
    [bounds, liveRiders, size.height, size.width]
  );

  const handleSvgClick = useCallback(
    (event: React.MouseEvent<SVGSVGElement>) => {
      if (!onSelectCoordinate) {
        return;
      }
      const rect = event.currentTarget.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const coord = unprojectPoint(x, y, bounds, size.width, size.height);
      onSelectCoordinate(coord);
    },
    [bounds, onSelectCoordinate, size.height, size.width]
  );

  const handleRecenter = useCallback(() => {
    setZoomMultiplier(1);
    onRecenterPress?.();
  }, [onRecenterPress]);

  const bgColor = highContrastMap ? '#0A111D' : '#E8EEF5';
  const gridMinor = highContrastMap ? '#142235' : '#D5E0EC';
  const gridMajor = highContrastMap ? '#1D314B' : '#C2D2E3';
  const routeColor = highContrastMap ? '#00E5FF' : '#0284C7';
  const routeGlow = highContrastMap
    ? 'rgba(0, 229, 255, 0.25)'
    : 'rgba(2, 132, 199, 0.2)';

  return (
    <View
      onLayout={handleLayout}
      style={[styles.container, { backgroundColor: bgColor }]}
    >
      <svg
        width={size.width}
        height={size.height}
        viewBox={`0 0 ${size.width} ${size.height}`}
        style={{ display: 'block', cursor: onSelectCoordinate ? 'crosshair' : 'default' }}
        onClick={handleSvgClick}
      >
        <defs>
          <pattern
            id="minorGrid"
            width="32"
            height="32"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M 32 0 L 0 0 0 32"
              fill="none"
              stroke={gridMinor}
              strokeWidth="1"
            />
          </pattern>
          <pattern
            id="majorGrid"
            width="160"
            height="160"
            patternUnits="userSpaceOnUse"
          >
            <rect width="160" height="160" fill="url(#minorGrid)" />
            <path
              d="M 160 0 L 0 0 0 160"
              fill="none"
              stroke={gridMajor}
              strokeWidth="1.5"
            />
          </pattern>
        </defs>

        <rect width={size.width} height={size.height} fill={bgColor} />
        <rect width={size.width} height={size.height} fill="url(#majorGrid)" />

        {breadcrumbPointsAttr ? (
          <polyline
            points={breadcrumbPointsAttr}
            fill="none"
            stroke="#34D399"
            strokeOpacity={0.75}
            strokeWidth={3}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}

        {routePointsAttr ? (
          <>
            <polyline
              points={routePointsAttr}
              fill="none"
              stroke={routeGlow}
              strokeWidth={12}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <polyline
              points={routePointsAttr}
              fill="none"
              stroke={routeColor}
              strokeWidth={5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        ) : null}

        {originPt ? (
          <g transform={`translate(${originPt.x}, ${originPt.y})`}>
            <circle r={8} fill="#22C55E" stroke="#FFFFFF" strokeWidth={2.5} />
          </g>
        ) : null}

        {destPt ? (
          <g transform={`translate(${destPt.x}, ${destPt.y})`}>
            <circle r={13} fill="rgba(245, 158, 11, 0.25)" />
            <circle r={8} fill="#F59E0B" stroke="#FFFFFF" strokeWidth={2.5} />
            <text
              x={14}
              y={4}
              fill={highContrastMap ? '#FDE68A' : '#92400E'}
              fontSize={12}
              fontWeight="700"
              fontFamily="system-ui, sans-serif"
            >
              {route?.destinationLabel ?? 'Destination'}
            </text>
          </g>
        ) : null}

        {liveRiderPoints.map(({ rider, pt }) => (
          <g key={rider.id} transform={`translate(${pt.x}, ${pt.y})`}>
            <circle r={11} fill="rgba(20, 184, 166, 0.22)" />
            <circle
              r={5.5}
              fill="#14B8A6"
              stroke="#F0FDFA"
              strokeWidth={1.8}
            />
            <text
              x={9}
              y={3}
              fill={highContrastMap ? '#99F6E4' : '#0F766E'}
              fontSize={10}
              fontWeight="600"
              fontFamily="system-ui, sans-serif"
            >
              {rider.label}
            </text>
          </g>
        ))}

        <g
          transform={`translate(${riderPt.x}, ${riderPt.y}) rotate(${
            riderHeadingDeg ?? 0
          })`}
        >
          <circle r={18} fill="rgba(0, 229, 255, 0.22)" />
          <circle
            r={9}
            fill="#0EA5E9"
            stroke="#FFFFFF"
            strokeWidth={2.5}
          />
          <polygon points="0,-14 5,-4 -5,-4" fill="#FFFFFF" />
        </g>
      </svg>

      <View
        style={[
          styles.badge,
          highContrastMap ? styles.badgeDark : styles.badgeLight,
        ]}
      >
        <Text
          style={[
            styles.badgeText,
            highContrastMap ? styles.badgeTextDark : styles.badgeTextLight,
          ]}
        >
          Web SVG Map Preview •{' '}
          {onSelectCoordinate
            ? 'Click map to route here'
            : `${effectiveRider.latitude.toFixed(4)}, ${effectiveRider.longitude.toFixed(4)}`}
        </Text>
      </View>

      <View style={styles.controls}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Zoom in"
          onPress={() => setZoomMultiplier((z) => Math.min(4, z * 1.35))}
          style={[
            styles.ctrlBtn,
            highContrastMap ? styles.ctrlBtnDark : styles.ctrlBtnLight,
          ]}
        >
          <Text
            style={[
              styles.ctrlBtnText,
              highContrastMap ? styles.ctrlTextDark : styles.ctrlTextLight,
            ]}
          >
            +
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Zoom out"
          onPress={() => setZoomMultiplier((z) => Math.max(0.45, z / 1.35))}
          style={[
            styles.ctrlBtn,
            highContrastMap ? styles.ctrlBtnDark : styles.ctrlBtnLight,
          ]}
        >
          <Text
            style={[
              styles.ctrlBtnText,
              highContrastMap ? styles.ctrlTextDark : styles.ctrlTextLight,
            ]}
          >
            −
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Recenter map"
          onPress={handleRecenter}
          style={[
            styles.ctrlBtn,
            highContrastMap ? styles.ctrlBtnDark : styles.ctrlBtnLight,
          ]}
        >
          <Text
            style={[
              styles.ctrlBtnText,
              highContrastMap ? styles.ctrlTextDark : styles.ctrlTextLight,
            ]}
          >
            ◎
          </Text>
        </Pressable>
      </View>
    </View>
  );
};

export default MapCanvas;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
  },
  badge: {
    position: 'absolute',
    left: 12,
    bottom: 168,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  badgeDark: {
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
  },
  badgeLight: {
    backgroundColor: 'rgba(255, 255, 255, 0.88)',
    borderWidth: 1,
    borderColor: 'rgba(15, 23, 42, 0.12)',
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  badgeTextDark: {
    color: '#CBD5E1',
  },
  badgeTextLight: {
    color: '#334155',
  },
  controls: {
    position: 'absolute',
    right: 14,
    bottom: 168,
    gap: 8,
  },
  ctrlBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctrlBtnDark: {
    backgroundColor: 'rgba(15, 23, 42, 0.9)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.3)',
  },
  ctrlBtnLight: {
    backgroundColor: 'rgba(255, 255, 255, 0.95)',
    borderWidth: 1,
    borderColor: 'rgba(15, 23, 42, 0.14)',
  },
  ctrlBtnText: {
    fontSize: 18,
    fontWeight: '700',
  },
  ctrlTextDark: {
    color: '#38BDF8',
  },
  ctrlTextLight: {
    color: '#0284C7',
  },
});
