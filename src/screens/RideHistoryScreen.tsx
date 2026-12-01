import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatDistance, formatDurationEta, formatSpeed } from '../maps';
import {
  exportRideToGpx,
  type RideRepository,
  type RideSummaryStats,
} from '../storage';
import type { RideRecord, UserPreferences } from '../storage/types';

export interface RideHistoryScreenProps {
  rideRepository: RideRepository;
  preferences: UserPreferences;
  ridesVersion: number;
}

const EMPTY_STATS: RideSummaryStats = {
  totalRides: 0,
  totalDistanceKm: 0,
  totalDurationMs: 0,
  maxSpeedKmh: 0,
  avgSpeedKmh: 0,
};

function formatDateLabel(timestampMs: number): string {
  try {
    return new Date(timestampMs).toLocaleString();
  } catch {
    return String(timestampMs);
  }
}

/**
 * Ride history screen listing SQLite-persisted rides, aggregate stats,
 * detailed ride summaries, GPX 1.1 preview/copy/share, and ride deletion.
 */
export const RideHistoryScreen: React.FC<RideHistoryScreenProps> = ({
  rideRepository,
  preferences,
  ridesVersion,
}) => {
  const insets = useSafeAreaInsets();
  const [rides, setRides] = useState<RideRecord[]>([]);
  const [stats, setStats] = useState<RideSummaryStats>(EMPTY_STATS);
  const [selectedRideId, setSelectedRideId] = useState<string | null>(null);
  const [gpxFeedback, setGpxFeedback] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    try {
      const [list, summary] = await Promise.all([
        rideRepository.listRides(),
        rideRepository.getSummaryStats(),
      ]);
      setRides(list);
      setStats(summary);
      if (
        selectedRideId !== null &&
        !list.some((item) => item.id === selectedRideId)
      ) {
        setSelectedRideId(null);
      }
    } finally {
      setLoading(false);
    }
  }, [rideRepository, selectedRideId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory, ridesVersion]);

  const selectedRide = useMemo(
    () => rides.find((r) => r.id === selectedRideId) ?? null,
    [rides, selectedRideId]
  );

  const selectedGpx = useMemo(
    () => (selectedRide ? exportRideToGpx(selectedRide) : null),
    [selectedRide]
  );

  const handleCopyOrShareGpx = async () => {
    if (!selectedRide || !selectedGpx) {
      return;
    }
    setGpxFeedback(null);
    try {
      if (
        Platform.OS === 'web' &&
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(selectedGpx);
        setGpxFeedback('GPX 1.1 XML copied to clipboard');
        return;
      }

      await Share.share({
        title: `${selectedRide.scooterName} Ride GPX`,
        message: selectedGpx,
      });
      setGpxFeedback('GPX 1.1 export sheet opened');
    } catch (err) {
      setGpxFeedback(
        err instanceof Error ? err.message : 'Unable to copy/share GPX'
      );
    }
  };

  const handleDeleteRide = async (id: string) => {
    await rideRepository.deleteRide(id);
    if (selectedRideId === id) {
      setSelectedRideId(null);
    }
    await loadHistory();
  };

  const unit = preferences.distanceUnit;

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + 14, paddingBottom: 28 },
      ]}
    >
      <View style={styles.headerRow}>
        <Text style={styles.title}>Ride History</Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            void loadHistory();
          }}
          style={styles.refreshBtn}
        >
          <Text style={styles.refreshBtnText}>Refresh</Text>
        </Pressable>
      </View>

      {/* Aggregate Summary Stats */}
      <View style={styles.statsCard}>
        <Text style={styles.cardTitle}>Lifetime Summary</Text>
        <View style={styles.statsGrid}>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>RIDES</Text>
            <Text style={styles.statValue}>{stats.totalRides}</Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>DISTANCE</Text>
            <Text style={styles.statValue}>
              {formatDistance(stats.totalDistanceKm, unit)}
            </Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>TIME</Text>
            <Text style={styles.statValue}>
              {formatDurationEta(Math.round(stats.totalDurationMs / 1000))}
            </Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>MAX SPEED</Text>
            <Text style={styles.statValue}>
              {formatSpeed(stats.maxSpeedKmh, unit)}
            </Text>
          </View>
          <View style={styles.statBox}>
            <Text style={styles.statLabel}>AVG SPEED</Text>
            <Text style={styles.statValue}>
              {formatSpeed(stats.avgSpeedKmh, unit)}
            </Text>
          </View>
        </View>
      </View>

      {/* Selected Ride Detail + GPX 1.1 Inspector */}
      {selectedRide && selectedGpx ? (
        <View style={styles.detailCard}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>
              {selectedRide.destinationLabel ?? 'Free Ride'}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setSelectedRideId(null);
                setGpxFeedback(null);
              }}
              style={styles.closeBtn}
            >
              <Text style={styles.closeBtnText}>Close</Text>
            </Pressable>
          </View>

          <Text style={styles.metaText}>
            {selectedRide.scooterName} ({selectedRide.brand.toUpperCase()} •{' '}
            {selectedRide.source})
          </Text>
          <Text style={styles.metaText}>
            {formatDateLabel(selectedRide.startedAtMs)} •{' '}
            {formatDurationEta(
              Math.max(
                0,
                Math.round(
                  (selectedRide.endedAtMs - selectedRide.startedAtMs) / 1000
                )
              )
            )}
          </Text>

          <View style={styles.statsGrid}>
            <View style={styles.statBox}>
              <Text style={styles.statLabel}>TRIP</Text>
              <Text style={styles.statValue}>
                {formatDistance(selectedRide.tripDistanceKm, unit, 2)}
              </Text>
            </View>
            <View style={styles.statBox}>
              <Text style={styles.statLabel}>ODO END</Text>
              <Text style={styles.statValue}>
                {formatDistance(selectedRide.odometerEndKm, unit)}
              </Text>
            </View>
            <View style={styles.statBox}>
              <Text style={styles.statLabel}>BATTERY</Text>
              <Text style={styles.statValue}>
                {selectedRide.batteryStartPercent !== null
                  ? `${Math.round(selectedRide.batteryStartPercent)}%`
                  : '--'}{' '}
                →{' '}
                {selectedRide.batteryEndPercent !== null
                  ? `${Math.round(selectedRide.batteryEndPercent)}%`
                  : '--'}
              </Text>
            </View>
            <View style={styles.statBox}>
              <Text style={styles.statLabel}>GPS PTS</Text>
              <Text style={styles.statValue}>
                {selectedRide.trackPoints.length}
              </Text>
            </View>
          </View>

          <View style={styles.gpxHeader}>
            <Text style={styles.subLabel}>GPX 1.1 Export Preview</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void handleCopyOrShareGpx();
              }}
              style={styles.copyBtn}
            >
              <Text style={styles.copyBtnText}>
                {Platform.OS === 'web' ? 'Copy GPX' : 'Copy / Share GPX'}
              </Text>
            </Pressable>
          </View>

          {gpxFeedback ? (
            <Text style={styles.feedbackText}>{gpxFeedback}</Text>
          ) : null}

          <ScrollView horizontal style={styles.gpxBox}>
            <Text selectable style={styles.gpxCode}>
              {selectedGpx}
            </Text>
          </ScrollView>
        </View>
      ) : null}

      {/* Saved Rides List */}
      {loading && rides.length === 0 ? (
        <Text style={styles.emptyText}>Loading saved rides…</Text>
      ) : rides.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>No saved rides yet</Text>
          <Text style={styles.emptyText}>
            Tap "● Rec Ride" on the Ride Map tab while riding (or running the
            Ninebot Simulator) and stop to save your trip + GPX track here.
          </Text>
        </View>
      ) : (
        <View style={styles.list}>
          {rides.map((ride) => {
            const durationSec = Math.max(
              0,
              Math.round((ride.endedAtMs - ride.startedAtMs) / 1000)
            );
            const isSelected = ride.id === selectedRideId;
            return (
              <View
                key={ride.id}
                style={[
                  styles.rideCard,
                  isSelected ? styles.rideCardSelected : null,
                ]}
              >
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setSelectedRideId(ride.id);
                    setGpxFeedback(null);
                  }}
                  style={styles.rideMain}
                >
                  <View style={styles.rideTop}>
                    <Text style={styles.rideDest} numberOfLines={1}>
                      {ride.destinationLabel ?? 'Free Ride'}
                    </Text>
                    <Text style={styles.rideDist}>
                      {formatDistance(ride.tripDistanceKm, unit, 2)}
                    </Text>
                  </View>

                  <Text style={styles.rideSub}>
                    {ride.scooterName} • {formatDurationEta(durationSec)} • Max{' '}
                    {formatSpeed(ride.maxSpeedKmh, unit)} •{' '}
                    {ride.trackPoints.length} pts
                  </Text>
                  <Text style={styles.rideDate}>
                    {formatDateLabel(ride.startedAtMs)}
                  </Text>
                </Pressable>

                <View style={styles.rideActions}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setSelectedRideId(ride.id);
                      setGpxFeedback(null);
                    }}
                    style={styles.inspectBtn}
                  >
                    <Text style={styles.inspectBtnText}>GPX</Text>
                  </Pressable>

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Delete ride ${
                      ride.destinationLabel ?? ride.id
                    }`}
                    onPress={() => {
                      void handleDeleteRide(ride.id);
                    }}
                    style={styles.deleteBtn}
                  >
                    <Text style={styles.deleteBtnText}>Delete</Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      )}
    </ScrollView>
  );
};

export default RideHistoryScreen;

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#070D19',
  },
  content: {
    paddingHorizontal: 16,
    gap: 14,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    color: '#F8FAFC',
    fontSize: 24,
    fontWeight: '800',
  },
  refreshBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: 'rgba(30, 41, 59, 0.9)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
  },
  refreshBtnText: {
    color: '#38BDF8',
    fontSize: 12,
    fontWeight: '700',
  },
  statsCard: {
    borderRadius: 18,
    backgroundColor: '#0F172A',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.18)',
    padding: 14,
    gap: 10,
  },
  cardTitle: {
    color: '#F1F5F9',
    fontSize: 16,
    fontWeight: '800',
  },
  statsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  statBox: {
    minWidth: '30%',
    flex: 1,
    backgroundColor: 'rgba(30, 41, 59, 0.72)',
    borderRadius: 10,
    padding: 9,
  },
  statLabel: {
    color: '#64748B',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  statValue: {
    color: '#F8FAFC',
    fontSize: 14,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  detailCard: {
    borderRadius: 18,
    backgroundColor: '#0F172A',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.35)',
    padding: 14,
    gap: 10,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  closeBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: 'rgba(51, 65, 85, 0.8)',
  },
  closeBtnText: {
    color: '#E2E8F0',
    fontSize: 12,
    fontWeight: '700',
  },
  metaText: {
    color: '#94A3B8',
    fontSize: 12,
  },
  gpxHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  subLabel: {
    color: '#E2E8F0',
    fontSize: 13,
    fontWeight: '700',
  },
  copyBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#38BDF8',
  },
  copyBtnText: {
    color: '#082F49',
    fontSize: 12,
    fontWeight: '800',
  },
  feedbackText: {
    color: '#86EFAC',
    fontSize: 12,
    fontWeight: '700',
  },
  gpxBox: {
    maxHeight: 200,
    borderRadius: 10,
    backgroundColor: '#020617',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.2)',
    padding: 10,
  },
  gpxCode: {
    color: '#93C5FD',
    fontSize: 11,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  emptyCard: {
    borderRadius: 16,
    backgroundColor: '#0F172A',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.16)',
    padding: 18,
    gap: 6,
  },
  emptyTitle: {
    color: '#E2E8F0',
    fontSize: 15,
    fontWeight: '700',
  },
  emptyText: {
    color: '#94A3B8',
    fontSize: 13,
    lineHeight: 19,
  },
  list: {
    gap: 10,
  },
  rideCard: {
    borderRadius: 16,
    backgroundColor: '#0F172A',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.18)',
    padding: 12,
    gap: 8,
  },
  rideCardSelected: {
    borderColor: '#38BDF8',
  },
  rideMain: {
    gap: 3,
  },
  rideTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  rideDest: {
    flex: 1,
    color: '#F8FAFC',
    fontSize: 15,
    fontWeight: '800',
  },
  rideDist: {
    color: '#38BDF8',
    fontSize: 14,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  rideSub: {
    color: '#CBD5E1',
    fontSize: 12,
    fontWeight: '600',
  },
  rideDate: {
    color: '#64748B',
    fontSize: 11,
  },
  rideActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  inspectBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(56, 189, 248, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.35)',
  },
  inspectBtnText: {
    color: '#7DD3FC',
    fontSize: 12,
    fontWeight: '800',
  },
  deleteBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.35)',
  },
  deleteBtnText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '800',
  },
});
