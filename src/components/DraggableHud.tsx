import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import {
  clampHudPosition,
  getDefaultHudPosition,
  snapHudToNearestCorner,
} from '../maps/hudMath';
import {
  convertDistance,
  convertSpeed,
  formatDistance,
  type DistanceUnit,
} from '../maps/rangeAnalyzer';
import type { HudBounds } from '../maps/types';
import type {
  ConnectionStatus,
  ScooterBrandId,
  ScooterTelemetry,
} from '../telemetry/types';

export interface DraggableHudProps {
  telemetry: ScooterTelemetry | null;
  connectionStatus?: ConnectionStatus;
  backupReason?: string | null;
  onRetryBle?: () => void;
  distanceUnit: DistanceUnit;
  onToggleUnit: () => void;
  compact: boolean;
  onToggleCompact: () => void;
  hudLocked: boolean;
  onToggleLock?: () => void;
  position: { x: number; y: number } | null;
  onPositionChange: (position: { x: number; y: number }) => void;
  containerSize: { width: number; height: number };
  topInset?: number;
  bottomInset?: number;
  edgePadding?: number;
}

const BRAND_BADGES: Record<
  ScooterBrandId,
  { label: string; color: string; bg: string }
> = {
  ninebot: {
    label: 'NINEBOT',
    color: '#22D3EE',
    bg: 'rgba(34, 211, 238, 0.16)',
  },
  xiaomi: {
    label: 'XIAOMI',
    color: '#FB923C',
    bg: 'rgba(251, 146, 60, 0.18)',
  },
  vesc: {
    label: 'VESC',
    color: '#C084FC',
    bg: 'rgba(192, 132, 252, 0.18)',
  },
  apollo: {
    label: 'APOLLO',
    color: '#FACC15',
    bg: 'rgba(250, 204, 21, 0.18)',
  },
  'gps-fallback': {
    label: 'GPS BACKUP',
    color: '#FDE68A',
    bg: 'rgba(245, 158, 11, 0.22)',
  },
};

function getBatteryColor(percent: number | null): string {
  if (percent === null) {
    return '#64748B';
  }
  if (percent <= 18) {
    return '#EF4444';
  }
  if (percent <= 35) {
    return '#F59E0B';
  }
  return '#22C55E';
}

interface BatterySymbolProps {
  percent: number | null;
  color: string;
  size?: 'compact' | 'expanded';
}

/**
 * Crisp geometric battery symbol with outer shell, proportional colored charge fill,
 * and positive terminal nub.
 */
const BatterySymbol: React.FC<BatterySymbolProps> = ({
  percent,
  color,
  size = 'expanded',
}) => {
  const isCompact = size === 'compact';
  const fillRatio =
    percent === null ? 0 : Math.max(6, Math.min(100, Math.round(percent)));

  return (
    <View style={styles.batteryIconRow}>
      <View
        style={[
          styles.batteryBody,
          isCompact ? styles.batteryBodyCompact : styles.batteryBodyExpanded,
          { borderColor: percent !== null && percent <= 18 ? color : '#94A3B8' },
        ]}
      >
        <View
          style={[
            styles.batteryFillLevel,
            {
              width: `${fillRatio}%`,
              backgroundColor: color,
            },
          ]}
        />
      </View>
      <View
        style={[
          styles.batteryCap,
          isCompact ? styles.batteryCapCompact : styles.batteryCapExpanded,
          { backgroundColor: percent !== null && percent <= 18 ? color : '#94A3B8' },
        ]}
      />
    </View>
  );
};

/**
 * Floating draggable odometer/telemetry HUD supporting compact pill vs expanded view,
 * viewport clamping, corner-snapping on release, lock mode, encryption badge, and km/mi toggle.
 */
