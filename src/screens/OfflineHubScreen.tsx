import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  DEFAULT_ORIGIN,
  computeOfflineBearing,
  formatDistance,
  formatStepDistance,
  getPresetDestinations,
  type ComputedRoute,
} from '../maps';
import type { OfflineRoutesStore, OfflineSavedRoute } from '../storage';
import type {
  OfflineWaypoint,
  RouteCoordinate,
  UserPreferences,
} from '../storage/types';
import type { TelemetryManager, TelemetryManagerState } from '../telemetry';

export interface OfflineHubScreenProps {
  telemetryManager: TelemetryManager;
  telemetryState: TelemetryManagerState;
  preferences: UserPreferences;
  onUpdatePreferences: (partial: Partial<UserPreferences>) => Promise<void>;
  offlineRoutesStore: OfflineRoutesStore;
  offlineRoutesVersion: number;
  onOfflineRoutesChanged: () => void;
  riderLocation: RouteCoordinate | null;
  riderHeadingDeg: number | null;
  onLoadRouteOnMap: (route: ComputedRoute) => void;
  onOpenGarage: () => void;
  onRequestLocationWatch: () => Promise<void>;
}

const BATTERY_PRESETS = [100, 80, 60, 40, 20];

const TROUBLESHOOTER_STEPS = [
  {
    id: 'force-close',
    title: 'Force-close official Ninebot / Xiaomi app',
    detail:
      'Vendor apps hold an exclusive BLE lock. Swipe them away so ScooterMaps can claim the UART GATT channel.',
  },
  {
    id: 'wake-scooter',
    title: 'Wake scooter display & spin wheel',
    detail:
      'Many ESCs turn off BLE advertising after 2–5 minutes of idle sleep. Power on and roll slightly.',
  },
  {
    id: 'toggle-radios',
    title: 'Toggle Bluetooth & Location on phone',
    detail:
      'Stay within 2 meters during the Ninebot Encryption2 handshake and keep Precise Location enabled.',
  },
  {
    id: 'android-perms',
    title: 'Verify Android 12+ BLE & Location permissions',
    detail:
      'Ensure BLUETOOTH_SCAN, BLUETOOTH_CONNECT, and ACCESS_FINE_LOCATION are granted in Settings.',
  },
];

interface CompassTarget {
  id: string;
  label: string;
  coordinate: RouteCoordinate;
}

/**
 * Offline Hub screen: GPS Backup Odometer & battery calibration, 100% offline
 * straight-line compass & waypoints, cached/favorite routes, and BLE troubleshooter.
 */
