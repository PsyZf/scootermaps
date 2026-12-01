import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import MapView, {
  Marker,
  Polyline,
  PROVIDER_GOOGLE,
  type LongPressEvent,
  type MapStyleElement,
  type Region,
} from 'react-native-maps';
import { DEFAULT_ORIGIN } from '../maps/routesService';
import type { RouteCoordinate } from '../storage/types';
import {
  HIGH_CONTRAST_DARK_MAP_STYLE,
  type MapCanvasProps,
} from './mapTypes';

const DEFAULT_EDGE_INSETS = {
  top: 130,
  right: 36,
  bottom: 180,
  left: 36,
};

function buildRegion(center: RouteCoordinate): Region {
  return {
    latitude: center.latitude,
    longitude: center.longitude,
    latitudeDelta: 0.018,
    longitudeDelta: 0.018,
  };
}

/**
 * Native Google Maps canvas rendering active route polyline, origin/destination pins,
 * recorded breadcrumbs, optional night high-contrast style, and live scooter marker.
 */
export const MapCanvas: React.FC<MapCanvasProps> = ({
  riderLocation,
  riderHeadingDeg = 0,
  route,
  breadcrumbCoordinates,
  liveRiders = [],
  highContrastMap = false,
  followRider = true,
  onSelectCoordinate,
  onRecenterPress,
  edgeInsets = DEFAULT_EDGE_INSETS,
}) => {
  const mapRef = useRef<MapView | null>(null);
  const [mapReady, setMapReady] = useState(false);

  const effectiveRider = riderLocation ?? route?.origin ?? DEFAULT_ORIGIN;

  const initialRegion = useMemo(
    () => buildRegion(effectiveRider),
    // Only compute initialRegion once for mount stability
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const customStyle = useMemo<MapStyleElement[]>(
    () => (highContrastMap ? (HIGH_CONTRAST_DARK_MAP_STYLE as MapStyleElement[]) : []),
    [highContrastMap]
  );

  useEffect(() => {
    if (!mapReady || !mapRef.current || !route || route.polyline.length < 2) {
      return;
    }
    mapRef.current.fitToCoordinates(route.polyline, {
      edgePadding: edgeInsets,
      animated: true,
    });
  }, [mapReady, route, edgeInsets]);

  useEffect(() => {
    if (!mapReady || !mapRef.current || !followRider || !riderLocation) {
      return;
    }
    if (!route) {
      mapRef.current.animateToRegion(buildRegion(riderLocation), 450);
    }
  }, [mapReady, followRider, riderLocation, route]);

  const handleRecenter = useCallback(() => {
    if (mapRef.current) {
      if (route && route.polyline.length >= 2 && !riderLocation) {
        mapRef.current.fitToCoordinates(route.polyline, {
          edgePadding: edgeInsets,
          animated: true,
        });
      } else {
        mapRef.current.animateToRegion(buildRegion(effectiveRider), 400);
      }
    }
    onRecenterPress?.();
  }, [effectiveRider, edgeInsets, onRecenterPress, riderLocation, route]);

  const handleLongPress = useCallback(
    (event: LongPressEvent) => {
      if (!onSelectCoordinate) {
        return;
      }
      const { latitude, longitude } = event.nativeEvent.coordinate;
      onSelectCoordinate({ latitude, longitude });
    },
    [onSelectCoordinate]
  );

  return (
    <View style={styles.container}>
      <MapView
        ref={mapRef}
        style={styles.map}
        provider={PROVIDER_GOOGLE}
        initialRegion={initialRegion}
        customMapStyle={customStyle}
        userInterfaceStyle={highContrastMap ? 'dark' : 'light'}
        showsUserLocation={false}
        showsMyLocationButton={false}
        showsCompass={false}
        toolbarEnabled={false}
        rotateEnabled
        pitchEnabled
        onMapReady={() => setMapReady(true)}
        onLongPress={handleLongPress}
      >
        {breadcrumbCoordinates && breadcrumbCoordinates.length >= 2 ? (
          <Polyline
            coordinates={[...breadcrumbCoordinates]}
            strokeColor="rgba(52, 211, 153, 0.78)"
            strokeWidth={3}
            zIndex={4}
          />
        ) : null}

        {route && route.polyline.length >= 2 ? (
          <>
            <Polyline
              coordinates={route.polyline}
              strokeColor={highContrastMap ? '#00E5FF' : '#0284C7'}
              strokeWidth={5}
              lineCap="round"
              lineJoin="round"
              zIndex={10}
            />
            <Marker
              coordinate={route.origin}
              title="Start"
              pinColor="#22C55E"
              zIndex={8}
            />
            <Marker
              coordinate={route.destination}
              title={route.destinationLabel}
              description="Destination"
              pinColor="#F59E0B"
              zIndex={12}
            />
          </>
        ) : null}

        {liveRiders.map((rider) => (
          <Marker
            key={rider.id}
            coordinate={rider.coordinate}
            anchor={{ x: 0.5, y: 0.5 }}
            tracksViewChanges={false}
            zIndex={14}
            title={rider.label}
            description={`${Math.round(rider.speedKmh)} km/h${
              rider.isDemo ? ' • Demo' : ''
            }`}
          >
            <View style={styles.liveRiderHalo}>
              <View style={styles.liveRiderCore} />
            </View>
          </Marker>
        ))}

        <Marker
          coordinate={effectiveRider}
          anchor={{ x: 0.5, y: 0.5 }}
          flat
          rotation={riderHeadingDeg ?? 0}
          tracksViewChanges={false}
          zIndex={20}
          title="Scooter"
        >
          <View style={styles.scooterHalo}>
            <View style={styles.scooterCore}>
              <View style={styles.scooterArrow} />
            </View>
          </View>
        </Marker>
      </MapView>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Recenter map on scooter"
        onPress={handleRecenter}
        style={({ pressed }) => [
          styles.recenterButton,
          highContrastMap ? styles.recenterButtonDark : styles.recenterButtonLight,
          pressed ? styles.recenterPressed : null,
        ]}
      >
        <Text
          style={[
            styles.recenterIcon,
            highContrastMap ? styles.recenterTextDark : styles.recenterTextLight,
          ]}
        >
          ◎
        </Text>
      </Pressable>
    </View>
  );
};

export default MapCanvas;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B1220',
  },
  map: {
    ...StyleSheet.absoluteFillObject,
  },
  scooterHalo: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(0, 229, 255, 0.24)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: 'rgba(0, 229, 255, 0.7)',
  },
  scooterCore: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#0EA5E9',
    borderWidth: 2.5,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scooterArrow: {
    width: 0,
    height: 0,
    borderLeftWidth: 4,
    borderRightWidth: 4,
    borderBottomWidth: 7,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderBottomColor: '#FFFFFF',
    marginTop: -2,
  },
  liveRiderHalo: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(20, 184, 166, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  liveRiderCore: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#14B8A6',
    borderWidth: 2,
    borderColor: '#F0FDFA',
  },
  recenterButton: {
    position: 'absolute',
    right: 16,
    bottom: 168,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 5,
  },
  recenterButtonDark: {
    backgroundColor: 'rgba(15, 23, 42, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.35)',
  },
  recenterButtonLight: {
    backgroundColor: 'rgba(255, 255, 255, 0.95)',
    borderWidth: 1,
    borderColor: 'rgba(15, 23, 42, 0.12)',
  },
  recenterPressed: {
    opacity: 0.78,
    transform: [{ scale: 0.95 }],
  },
  recenterIcon: {
    fontSize: 20,
    fontWeight: '700',
  },
  recenterTextDark: {
    color: '#38BDF8',
  },
  recenterTextLight: {
    color: '#0284C7',
  },
});