export const DraggableHud: React.FC<DraggableHudProps> = ({
  telemetry,
  connectionStatus = 'disconnected',
  backupReason = null,
  onRetryBle,
  distanceUnit,
  onToggleUnit,
  compact,
  onToggleCompact,
  hudLocked,
  onToggleLock,
  position,
  onPositionChange,
  containerSize,
  topInset = 12,
  bottomInset = 12,
  edgePadding = 12,
}) => {
  const [cardSize, setCardSize] = useState(() => ({
    width: compact ? 228 : 264,
    height: compact ? 68 : 236,
  }));

  const bounds: HudBounds = useMemo(
    () => ({
      containerWidth: Math.max(240, containerSize.width),
      containerHeight: Math.max(320, containerSize.height),
      cardWidth: cardSize.width,
      cardHeight: cardSize.height,
      topInset,
      bottomInset,
      edgePadding,
    }),
    [
      bottomInset,
      cardSize.height,
      cardSize.width,
      containerSize.height,
      containerSize.width,
      edgePadding,
      topInset,
    ]
  );

  const initialPos = useMemo(
    () =>
      position
        ? clampHudPosition(position.x, position.y, bounds)
        : getDefaultHudPosition(bounds),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const pan = useRef(new Animated.ValueXY(initialPos)).current;
  const currentPosRef = useRef(initialPos);
  const dragOriginRef = useRef(initialPos);
  const isDraggingRef = useRef(false);

  const latestRef = useRef({
    hudLocked,
    bounds,
    onPositionChange,
  });
  latestRef.current = { hudLocked, bounds, onPositionChange };

  useEffect(() => {
    if (isDraggingRef.current) {
      return;
    }
    const clampedTarget = position
      ? clampHudPosition(position.x, position.y, bounds)
      : getDefaultHudPosition(bounds);

    currentPosRef.current = clampedTarget;
    pan.setValue(clampedTarget);
  }, [bounds, pan, position]);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_, gestureState) => {
        if (latestRef.current.hudLocked) {
          return false;
        }
        return Math.abs(gestureState.dx) > 5 || Math.abs(gestureState.dy) > 5;
      },
      onPanResponderGrant: () => {
        isDraggingRef.current = true;
        dragOriginRef.current = { ...currentPosRef.current };
      },
      onPanResponderMove: (_, gestureState) => {
        const nextPos = clampHudPosition(
          dragOriginRef.current.x + gestureState.dx,
          dragOriginRef.current.y + gestureState.dy,
          latestRef.current.bounds
        );
        currentPosRef.current = nextPos;
        pan.setValue(nextPos);
      },
      onPanResponderRelease: (_, gestureState) => {
        isDraggingRef.current = false;
        const snapped = snapHudToNearestCorner(
          dragOriginRef.current.x + gestureState.dx,
          dragOriginRef.current.y + gestureState.dy,
          latestRef.current.bounds
        );
        currentPosRef.current = snapped;
        Animated.spring(pan, {
          toValue: snapped,
          useNativeDriver: false,
          speed: 22,
          bounciness: 6,
        }).start();
        latestRef.current.onPositionChange(snapped);
      },
      onPanResponderTerminate: (_, gestureState) => {
        isDraggingRef.current = false;
        const snapped = snapHudToNearestCorner(
          dragOriginRef.current.x + gestureState.dx,
          dragOriginRef.current.y + gestureState.dy,
          latestRef.current.bounds
        );
        currentPosRef.current = snapped;
        pan.setValue(snapped);
        latestRef.current.onPositionChange(snapped);
      },
    })
  ).current;

  const handleLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (
      width > 0 &&
      height > 0 &&
      (Math.abs(width - cardSize.width) > 1 ||
        Math.abs(height - cardSize.height) > 1)
    ) {
      setCardSize({ width, height });
    }
  };

  const brandId: ScooterBrandId = telemetry?.brand ?? 'gps-fallback';
  const brandMeta = BRAND_BADGES[brandId];
  const encrypted = telemetry?.encryptedSession ?? false;
  const speedValue = Math.round(
    convertSpeed(telemetry?.speedKmh ?? 0, distanceUnit)
  );
  const speedUnitLabel = distanceUnit === 'mi' ? 'mph' : 'km/h';
  const batteryPercent = telemetry?.batteryPercent ?? null;
  const batteryColor = getBatteryColor(batteryPercent);
  const batteryDisplay =
    batteryPercent !== null ? `${Math.round(batteryPercent)}%` : '--%';
  const voltageDisplay =
    telemetry?.packVoltageV !== null && telemetry?.packVoltageV !== undefined
      ? `${telemetry.packVoltageV.toFixed(1)} V`
      : '-- V';
  const odometerNumber =
    telemetry !== null
      ? convertDistance(telemetry.odometerKm, distanceUnit).toFixed(1)
      : '--';
  const tripDisplay =
    telemetry !== null
      ? formatDistance(telemetry.tripKm, distanceUnit, 2)
      : `-- ${distanceUnit}`;
  const rangeDisplay =
    telemetry?.estimatedRangeKm !== null &&
    telemetry?.estimatedRangeKm !== undefined
      ? formatDistance(telemetry.estimatedRangeKm, distanceUnit)
      : `-- ${distanceUnit}`;

  const isLiveBle =
    telemetry?.source === 'ble' ||
    (connectionStatus === 'connected' && telemetry?.source !== 'gps-fallback');
  const isGpsBackup = telemetry?.source === 'gps-fallback';

  return (
    <Animated.View
      onLayout={handleLayout}
      {...panResponder.panHandlers}
      style={[
        styles.wrapper,
        compact ? styles.compactCard : styles.expandedCard,
        {
          transform: [{ translateX: pan.x }, { translateY: pan.y }],
        },
      ]}
    >
      {compact ? (
        <View style={styles.compactRow}>
          <View style={styles.compactLeft}>
            <View style={styles.badgeRow}>
              <View style={[styles.brandPill, { backgroundColor: brandMeta.bg }]}>
                <Text style={[styles.brandText, { color: brandMeta.color }]}>
                  {brandMeta.label}
                </Text>
              </View>
              <Text
                accessibilityLabel={
                  encrypted ? 'Encrypted telemetry session' : 'Unencrypted session'
                }
                style={styles.lockGlyph}
              >
                {encrypted ? '🔒' : '🔓'}
              </Text>
              <Text style={styles.compactOdoMini} numberOfLines={1}>
                {isGpsBackup ? 'GPS ' : ''}
                {odometerNumber} {distanceUnit}
              </Text>
            </View>

            <View style={styles.compactSpeedRow}>
              <Text style={styles.compactSpeed}>{speedValue}</Text>
              <Text style={styles.compactSpeedUnit}>{speedUnitLabel}</Text>
              <View style={styles.compactBatteryChip}>
                <BatterySymbol
                  percent={batteryPercent}
                  color={batteryColor}
                  size="compact"
                />
                <Text
                  style={[styles.compactBatteryText, { color: batteryColor }]}
                >
                  {batteryDisplay}
                </Text>
              </View>
            </View>
          </View>

          <View style={styles.compactActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Switch unit from ${distanceUnit}`}
              onPress={onToggleUnit}
              style={styles.microBtn}
            >
              <Text style={styles.microBtnText}>
                {distanceUnit.toUpperCase()}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Expand odometer HUD"
              onPress={onToggleCompact}
              style={styles.microBtn}
            >
              <Text style={styles.microBtnText}>⤢</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View>
          <View style={styles.headerRow}>
            <View style={styles.headerLeft}>
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: isLiveBle ? '#22C55E' : '#38BDF8' },
                ]}
              />
              <View style={[styles.brandPill, { backgroundColor: brandMeta.bg }]}>
                <Text style={[styles.brandText, { color: brandMeta.color }]}>
                  {brandMeta.label}
                </Text>
              </View>
              <View
                accessibilityLabel={
                  encrypted
                    ? 'Encrypted scooter session'
                    : 'Unencrypted or fallback session'
                }
                style={[
                  styles.encPill,
                  encrypted ? styles.encPillActive : styles.encPillInactive,
                ]}
              >
                <Text style={styles.encText}>
                  {encrypted ? '🔒 ENC' : '🔓'}
                </Text>
              </View>
            </View>

            <View style={styles.headerActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Switch distance unit from ${distanceUnit}`}
                onPress={onToggleUnit}
                style={styles.microBtn}
              >
                <Text style={styles.microBtnText}>
                  {distanceUnit.toUpperCase()}
                </Text>
              </Pressable>

              {onToggleLock ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    hudLocked ? 'Unlock HUD drag' : 'Lock HUD position'
                  }
                  onPress={onToggleLock}
                  style={[
                    styles.microBtn,
                    hudLocked ? styles.microBtnActive : null,
                  ]}
                >
                  <Text style={styles.microBtnText}>
                    {hudLocked ? 'PIN' : 'DRAG'}
                  </Text>
                </Pressable>
              ) : null}

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Collapse HUD to compact pill"
                onPress={onToggleCompact}
                style={styles.microBtn}
              >
                <Text style={styles.microBtnText}>⤡</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.speedHeroRow}>
            <View style={styles.speedBlock}>
              <Text style={styles.heroSpeed}>{speedValue}</Text>
              <Text style={styles.heroUnit}>{speedUnitLabel}</Text>
            </View>

            <View style={styles.batteryRight}>
              <View style={styles.batteryHeroInline}>
                <BatterySymbol
                  percent={batteryPercent}
                  color={batteryColor}
                  size="expanded"
                />
                <Text style={[styles.batteryBig, { color: batteryColor }]}>
                  {batteryDisplay}
                </Text>
              </View>
              <Text style={styles.voltageText}>{voltageDisplay}</Text>
            </View>
          </View>

          <View style={styles.odoHeroBox}>
            <Text style={styles.odoHeroLabel}>
              {isGpsBackup ? 'GPS ODO' : 'SCOOTER ODO'}
            </Text>
            <View style={styles.odoHeroValueRow}>
              <Text style={styles.odoHeroValue} numberOfLines={1}>
                {odometerNumber}
              </Text>
              <Text style={styles.odoHeroUnit}>{distanceUnit}</Text>
            </View>
          </View>

          <View style={styles.metricsRow}>
            <View style={styles.metricCell}>
              <Text style={styles.metricLabel}>TRIP</Text>
              <Text style={styles.metricValue} numberOfLines={1}>
                {tripDisplay}
              </Text>
            </View>
            <View style={styles.metricCell}>
              <Text style={styles.metricLabel}>RANGE</Text>
              <Text style={styles.metricValue} numberOfLines={1}>
                {rangeDisplay}
              </Text>
            </View>
            <View style={styles.metricCell}>
              <Text style={styles.metricLabel}>MODE</Text>
              <Text style={styles.metricValue} numberOfLines={1}>
                {telemetry?.rideMode ??
                  (telemetry?.currentA !== null &&
                  telemetry?.currentA !== undefined
                    ? `${telemetry.currentA.toFixed(1)}A`
                    : '--')}
              </Text>
            </View>
          </View>

          {isGpsBackup && (backupReason || onRetryBle) ? (
            <View style={styles.backupRow}>
              <Text style={styles.backupReasonText} numberOfLines={1}>
                {backupReason ?? 'GPS Backup Active'}
              </Text>
              {onRetryBle ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Retry scooter BLE scan"
                  onPress={onRetryBle}
                  style={styles.retryBleBtn}
                >
                  <Text style={styles.retryBleText}>Retry BLE</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          <View style={styles.footerRow}>
            <Text style={styles.footerText} numberOfLines={1}>
              {telemetry?.rideMode ? `${telemetry.rideMode} • ` : ''}
              {telemetry?.currentA !== null && telemetry?.currentA !== undefined
                ? `${telemetry.currentA.toFixed(1)}A`
                : telemetry?.driverName ?? 'Standby'}
            </Text>
            <Text style={styles.dragHint}>
              {hudLocked ? 'Locked' : 'Drag to corner'}
            </Text>
          </View>
        </View>
      )}
    </Animated.View>
  );
};