export const OfflineHubScreen: React.FC<OfflineHubScreenProps> = ({
  telemetryManager,
  telemetryState,
  preferences,
  onUpdatePreferences,
  offlineRoutesStore,
  offlineRoutesVersion,
  onOfflineRoutesChanged,
  riderLocation,
  riderHeadingDeg,
  onLoadRouteOnMap,
  onOpenGarage,
  onRequestLocationWatch,
}) => {
  const insets = useSafeAreaInsets();
  const effectiveLocation = riderLocation ?? DEFAULT_ORIGIN;
  const unit = preferences.distanceUnit;

  // Calibration drafts
  const [odoDraft, setOdoDraft] = useState(
    preferences.gpsBackupOdometerKm.toFixed(1)
  );
  const [battDraft, setBattDraft] = useState(
    String(Math.round(preferences.gpsBackupBatteryPercent))
  );
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Offline waypoints & cached routes
  const [waypoints, setWaypoints] = useState<OfflineWaypoint[]>([]);
  const [savedRoutes, setSavedRoutes] = useState<OfflineSavedRoute[]>([]);
  const [selectedTarget, setSelectedTarget] = useState<CompassTarget | null>(
    null
  );

  // New waypoint form
  const [wpLabel, setWpLabel] = useState('');
  const [wpLat, setWpLat] = useState(effectiveLocation.latitude.toFixed(5));
  const [wpLon, setWpLon] = useState(effectiveLocation.longitude.toFixed(5));

  // Troubleshooter checklist state
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setOdoDraft(preferences.gpsBackupOdometerKm.toFixed(1));
  }, [preferences.gpsBackupOdometerKm]);

  useEffect(() => {
    setBattDraft(String(Math.round(preferences.gpsBackupBatteryPercent)));
  }, [preferences.gpsBackupBatteryPercent]);

  useEffect(() => {
    if (!statusNotice) {
      return;
    }
    const t = setTimeout(() => setStatusNotice(null), 3000);
    return () => clearTimeout(t);
  }, [statusNotice]);

  const loadOfflineData = useCallback(async () => {
    const [loadedRoutes, loadedWaypoints] = await Promise.all([
      offlineRoutesStore.listSavedRoutes(),
      offlineRoutesStore.listWaypoints(),
    ]);
    setSavedRoutes(loadedRoutes);
    setWaypoints(loadedWaypoints);
  }, [offlineRoutesStore]);

  useEffect(() => {
    void loadOfflineData();
  }, [loadOfflineData, offlineRoutesVersion]);

  const presets = useMemo(
    () => getPresetDestinations(effectiveLocation),
    [effectiveLocation]
  );

  const activeCompassTarget: CompassTarget | null = useMemo(() => {
    if (selectedTarget) {
      return selectedTarget;
    }
    const firstWaypoint = waypoints[0];
    if (firstWaypoint) {
      return {
        id: firstWaypoint.id,
        label: firstWaypoint.label,
        coordinate: firstWaypoint.coordinate,
      };
    }
    const firstPreset = presets[0];
    return firstPreset
      ? {
          id: firstPreset.id,
          label: firstPreset.label,
          coordinate: firstPreset.coordinate,
        }
      : null;
  }, [presets, selectedTarget, waypoints]);

  const bearingInfo = useMemo(() => {
    if (!activeCompassTarget) {
      return null;
    }
    return computeOfflineBearing(
      effectiveLocation,
      activeCompassTarget.coordinate
    );
  }, [activeCompassTarget, effectiveLocation]);

  const liveOrBackupBatteryPct =
    telemetryState.source === 'gps-fallback' &&
    telemetryState.telemetry?.batteryPercent !== null &&
    telemetryState.telemetry?.batteryPercent !== undefined
      ? telemetryState.telemetry.batteryPercent
      : preferences.gpsBackupBatteryPercent;

  const estimatedBackupRangeKm = useMemo(() => {
    const remainingWh =
      (Math.max(0, Math.min(100, liveOrBackupBatteryPct)) / 100) *
      preferences.gpsBatteryCapacityWh;
    return remainingWh / Math.max(1, preferences.gpsConsumptionWhPerKm);
  }, [
    liveOrBackupBatteryPct,
    preferences.gpsBatteryCapacityWh,
    preferences.gpsConsumptionWhPerKm,
  ]);

  const handleActivateGpsBackup = async () => {
    await onRequestLocationWatch();
    await telemetryManager.startGpsFallback({
      packCapacityWh: preferences.gpsBatteryCapacityWh,
      consumptionWhPerKm: preferences.gpsConsumptionWhPerKm,
      initialOdometerKm: preferences.gpsBackupOdometerKm,
      initialBatteryPercent: preferences.gpsBackupBatteryPercent,
      minSegmentMeters: 3,
    });
    setStatusNotice('GPS Backup Odometer activated');
  };

  const handleRetryBleScan = async () => {
    try {
      await telemetryManager.startScan({ timeoutMs: 8_000 });
      setStatusNotice('Scanning for nearby BLE scooters…');
    } catch (err) {
      setStatusNotice(
        err instanceof Error
          ? err.message
          : 'BLE unavailable — staying on GPS Backup'
      );
    }
  };

  const handleApplyOdometer = async () => {
    const parsed = Number.parseFloat(odoDraft);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setOdoDraft(preferences.gpsBackupOdometerKm.toFixed(1));
      return;
    }
    const clamped = Math.round(parsed * 100) / 100;
    await onUpdatePreferences({ gpsBackupOdometerKm: clamped });
    telemetryManager.updateGpsFallbackConfig({ odometerKm: clamped });
    setStatusNotice(`GPS odometer calibrated to ${formatDistance(clamped, unit)}`);
  };

  const handleApplyBatteryPercent = async (pct: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    setBattDraft(String(clamped));
    await onUpdatePreferences({ gpsBackupBatteryPercent: clamped });
    telemetryManager.updateGpsFallbackConfig({ batteryPercent: clamped });
    setStatusNotice(`Backup battery set to ${clamped}%`);
  };

  const handleUseCurrentLocationForWaypoint = () => {
    setWpLat(effectiveLocation.latitude.toFixed(5));
    setWpLon(effectiveLocation.longitude.toFixed(5));
  };

  const handleSaveWaypoint = async () => {
    const lat = Number.parseFloat(wpLat);
    const lon = Number.parseFloat(wpLon);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    ) {
      setStatusNotice('Enter valid latitude (-90..90) and longitude (-180..180)');
      return;
    }
    const saved = await offlineRoutesStore.saveWaypoint({
      label: wpLabel.trim() || 'Saved Pin',
      coordinate: { latitude: lat, longitude: lon },
    });
    setWpLabel('');
    setSelectedTarget({
      id: saved.id,
      label: saved.label,
      coordinate: saved.coordinate,
    });
    await loadOfflineData();
    onOfflineRoutesChanged();
    setStatusNotice(`Saved waypoint "${saved.label}"`);
  };

  const handleDeleteWaypoint = async (id: string) => {
    await offlineRoutesStore.deleteWaypoint(id);
    if (selectedTarget?.id === id) {
      setSelectedTarget(null);
    }
    await loadOfflineData();
    onOfflineRoutesChanged();
  };

  const handleToggleFavorite = async (id: string) => {
    await offlineRoutesStore.toggleFavorite(id);
    await loadOfflineData();
    onOfflineRoutesChanged();
  };

  const handleDeleteSavedRoute = async (id: string) => {
    await offlineRoutesStore.deleteSavedRoute(id);
    await loadOfflineData();
    onOfflineRoutesChanged();
  };

  const relativeArrowDeg =
    bearingInfo && riderHeadingDeg !== null
      ? ((bearingInfo.bearingDegrees - riderHeadingDeg) % 360 + 360) % 360
      : bearingInfo?.bearingDegrees ?? 0;

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + 14, paddingBottom: 28 },
      ]}
    >
      <Text style={styles.title}>Offline Hub & GPS Backup</Text>
      <Text style={styles.subtitle}>
        Always-on GPS odometer, battery calibration, cached routes, and 100%
        offline straight-line compass when BLE or data drops.
      </Text>

      {statusNotice ? (
        <View style={styles.noticeBox}>
          <Text style={styles.noticeText}>{statusNotice}</Text>
        </View>
      ) : null}

      {/* 1. GPS Backup Odometer & Calibration */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>GPS Backup Odometer</Text>
          <View
            style={[
              styles.modeBadge,
              telemetryState.source === 'gps-fallback'
                ? styles.modeBadgeBackup
                : telemetryState.source === 'ble'
                  ? styles.modeBadgeBle
                  : styles.modeBadgeIdle,
            ]}
          >
            <Text style={styles.modeBadgeText}>
              {telemetryState.source === 'gps-fallback'
                ? 'GPS BACKUP ACTIVE'
                : telemetryState.source === 'ble'
                  ? 'BLE ACTIVE'
                  : telemetryState.source === 'simulator'
                    ? 'SIMULATOR'
                    : 'STANDBY'}
            </Text>
          </View>
        </View>

        {telemetryState.backupFallbackReason ? (
          <View style={styles.reasonBanner}>
            <Text style={styles.reasonText}>
              Auto-Engaged: {telemetryState.backupFallbackReason}
            </Text>
          </View>
        ) : null}

        <View style={styles.rowGap}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void handleActivateGpsBackup();
            }}
            style={styles.primaryBtn}
          >
            <Text style={styles.primaryBtnText}>Activate GPS Backup</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void handleRetryBleScan();
            }}
            style={styles.secondaryBtn}
          >
            <Text style={styles.secondaryBtnText}>Retry BLE Scan</Text>
          </Pressable>
        </View>

        <View style={styles.calibrationRow}>
          <View style={styles.calibrationCopy}>
            <Text style={styles.subLabel}>Calibrate Odometer (km)</Text>
            <Text style={styles.helperText}>
              Match your scooter dash so GPS tracks cumulative distance cleanly.
            </Text>
          </View>
          <View style={styles.inputActionGroup}>
            <TextInput
              value={odoDraft}
              onChangeText={setOdoDraft}
              keyboardType="numeric"
              style={styles.numInput}
              accessibilityLabel="Calibrate GPS backup odometer km"
            />
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void handleApplyOdometer();
              }}
              style={styles.applyBtn}
            >
              <Text style={styles.applyBtnText}>Apply</Text>
            </Pressable>
          </View>
        </View>

        <Text style={styles.subLabel}>Calibrate Starting Battery %</Text>
        <View style={styles.chipRow}>
          {BATTERY_PRESETS.map((pct) => {
            const active = Math.round(liveOrBackupBatteryPct) === pct;
            return (
              <Pressable
                key={pct}
                accessibilityRole="button"
                onPress={() => {
                  void handleApplyBatteryPercent(pct);
                }}
                style={[styles.chip, active ? styles.chipActive : null]}
              >
                <Text
                  style={[
                    styles.chipText,
                    active ? styles.chipTextActive : null,
                  ]}
                >
                  {pct}%
                </Text>
              </Pressable>
            );
          })}
          <TextInput
            value={battDraft}
            onChangeText={setBattDraft}
            keyboardType="numeric"
            style={styles.smallPctInput}
            accessibilityLabel="Custom battery percentage"
          />
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              const parsed = Number.parseFloat(battDraft);
              if (Number.isFinite(parsed)) {
                void handleApplyBatteryPercent(parsed);
              }
            }}
            style={styles.applyBtn}
          >
            <Text style={styles.applyBtnText}>Set %</Text>
          </Pressable>
        </View>

        <View style={styles.rangeInfoStrip}>
          <Text style={styles.rangeInfoText}>
            Est. GPS Range: {formatDistance(estimatedBackupRangeKm, unit)} (
            {Math.round(liveOrBackupBatteryPct)}% of{' '}
            {preferences.gpsBatteryCapacityWh} Wh @{' '}
            {preferences.gpsConsumptionWhPerKm} Wh/km)
          </Text>
        </View>
      </View>

      {/* 2. Offline Straight-Line Compass & Waypoints */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Offline Straight-Line Compass</Text>
        <Text style={styles.helperText}>
          Points straight to any saved waypoint or preset using GPS coordinates
          with zero internet required.
        </Text>

        {activeCompassTarget && bearingInfo ? (
          <View style={styles.compassBox}>
            <View style={styles.compassDial}>
              <View
                style={{
                  transform: [{ rotate: `${relativeArrowDeg.toFixed(0)}deg` }],
                }}
              >
                <Text style={styles.compassArrow}>▲</Text>
              </View>
              <Text style={styles.compassCardinal}>{bearingInfo.cardinal}</Text>
            </View>

            <View style={styles.compassStats}>
              <Text style={styles.compassTargetLabel} numberOfLines={1}>
                Target: {activeCompassTarget.label}
              </Text>
              <Text style={styles.compassBearing}>
                {Math.round(bearingInfo.bearingDegrees)}° {bearingInfo.cardinal}{' '}
                • {formatStepDistance(bearingInfo.distanceMeters, unit)}
              </Text>
              <Text style={styles.compassEta}>
                ~{bearingInfo.estimatedMinutesAt18Kmh.toFixed(1)} min straight
                @ 18 km/h
              </Text>
            </View>
          </View>
        ) : null}

        <Text style={styles.subLabel}>Compass Target (Presets & Waypoints)</Text>
        <View style={styles.chipRow}>
          {waypoints.map((wp) => {
            const active = activeCompassTarget?.id === wp.id;
            return (
              <View key={wp.id} style={styles.wpChipWrap}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    setSelectedTarget({
                      id: wp.id,
                      label: wp.label,
                      coordinate: wp.coordinate,
                    })
                  }
                  style={[styles.chip, active ? styles.chipActive : null]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      active ? styles.chipTextActive : null,
                    ]}
                  >
                    ★ {wp.label}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Delete waypoint ${wp.label}`}
                  onPress={() => {
                    void handleDeleteWaypoint(wp.id);
                  }}
                  style={styles.wpDeleteBtn}
                >
                  <Text style={styles.wpDeleteText}>✕</Text>
                </Pressable>
              </View>
            );
          })}

          {presets.map((preset) => {
            const active = activeCompassTarget?.id === preset.id;
            return (
              <Pressable
                key={preset.id}
                accessibilityRole="button"
                onPress={() =>
                  setSelectedTarget({
                    id: preset.id,
                    label: preset.label,
                    coordinate: preset.coordinate,
                  })
                }
                style={[styles.chip, active ? styles.chipActive : null]}
              >
                <Text
                  style={[
                    styles.chipText,
                    active ? styles.chipTextActive : null,
                  ]}
                >
                  {preset.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Text style={styles.subLabel}>Save Offline Waypoint</Text>
        <View style={styles.wpForm}>
          <TextInput
            value={wpLabel}
            onChangeText={setWpLabel}
            placeholder="Label (e.g. Home, Charger)"
            placeholderTextColor="#64748B"
            style={styles.textInput}
          />
          <View style={styles.rowGap}>
            <TextInput
              value={wpLat}
              onChangeText={setWpLat}
              placeholder="Lat"
              placeholderTextColor="#64748B"
              keyboardType="numeric"
              style={[styles.textInput, styles.coordInput]}
            />
            <TextInput
              value={wpLon}
              onChangeText={setWpLon}
              placeholder="Lon"
              placeholderTextColor="#64748B"
              keyboardType="numeric"
              style={[styles.textInput, styles.coordInput]}
            />
            <Pressable
              accessibilityRole="button"
              onPress={handleUseCurrentLocationForWaypoint}
              style={styles.secondaryBtn}
            >
              <Text style={styles.secondaryBtnText}>GPS</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void handleSaveWaypoint();
              }}
              style={styles.applyBtn}
            >
              <Text style={styles.applyBtnText}>Save</Text>
            </Pressable>
          </View>
        </View>
      </View>

      {/* 3. Cached & Favorite Offline Routes */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>
          Cached & Favorite Routes ({savedRoutes.length})
        </Text>
        {savedRoutes.length === 0 ? (
          <Text style={styles.helperText}>
            Routes computed on the Ride Map tab are automatically cached here
            for instant offline loading.
          </Text>
        ) : (
          <View style={styles.routeList}>
            {savedRoutes.map((item) => (
              <View key={item.id} style={styles.routeItem}>
                <View style={styles.routeInfo}>
                  <Text style={styles.routeLabel} numberOfLines={1}>
                    {item.isFavorite ? '★ ' : ''}
                    {item.label}
                  </Text>
                  <Text style={styles.routeMeta}>
                    {formatDistance(item.route.distanceMeters / 1000, unit)} •{' '}
                    {item.route.steps.length} steps •{' '}
                    {item.route.source === 'offline-demo'
                      ? 'Offline'
                      : 'Google'}
                  </Text>
                </View>

                <View style={styles.routeActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Toggle favorite for ${item.label}`}
                    onPress={() => {
                      void handleToggleFavorite(item.id);
                    }}
                    style={[
                      styles.iconActionBtn,
                      item.isFavorite ? styles.favActiveBtn : null,
                    ]}
                  >
                    <Text style={styles.iconActionText}>
                      {item.isFavorite ? '★' : '☆'}
                    </Text>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    onPress={() => onLoadRouteOnMap(item.route)}
                    style={styles.loadBtn}
                  >
                    <Text style={styles.loadBtnText}>Load on Map</Text>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Delete cached route ${item.label}`}
                    onPress={() => {
                      void handleDeleteSavedRoute(item.id);
                    }}
                    style={styles.deleteBtn}
                  >
                    <Text style={styles.deleteBtnText}>✕</Text>
                  </Pressable>
                </View>
              </View>
            ))}
          </View>
        )}
      </View>

      {/* 4. Scooter Won't Connect Troubleshooter */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>Scooter Won&apos;t Connect?</Text>
          <Pressable
            accessibilityRole="button"
            onPress={onOpenGarage}
            style={styles.secondaryBtn}
          >
            <Text style={styles.secondaryBtnText}>Open BLE Garage</Text>
          </Pressable>
        </View>

        <View style={styles.troubleList}>
          {TROUBLESHOOTER_STEPS.map((step) => {
            const done = Boolean(checkedSteps[step.id]);
            return (
              <Pressable
                key={step.id}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: done }}
                onPress={() =>
                  setCheckedSteps((prev) => ({
                    ...prev,
                    [step.id]: !prev[step.id],
                  }))
                }
                style={[styles.troubleItem, done ? styles.troubleItemDone : null]}
              >
                <Text style={styles.troubleCheck}>{done ? '☑' : '☐'}</Text>
                <View style={styles.troubleCopy}>
                  <Text style={styles.troubleTitle}>{step.title}</Text>
                  <Text style={styles.troubleDetail}>{step.detail}</Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>
    </ScrollView>
  );
};

export default OfflineHubScreen;

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#070D19',
  },
  content: {
    paddingHorizontal: 16,
    gap: 14,
  },
  title: {
    color: '#F8FAFC',
    fontSize: 24,
    fontWeight: '800',
  },
  subtitle: {
    color: '#94A3B8',
    fontSize: 13,
    lineHeight: 18,
    marginTop: -6,
  },
  noticeBox: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(14, 165, 233, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.4)',
  },
  noticeText: {
    color: '#BAE6FD',
    fontSize: 12,
    fontWeight: '700',
  },
  card: {
    borderRadius: 18,
    backgroundColor: '#0F172A',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.18)',
    padding: 14,
    gap: 10,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTitle: {
    color: '#F1F5F9',
    fontSize: 16,
    fontWeight: '800',
  },
  modeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  modeBadgeBackup: {
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    borderColor: 'rgba(245, 158, 11, 0.45)',
  },
  modeBadgeBle: {
    backgroundColor: 'rgba(34, 197, 94, 0.16)',
    borderColor: 'rgba(34, 197, 94, 0.45)',
  },
  modeBadgeIdle: {
    backgroundColor: 'rgba(100, 116, 139, 0.2)',
    borderColor: 'rgba(148, 163, 184, 0.35)',
  },
  modeBadgeText: {
    color: '#E2E8F0',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  reasonBanner: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: 'rgba(245, 158, 11, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.35)',
  },
  reasonText: {
    color: '#FDE68A',
    fontSize: 12,
    fontWeight: '600',
  },
  rowGap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  primaryBtn: {
    flex: 1,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#F59E0B',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  primaryBtnText: {
    color: '#1E1B4B',
    fontSize: 13,
    fontWeight: '800',
  },
  secondaryBtn: {
    height: 40,
    borderRadius: 12,
    backgroundColor: 'rgba(30, 41, 59, 0.9)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.28)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  secondaryBtnText: {
    color: '#E2E8F0',
    fontSize: 12,
    fontWeight: '700',
  },
  calibrationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingTop: 4,
  },
  calibrationCopy: {
    flex: 1,
    gap: 2,
  },
  inputActionGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  numInput: {
    width: 78,
    height: 36,
    borderRadius: 8,
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.28)',
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  smallPctInput: {
    width: 52,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.28)',
    color: '#F8FAFC',
    fontSize: 12,
    fontWeight: '700',
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  applyBtn: {
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: '#38BDF8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyBtnText: {
    color: '#082F49',
    fontSize: 12,
    fontWeight: '800',
  },
  subLabel: {
    color: '#CBD5E1',
    fontSize: 12,
    fontWeight: '700',
  },
  helperText: {
    color: '#94A3B8',
    fontSize: 12,
    lineHeight: 17,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 7,
  },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(30, 41, 59, 0.9)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.22)',
  },
  chipActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.2)',
    borderColor: '#38BDF8',
  },
  chipText: {
    color: '#CBD5E1',
    fontSize: 12,
    fontWeight: '700',
  },
  chipTextActive: {
    color: '#E0F2FE',
  },
  rangeInfoStrip: {
    padding: 9,
    borderRadius: 10,
    backgroundColor: 'rgba(14, 165, 233, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.25)',
  },
  rangeInfoText: {
    color: '#BAE6FD',
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  compassBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    padding: 12,
    borderRadius: 14,
    backgroundColor: 'rgba(30, 41, 59, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.35)',
  },
  compassDial: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: '#020617',
    borderWidth: 2,
    borderColor: '#38BDF8',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  compassArrow: {
    color: '#38BDF8',
    fontSize: 22,
    fontWeight: '800',
    lineHeight: 24,
  },
  compassCardinal: {
    color: '#F8FAFC',
    fontSize: 12,
    fontWeight: '800',
  },
  compassStats: {
    flex: 1,
    gap: 3,
  },
  compassTargetLabel: {
    color: '#E2E8F0',
    fontSize: 14,
    fontWeight: '800',
  },
  compassBearing: {
    color: '#38BDF8',
    fontSize: 15,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  compassEta: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '600',
  },
  wpChipWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  wpDeleteBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  wpDeleteText: {
    color: '#FCA5A5',
    fontSize: 11,
    fontWeight: '800',
  },
  wpForm: {
    gap: 8,
  },
  textInput: {
    height: 38,
    borderRadius: 10,
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.28)',
    paddingHorizontal: 10,
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '600',
  },
  coordInput: {
    flex: 1,
  },
  routeList: {
    gap: 8,
  },
  routeItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    padding: 10,
    borderRadius: 12,
    backgroundColor: 'rgba(30, 41, 59, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.18)',
  },
  routeInfo: {
    flex: 1,
    gap: 2,
  },
  routeLabel: {
    color: '#F8FAFC',
    fontSize: 14,
    fontWeight: '700',
  },
  routeMeta: {
    color: '#94A3B8',
    fontSize: 11,
    fontWeight: '600',
  },
  routeActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  iconActionBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: 'rgba(51, 65, 85, 0.8)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  favActiveBtn: {
    backgroundColor: 'rgba(250, 204, 21, 0.22)',
  },
  iconActionText: {
    color: '#FACC15',
    fontSize: 15,
    fontWeight: '800',
  },
  loadBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: '#38BDF8',
  },
  loadBtnText: {
    color: '#082F49',
    fontSize: 11,
    fontWeight: '800',
  },
  deleteBtn: {
    width: 28,
    height: 32,
    borderRadius: 8,
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteBtnText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '800',
  },
  troubleList: {
    gap: 8,
  },
  troubleItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
    padding: 10,
    borderRadius: 12,
    backgroundColor: 'rgba(30, 41, 59, 0.65)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.16)',
  },
  troubleItemDone: {
    backgroundColor: 'rgba(34, 197, 94, 0.12)',
    borderColor: 'rgba(34, 197, 94, 0.35)',
  },
  troubleCheck: {
    color: '#38BDF8',
    fontSize: 16,
    fontWeight: '800',
    marginTop: -1,
  },
  troubleCopy: {
    flex: 1,
    gap: 2,
  },
  troubleTitle: {
    color: '#F1F5F9',
    fontSize: 13,
    fontWeight: '700',
  },
  troubleDetail: {
    color: '#94A3B8',
    fontSize: 11,
    lineHeight: 16,
  },
});
