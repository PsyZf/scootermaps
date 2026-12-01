import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatDistance, formatSpeed } from '../maps';
import type { UserPreferences } from '../storage/types';
import {
  isBlePlxAvailable,
  type ConnectionStatus,
  type DiscoveredScooter,
  type DriverCapabilities,
  type DriverRegistry,
  type MockRideMode,
  type ScooterBrandId,
  type TelemetryManager,
  type TelemetryManagerState,
} from '../telemetry';

export interface GarageScannerScreenProps {
  telemetryManager: TelemetryManager;
  telemetryState: TelemetryManagerState;
  driverRegistry: DriverRegistry;
  preferences: UserPreferences;
  onRequestLocationWatch: () => Promise<void>;
}

type BrandOverrideChoice = 'auto' | 'ninebot' | 'xiaomi' | 'vesc';

const OVERRIDE_CHOICES: Array<{ id: BrandOverrideChoice; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'ninebot', label: 'Ninebot' },
  { id: 'xiaomi', label: 'Xiaomi' },
  { id: 'vesc', label: 'VESC' },
];

const SIM_MODES: MockRideMode[] = ['Eco', 'Drive', 'Sport'];
const SIM_SPEED_PRESETS = [0, 15, 20, 25, 32];

function getStatusColor(status: ConnectionStatus): string {
  switch (status) {
    case 'connected':
      return '#22C55E';
    case 'scanning':
    case 'connecting':
    case 'authenticating':
    case 'reconnecting':
      return '#F59E0B';
    case 'error':
      return '#EF4444';
    case 'disconnected':
    default:
      return '#64748B';
  }
}

function renderCapabilityList(cap: DriverCapabilities): Array<{
  label: string;
  enabled: boolean;
}> {
  return [
    { label: 'Odometer', enabled: cap.supportsOdometer },
    { label: 'Battery %', enabled: cap.supportsBatteryPercent },
    { label: 'Pack Voltage', enabled: cap.supportsPackVoltage },
    { label: 'Temp', enabled: cap.supportsTemperature },
    { label: 'Est. Range', enabled: cap.supportsEstimatedRange },
    { label: 'Read-Only', enabled: cap.readOnly },
    { label: 'Encryption2', enabled: cap.requiresEncryptionHandshake },
  ];
}

/**
 * BLE Garage & Telemetry Source Manager: scans for Ninebot/Xiaomi/VESC/Apollo scooters,
 * configures driver overrides, runs the Mock Ninebot Simulator or GPS Fallback,
 * and inspects connection/auth phase and DriverCapabilities.
 */