export default DraggableHud;

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: 0,
    top: 0,
    zIndex: 30,
    backgroundColor: 'rgba(10, 15, 28, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.28)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.42,
    shadowRadius: 12,
    elevation: 9,
  },
  compactCard: {
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minWidth: 224,
  },
  expandedCard: {
    borderRadius: 18,
    paddingHorizontal: 13,
    paddingVertical: 11,
    width: 264,
  },
  compactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  compactLeft: {
    gap: 2,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  compactSpeedRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
  },
  compactSpeed: {
    color: '#F8FAFC',
    fontSize: 22,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  compactSpeedUnit: {
    color: '#94A3B8',
    fontSize: 11,
    fontWeight: '600',
  },
  compactBatteryChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginLeft: 6,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(30, 41, 59, 0.9)',
  },
  compactBatteryText: {
    fontSize: 12,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  compactOdoMini: {
    color: '#94A3B8',
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    marginLeft: 2,
  },
  compactActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  brandPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  brandText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  lockGlyph: {
    fontSize: 10,
  },
  encPill: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 6,
  },
  encPillActive: {
    backgroundColor: 'rgba(34, 197, 94, 0.16)',
  },
  encPillInactive: {
    backgroundColor: 'rgba(148, 163, 184, 0.14)',
  },
  encText: {
    color: '#CBD5E1',
    fontSize: 9,
    fontWeight: '700',
  },
  microBtn: {
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 7,
    backgroundColor: 'rgba(51, 65, 85, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.22)',
  },
  microBtnActive: {
    backgroundColor: 'rgba(14, 165, 233, 0.28)',
    borderColor: '#38BDF8',
  },
  microBtnText: {
    color: '#E2E8F0',
    fontSize: 10,
    fontWeight: '700',
  },
  speedHeroRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  speedBlock: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 5,
  },
  heroSpeed: {
    color: '#FFFFFF',
    fontSize: 36,
    lineHeight: 38,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  heroUnit: {
    color: '#94A3B8',
    fontSize: 13,
    fontWeight: '700',
  },
  batteryRight: {
    alignItems: 'flex-end',
    gap: 2,
  },
  batteryHeroInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  batteryIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  batteryBody: {
    borderWidth: 1.8,
    borderRadius: 4,
    padding: 2,
    justifyContent: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
  },
  batteryBodyExpanded: {
    width: 34,
    height: 18,
  },
  batteryBodyCompact: {
    width: 24,
    height: 13,
  },
  batteryFillLevel: {
    height: '100%',
    borderRadius: 2,
  },
  batteryCap: {
    borderTopRightRadius: 2,
    borderBottomRightRadius: 2,
    marginLeft: 1.5,
  },
  batteryCapExpanded: {
    width: 3,
    height: 9,
  },
  batteryCapCompact: {
    width: 2.5,
    height: 6,
  },
  batteryBig: {
    fontSize: 18,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  voltageText: {
    color: '#94A3B8',
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  odoHeroBox: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 11,
    backgroundColor: 'rgba(15, 23, 42, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.25)',
    marginBottom: 8,
  },
  odoHeroLabel: {
    color: '#94A3B8',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  odoHeroValueRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
  },
  odoHeroValue: {
    color: '#F8FAFC',
    fontSize: 23,
    lineHeight: 26,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  odoHeroUnit: {
    color: '#38BDF8',
    fontSize: 13,
    fontWeight: '800',
  },
  metricsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 6,
    paddingTop: 7,
    borderTopWidth: 1,
    borderTopColor: 'rgba(148, 163, 184, 0.16)',
  },
  metricCell: {
    flex: 1,
  },
  metricLabel: {
    color: '#64748B',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  metricValue: {
    color: '#F1F5F9',
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    marginTop: 1,
  },
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 7,
  },
  backupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    marginTop: 7,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: 'rgba(245, 158, 11, 0.2)',
  },
  backupReasonText: {
    flex: 1,
    color: '#FDE68A',
    fontSize: 10,
    fontWeight: '600',
  },
  retryBleBtn: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    backgroundColor: 'rgba(56, 189, 248, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.45)',
  },
  retryBleText: {
    color: '#BAE6FD',
    fontSize: 10,
    fontWeight: '800',
  },
  footerText: {
    color: '#94A3B8',
    fontSize: 10,
    fontWeight: '600',
    maxWidth: 135,
  },
  dragHint: {
    color: '#64748B',
    fontSize: 10,
    fontWeight: '600',
  },
});
