import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  formatDistance,
  formatDurationEta,
  formatStepDistance,
  type DistanceUnit,
} from '../maps/rangeAnalyzer';
import type { ComputedRoute, RangeAssessment, RouteStep } from '../maps/types';

export interface NavigationBannerProps {
  route: ComputedRoute;
  currentStepIndex?: number;
  remainingDistanceMeters?: number;
  remainingDurationSeconds?: number;
  rangeAssessment: RangeAssessment;
  distanceUnit: DistanceUnit;
  isRerouting?: boolean;
  onAdvanceStep?: () => void;
  onClearRoute?: () => void;
}

function getManeuverGlyph(maneuver: string): string {
  const normalized = maneuver.toUpperCase();
  if (normalized.includes('ARRIVE')) return '⚑';
  if (normalized.includes('UTURN')) return '↩';
  if (normalized.includes('ROUNDABOUT')) return '↻';
  if (normalized.includes('SLIGHT_LEFT')) return '↖';
  if (normalized.includes('SLIGHT_RIGHT')) return '↗';
  if (normalized.includes('LEFT')) return '←';
  if (normalized.includes('RIGHT')) return '→';
  if (normalized.includes('DEPART')) return '▲';
  return '↑';
}

function getRangeStyle(status: RangeAssessment['status']): {
  bg: string;
  border: string;
  text: string;
  dot: string;
} {
  switch (status) {
    case 'ok':
      return {
        bg: 'rgba(34, 197, 94, 0.16)',
        border: 'rgba(34, 197, 94, 0.45)',
        text: '#86EFAC',
        dot: '#22C55E',
      };
    case 'tight':
      return {
        bg: 'rgba(245, 158, 11, 0.18)',
        border: 'rgba(245, 158, 11, 0.5)',
        text: '#FDE68A',
        dot: '#F59E0B',
      };
    case 'insufficient':
      return {
        bg: 'rgba(239, 68, 68, 0.22)',
        border: 'rgba(239, 68, 68, 0.6)',
        text: '#FCA5A5',
        dot: '#EF4444',
      };
    case 'unknown':
    default:
      return {
        bg: 'rgba(100, 116, 139, 0.22)',
        border: 'rgba(148, 163, 184, 0.35)',
        text: '#CBD5E1',
        dot: '#94A3B8',
      };
  }
}

/**
 * Top turn-by-turn navigation instruction banner showing next maneuver, step distance,
 * remaining distance & ETA, and battery RangeAssessment warning badge.
 */
export const NavigationBanner: React.FC<NavigationBannerProps> = ({
  route,
  currentStepIndex = 0,
  remainingDistanceMeters,
  remainingDurationSeconds,
  rangeAssessment,
  distanceUnit,
  isRerouting = false,
  onAdvanceStep,
  onClearRoute,
}) => {
  const safeIndex = Math.max(
    0,
    Math.min(currentStepIndex, Math.max(0, route.steps.length - 1))
  );
  const currentStep: RouteStep | undefined = route.steps[safeIndex];
  const maneuver = currentStep?.maneuver ?? 'STRAIGHT';
  const instruction =
    currentStep?.instruction ?? `Continue toward ${route.destinationLabel}`;
  const stepDistance = currentStep?.distanceMeters ?? route.distanceMeters;

  const totalRemainingMeters =
    remainingDistanceMeters !== undefined
      ? Math.max(0, remainingDistanceMeters)
      : route.distanceMeters;

  const totalRemainingSeconds =
    remainingDurationSeconds !== undefined
      ? Math.max(0, remainingDurationSeconds)
      : route.durationSeconds;

  const rangePalette = getRangeStyle(rangeAssessment.status);

  return (
    <View style={styles.container}>
      <View style={styles.topRow}>
        <View style={styles.maneuverBox}>
          <Text style={styles.maneuverGlyph}>
            {getManeuverGlyph(maneuver)}
          </Text>
          <Text style={styles.stepDist}>
            {formatStepDistance(stepDistance, distanceUnit)}
          </Text>
        </View>

        <View style={styles.instructionCol}>
          <View style={styles.metaHeader}>
            <Text style={styles.destLabel} numberOfLines={1}>
              {route.destinationLabel}
            </Text>
            <View style={styles.sourceBadge}>
              <Text style={styles.sourceBadgeText}>
                {isRerouting
                  ? 'REROUTING…'
                  : route.source === 'offline-demo'
                    ? 'DEMO'
                    : 'LIVE'}
              </Text>
            </View>
          </View>

          <Text style={styles.instructionText} numberOfLines={2}>
            {instruction}
          </Text>

          <View style={styles.etaRow}>
            <Text style={styles.etaText}>
              {formatDurationEta(totalRemainingSeconds)} •{' '}
              {formatDistance(totalRemainingMeters / 1000, distanceUnit)} left
            </Text>
            {route.steps.length > 1 ? (
              <Text style={styles.stepCount}>
                Step {safeIndex + 1}/{route.steps.length}
              </Text>
            ) : null}
          </View>
        </View>

        <View style={styles.actionCol}>
          {onAdvanceStep && safeIndex < route.steps.length - 1 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next maneuver step"
              onPress={onAdvanceStep}
              style={styles.iconBtn}
            >
              <Text style={styles.iconBtnText}>›</Text>
            </Pressable>
          ) : null}
          {onClearRoute ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="End navigation"
              onPress={onClearRoute}
              style={styles.closeBtn}
            >
              <Text style={styles.closeBtnText}>✕</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      <View
        accessibilityRole="text"
        accessibilityLabel={`Range status: ${rangeAssessment.message}`}
        style={[
          styles.rangeBadge,
          {
            backgroundColor: rangePalette.bg,
            borderColor: rangePalette.border,
          },
        ]}
      >
        <View
          style={[styles.rangeDot, { backgroundColor: rangePalette.dot }]}
        />
        <Text
          style={[styles.rangeText, { color: rangePalette.text }]}
          numberOfLines={1}
        >
          {rangeAssessment.message}
        </Text>
      </View>
    </View>
  );
};

export default NavigationBanner;

const styles = StyleSheet.create({
  container: {
    borderRadius: 18,
    backgroundColor: 'rgba(10, 15, 28, 0.94)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.28)',
    padding: 12,
    gap: 9,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.4,
    shadowRadius: 12,
    elevation: 8,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  maneuverBox: {
    width: 56,
    height: 56,
    borderRadius: 14,
    backgroundColor: 'rgba(14, 165, 233, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.4)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  maneuverGlyph: {
    color: '#38BDF8',
    fontSize: 22,
    fontWeight: '800',
    lineHeight: 24,
  },
  stepDist: {
    color: '#E0F2FE',
    fontSize: 11,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  instructionCol: {
    flex: 1,
    gap: 2,
  },
  metaHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  destLabel: {
    flex: 1,
    color: '#94A3B8',
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  sourceBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 5,
    backgroundColor: 'rgba(51, 65, 85, 0.85)',
  },
  sourceBadgeText: {
    color: '#BAE6FD',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  instructionText: {
    color: '#F8FAFC',
    fontSize: 16,
    fontWeight: '800',
    lineHeight: 20,
  },
  etaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  etaText: {
    color: '#38BDF8',
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  stepCount: {
    color: '#64748B',
    fontSize: 11,
    fontWeight: '700',
  },
  actionCol: {
    gap: 6,
    alignItems: 'center',
  },
  iconBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(51, 65, 85, 0.7)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnText: {
    color: '#E2E8F0',
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 20,
  },
  closeBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(239, 68, 68, 0.18)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.38)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '800',
  },
  rangeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
  },
  rangeDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  rangeText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
  },
});