export const GarageScannerScreen: React.FC<GarageScannerScreenProps> = ({
  telemetryManager,
  telemetryState,
  driverRegistry,
  preferences,
  onRequestLocationWatch,
}) => {
  const insets = useSafeAreaInsets();
  const [brandOverride, setBrandOverride] =
    useState<BrandOverrideChoice>('auto');
  const [simRideMode, setSimRideMode] = useState<MockRideMode>('Sport');
  const [simCruiseKmh, setSimCruiseKmh] = useState<number>(25);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const bleHardwareAvailable = useMemo(() => isBlePlxAvailable(), []);
  const registeredDrivers = useMemo(
    () => driverRegistry.getAllDrivers(),
    [driverRegistry]
  );

  const isScanning = telemetryState.status === 'scanning';
  const isConnectedOrActive =
    telemetryState.status === 'connected' ||
    telemetryState.status === 'connecting' ||
    telemetryState.status === 'authenticating' ||
    telemetryState.status === 'reconnecting';

  const handleToggleScan = async () => {
    setActionError(null);
    try {
      if (isScanning) {
        await telemetryManager.stopScan();
      } else {
        await telemetryManager.startScan({ timeoutMs: 12_000 });
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to start BLE scan'
      );
    }
  };

  const handleConnectDevice = async (device: DiscoveredScooter) => {
    setActionError(null);
    setBusyId(device.id);
    try {
      await telemetryManager.connectToScooter(
        device,
        brandOverride === 'auto'
          ? {}
          : { brandOverride: brandOverride as ScooterBrandId }
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Connection failed'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleStartSimulator = async (
    nextMode: MockRideMode = simRideMode,
    nextCruiseKmh: number = simCruiseKmh
  ) => {
    setActionError(null);
    setSimRideMode(nextMode);
    setSimCruiseKmh(nextCruiseKmh);

    const existingSim =
      telemetryState.source === 'simulator' ? telemetryState.telemetry : null;

    try {
      await telemetryManager.startSimulator({
        packCapacityWh: preferences.gpsBatteryCapacityWh,
        whPerKm: preferences.gpsConsumptionWhPerKm,
        rideMode: nextMode,
        targetCruiseKmh: nextCruiseKmh,
        initialBatteryPercent: existingSim?.batteryPercent ?? 86,
        initialOdometerKm: existingSim?.odometerKm ?? 412.5,
      });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Simulator failed to start'
      );
    }
  };

  const handleStartGpsFallback = async () => {
    setActionError(null);
    try {
      await onRequestLocationWatch();
      await telemetryManager.startGpsFallback({
        packCapacityWh: preferences.gpsBatteryCapacityWh,
        consumptionWhPerKm: preferences.gpsConsumptionWhPerKm,
        initialOdometerKm: preferences.gpsBackupOdometerKm,
        initialBatteryPercent: preferences.gpsBackupBatteryPercent,
        minSegmentMeters: 3,
      });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'GPS fallback failed to start'
      );
    }
  };

  const handleDisconnect = async () => {
    setActionError(null);
    await telemetryManager.disconnect();
  };

  const statusColor = getStatusColor(telemetryState.status);
  const telemetry = telemetryState.telemetry;

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + 14, paddingBottom: 28 },
      ]}
    >
      <Text style={styles.title}>Garage & BLE Telemetry</Text>
      <Text style={styles.subtitle}>
        Pair Ninebot, Xiaomi, VESC, or Apollo scooters over BLE — or test with
        the physics simulator and universal GPS fallback.
      </Text>

      {/* Active Session & Auth Card */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.statusRow}>
            <View
              style={[styles.statusDot, { backgroundColor: statusColor }]}
            />
            <Text style={styles.cardTitle}>
              {telemetryState.activeDevice?.name ?? 'No Active Scooter'}
            </Text>
          </View>
          <View
            style={[styles.statusBadge, { borderColor: statusColor }]}
          >
            <Text style={[styles.statusBadgeText, { color: statusColor }]}>
              {telemetryState.status.toUpperCase()}
            </Text>
          </View>
        </View>

        <View style={styles.kvGrid}>
          <View style={styles.kvItem}>
            <Text style={styles.kvLabel}>SOURCE</Text>
            <Text style={styles.kvValue}>
              {telemetryState.source ?? 'none'}
            </Text>
          </View>
          <View style={styles.kvItem}>
            <Text style={styles.kvLabel}>BRAND</Text>
            <Text style={styles.kvValue}>
              {telemetryState.activeBrand ?? '--'}
            </Text>
          </View>
          <View style={styles.kvItem}>
            <Text style={styles.kvLabel}>NINEBOT AUTH</Text>
            <Text style={styles.kvValue}>{telemetryState.authPhase}</Text>
          </View>
          <View style={styles.kvItem}>
            <Text style={styles.kvLabel}>RECONNECTS</Text>
            <Text style={styles.kvValue}>
              {telemetryState.reconnectAttempt}
            </Text>
          </View>
        </View>

        {telemetry ? (
          <View style={styles.liveStrip}>
            <Text style={styles.liveText}>
              {formatSpeed(telemetry.speedKmh, preferences.distanceUnit)} •{' '}
              {telemetry.batteryPercent !== null
                ? `${Math.round(telemetry.batteryPercent)}%`
                : '--%'}{' '}
              •{' '}
              {telemetry.packVoltageV !== null
                ? `${telemetry.packVoltageV.toFixed(1)}V`
                : 'No V'}{' '}
              • ODO{' '}
              {formatDistance(telemetry.odometerKm, preferences.distanceUnit)} •{' '}
              {telemetry.encryptedSession ? '🔒 Encrypted' : '🔓 Open'}
            </Text>
          </View>
        ) : null}

        {telemetryState.lastError || actionError ? (
          <Text style={styles.errorText}>
            {actionError ?? telemetryState.lastError}
          </Text>
        ) : null}

        {isConnectedOrActive ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Disconnect scooter or simulator"
            onPress={() => {
              void handleDisconnect();
            }}
            style={styles.disconnectBtn}
          >
            <Text style={styles.disconnectText}>Disconnect</Text>
          </Pressable>
        ) : null}
      </View>

      {/* Mock Ninebot Simulator & GPS Fallback */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Desk & Universal Modes</Text>
        <Text style={styles.helperText}>
          Test live speed, odometer, voltage sag, and Encryption2 binary frames
          with the Ninebot physics simulator, or run GPS-only range tracking.
        </Text>

        <View style={styles.rowGap}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void handleStartSimulator(simRideMode, simCruiseKmh);
            }}
            style={[
              styles.primaryBtn,
              telemetryState.source === 'simulator'
                ? styles.primaryBtnActive
                : null,
            ]}
          >
            <Text style={styles.primaryBtnText}>
              {telemetryState.source === 'simulator'
                ? 'Simulator Running'
                : 'Start Ninebot Simulator'}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void handleStartGpsFallback();
            }}
            style={[
              styles.secondaryBtn,
              telemetryState.source === 'gps-fallback'
                ? styles.secondaryBtnActive
                : null,
            ]}
          >
            <Text style={styles.secondaryBtnText}>GPS Fallback</Text>
          </Pressable>
        </View>

        <Text style={styles.subLabel}>Simulator Ride Mode</Text>
        <View style={styles.chipRow}>
          {SIM_MODES.map((mode) => (
            <Pressable
              key={mode}
              accessibilityRole="button"
              onPress={() => {
                if (telemetryState.source === 'simulator') {
                  void handleStartSimulator(mode, simCruiseKmh);
                } else {
                  setSimRideMode(mode);
                }
              }}
              style={[
                styles.chip,
                simRideMode === mode ? styles.chipActive : null,
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  simRideMode === mode ? styles.chipTextActive : null,
                ]}
              >
                {mode}
              </Text>
            </Pressable>
          ))}
        </View>

        <Text style={styles.subLabel}>Simulator Target Speed Throttle</Text>
        <View style={styles.chipRow}>
          {SIM_SPEED_PRESETS.map((kmh) => (
            <Pressable
              key={kmh}
              accessibilityRole="button"
              onPress={() => {
                if (telemetryState.source === 'simulator') {
                  void handleStartSimulator(simRideMode, kmh);
                } else {
                  setSimCruiseKmh(kmh);
                }
              }}
              style={[
                styles.chip,
                simCruiseKmh === kmh ? styles.chipActive : null,
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  simCruiseKmh === kmh ? styles.chipTextActive : null,
                ]}
              >
                {kmh === 0
                  ? 'Idle (0)'
                  : formatSpeed(kmh, preferences.distanceUnit)}
              </Text>
            </Pressable>
          ))}

          {telemetryState.source === 'simulator' ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                telemetryManager.stepSimulator(1000);
              }}
              style={styles.chip}
            >
              <Text style={styles.chipText}>Step +1s</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* BLE Scanner Section */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>Bluetooth LE Scanner</Text>
          <View
            style={[
              styles.bleStatusTag,
              bleHardwareAvailable
                ? styles.bleReady
                : styles.bleUnavailable,
            ]}
          >
            <Text style={styles.bleStatusText}>
              {bleHardwareAvailable ? 'BLE READY' : 'NATIVE BLE ONLY'}
            </Text>
          </View>
        </View>

        <Text style={styles.helperText}>
          {bleHardwareAvailable
            ? 'Tap Scan to discover Ninebot, Xiaomi, VESC, or Apollo scooters nearby.'
            : 'Web/Expo Go cannot access native react-native-ble-plx hardware. Build a dev client on iOS/Android for BLE, or use the Simulator above.'}
        </Text>

        <Text style={styles.subLabel}>Protocol Driver Override</Text>
        <View style={styles.chipRow}>
          {OVERRIDE_CHOICES.map((choice) => (
            <Pressable
              key={choice.id}
              accessibilityRole="button"
              onPress={() => setBrandOverride(choice.id)}
              style={[
                styles.chip,
                brandOverride === choice.id ? styles.chipActive : null,
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  brandOverride === choice.id ? styles.chipTextActive : null,
                ]}
              >
                {choice.label}
              </Text>
            </Pressable>
          ))}
        </View>

        <Pressable
          accessibilityRole="button"
          onPress={() => {
            void handleToggleScan();
          }}
          style={[styles.primaryBtn, isScanning ? styles.scanStopBtn : null]}
        >
          {isScanning ? (
            <View style={styles.rowGap}>
              <ActivityIndicator size="small" color="#082F49" />
              <Text style={styles.primaryBtnText}>Stop Scanning</Text>
            </View>
          ) : (
            <Text style={styles.primaryBtnText}>Scan for Scooters</Text>
          )}
        </Pressable>

        {telemetryState.discoveredDevices.length === 0 ? (
          <Text style={styles.emptyText}>
            {isScanning
              ? 'Scanning BLE advertisements…'
              : 'No BLE scooters discovered yet.'}
          </Text>
        ) : (
          <View style={styles.deviceList}>
            {telemetryState.discoveredDevices.map((device) => (
              <View key={device.id} style={styles.deviceRow}>
                <View style={styles.deviceInfo}>
                  <Text style={styles.deviceName}>
                    {device.name ?? 'Unnamed BLE Device'}
                  </Text>
                  <Text style={styles.deviceMeta}>
                    {device.detectedBrand.toUpperCase()} ({device.confidence}) •{' '}
                    {device.rssi !== null ? `${device.rssi} dBm` : 'RSSI --'}
                  </Text>
                  <Text style={styles.deviceId} numberOfLines={1}>
                    {device.id}
                  </Text>
                </View>

                <Pressable
                  accessibilityRole="button"
                  disabled={busyId === device.id}
                  onPress={() => {
                    void handleConnectDevice(device);
                  }}
                  style={styles.connectBtn}
                >
                  <Text style={styles.connectBtnText}>
                    {busyId === device.id ? '…' : 'Connect'}
                  </Text>
                </Pressable>
              </View>
            ))}
          </View>
        )}
      </View>

      {/* Protocol Drivers & Capabilities */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Registered Protocol Drivers</Text>
        {registeredDrivers.map((driver) => (
          <View key={driver.brand} style={styles.driverBlock}>
            <View style={styles.driverHeader}>
              <Text style={styles.driverName}>{driver.displayName}</Text>
              <Text style={styles.driverBrand}>
                {driver.brand.toUpperCase()}
              </Text>
            </View>
            <View style={styles.capRow}>
              {renderCapabilityList(driver.capabilities).map((cap) => (
                <View
                  key={cap.label}
                  style={[
                    styles.capPill,
                    cap.enabled ? styles.capOn : styles.capOff,
                  ]}
                >
                  <Text
                    style={[
                      styles.capText,
                      cap.enabled ? styles.capTextOn : styles.capTextOff,
                    ]}
                  >
                    {cap.enabled ? '✓ ' : '– '}
                    {cap.label}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        ))}

        <View style={styles.driverBlock}>
          <View style={styles.driverHeader}>
            <Text style={styles.driverName}>Apollo Fingerprint Detector</Text>
            <Text style={styles.driverBrand}>APOLLO</Text>
          </View>
          <Text style={styles.helperText}>
            Recognized in BLE scans by advertisement name; choose Ninebot or
            VESC override if hardware uses UART bridge, or use GPS Fallback.
          </Text>
        </View>
      </View>
    </ScrollView>
  );
};

export default GarageScannerScreen;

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
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  cardTitle: {
    color: '#F1F5F9',
    fontSize: 16,
    fontWeight: '800',
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  kvGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  kvItem: {
    minWidth: '45%',
    flex: 1,
    backgroundColor: 'rgba(30, 41, 59, 0.65)',
    borderRadius: 10,
    padding: 9,
  },
  kvLabel: {
    color: '#64748B',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  kvValue: {
    color: '#E2E8F0',
    fontSize: 13,
    fontWeight: '700',
    marginTop: 2,
  },
  liveStrip: {
    padding: 9,
    borderRadius: 10,
    backgroundColor: 'rgba(14, 165, 233, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.25)',
  },
  liveText: {
    color: '#BAE6FD',
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '600',
  },
  disconnectBtn: {
    height: 40,
    borderRadius: 12,
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  disconnectText: {
    color: '#FCA5A5',
    fontSize: 13,
    fontWeight: '800',
  },
  helperText: {
    color: '#94A3B8',
    fontSize: 12,
    lineHeight: 17,
  },
  rowGap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  primaryBtn: {
    flex: 1,
    height: 42,
    borderRadius: 12,
    backgroundColor: '#38BDF8',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  primaryBtnActive: {
    backgroundColor: '#22C55E',
  },
  scanStopBtn: {
    backgroundColor: '#F59E0B',
  },
  primaryBtnText: {
    color: '#082F49',
    fontSize: 13,
    fontWeight: '800',
  },
  secondaryBtn: {
    height: 42,
    borderRadius: 12,
    backgroundColor: 'rgba(30, 41, 59, 0.9)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.3)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  secondaryBtnActive: {
    backgroundColor: 'rgba(14, 165, 233, 0.2)',
    borderColor: '#38BDF8',
  },
  secondaryBtnText: {
    color: '#E2E8F0',
    fontSize: 13,
    fontWeight: '700',
  },
  subLabel: {
    color: '#CBD5E1',
    fontSize: 12,
    fontWeight: '700',
    marginTop: 2,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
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
  bleStatusTag: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  bleReady: {
    backgroundColor: 'rgba(34, 197, 94, 0.18)',
  },
  bleUnavailable: {
    backgroundColor: 'rgba(100, 116, 139, 0.24)',
  },
  bleStatusText: {
    color: '#E2E8F0',
    fontSize: 10,
    fontWeight: '800',
  },
  emptyText: {
    color: '#64748B',
    fontSize: 12,
    fontStyle: 'italic',
  },
  deviceList: {
    gap: 8,
  },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: 12,
    backgroundColor: 'rgba(30, 41, 59, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.18)',
  },
  deviceInfo: {
    flex: 1,
    gap: 2,
  },
  deviceName: {
    color: '#F8FAFC',
    fontSize: 14,
    fontWeight: '700',
  },
  deviceMeta: {
    color: '#38BDF8',
    fontSize: 11,
    fontWeight: '700',
  },
  deviceId: {
    color: '#64748B',
    fontSize: 10,
  },
  connectBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#38BDF8',
  },
  connectBtnText: {
    color: '#082F49',
    fontSize: 12,
    fontWeight: '800',
  },
  driverBlock: {
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(148, 163, 184, 0.12)',
    gap: 6,
  },
  driverHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  driverName: {
    color: '#E2E8F0',
    fontSize: 13,
    fontWeight: '700',
  },
  driverBrand: {
    color: '#38BDF8',
    fontSize: 11,
    fontWeight: '800',
  },
  capRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
  },
  capPill: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
  },
  capOn: {
    backgroundColor: 'rgba(34, 197, 94, 0.14)',
  },
  capOff: {
    backgroundColor: 'rgba(51, 65, 85, 0.5)',
  },
  capText: {
    fontSize: 10,
    fontWeight: '700',
  },
  capTextOn: {
    color: '#86EFAC',
  },
  capTextOff: {
    color: '#64748B',
  },
});
