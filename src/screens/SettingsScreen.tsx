import React, { useCallback, useEffect, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  buildPermissionChecklist,
  checkRidePermissions,
  requestRidePermissions,
} from '../services';
import type { PermissionChecklistItem, PlatformKind } from '../services/types';
import type { UserPreferences } from '../storage/types';

export interface SettingsScreenProps {
  preferences: UserPreferences;
  onUpdatePreferences: (partial: Partial<UserPreferences>) => Promise<void>;
  onResetPreferences: () => Promise<void>;
  onRequestLocationWatch: () => Promise<void>;
}

const LIVE_RIDER_CADENCE_OPTIONS = [30, 45, 60, 120];

function getCurrentPlatformKind(): PlatformKind {
  if (Platform.OS === 'android') return 'android';
  if (Platform.OS === 'ios') return 'ios';
  return 'web';
}

function getPermissionStatusStyle(
  status: PermissionChecklistItem['status']
): { label: string; color: string; bg: string } {
  switch (status) {
    case 'granted':
      return {
        label: 'GRANTED',
        color: '#86EFAC',
        bg: 'rgba(34, 197, 94, 0.16)',
      };
    case 'denied':
      return {
        label: 'DENIED',
        color: '#FCA5A5',
        bg: 'rgba(239, 68, 68, 0.18)',
      };
    case 'manual-check':
      return {
        label: 'MANUAL',
        color: '#CBD5E1',
        bg: 'rgba(100, 116, 139, 0.24)',
      };
    case 'undetermined':
    default:
      return {
        label: 'PENDING',
        color: '#FDE68A',
        bg: 'rgba(245, 158, 11, 0.18)',
      };
  }
}

/**
 * Settings screen managing platform permission checklist, distance units,
 * map/HUD/awake toggles, GPS range estimation specs, and preference resets.
 */
export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  preferences,
  onUpdatePreferences,
  onResetPreferences,
  onRequestLocationWatch,
}) => {
  const insets = useSafeAreaInsets();
  const [permissions, setPermissions] = useState<PermissionChecklistItem[]>(() =>
    buildPermissionChecklist(getCurrentPlatformKind())
  );
  const [checkingPerms, setCheckingPerms] = useState(false);

  const [reserveDraft, setReserveDraft] = useState(
    String(preferences.rangeReserveMarginKm)
  );
  const [capacityDraft, setCapacityDraft] = useState(
    String(preferences.gpsBatteryCapacityWh)
  );
  const [consumptionDraft, setConsumptionDraft] = useState(
    String(preferences.gpsConsumptionWhPerKm)
  );
  const [backupOdoDraft, setBackupOdoDraft] = useState(
    String(preferences.gpsBackupOdometerKm)
  );
  const [backupBattDraft, setBackupBattDraft] = useState(
    String(preferences.gpsBackupBatteryPercent)
  );
  const [savedToast, setSavedToast] = useState<string | null>(null);

  useEffect(() => {
    setReserveDraft(String(preferences.rangeReserveMarginKm));
    setCapacityDraft(String(preferences.gpsBatteryCapacityWh));
    setConsumptionDraft(String(preferences.gpsConsumptionWhPerKm));
    setBackupOdoDraft(String(preferences.gpsBackupOdometerKm));
    setBackupBattDraft(String(preferences.gpsBackupBatteryPercent));
  }, [
    preferences.gpsBackupBatteryPercent,
    preferences.gpsBackupOdometerKm,
    preferences.gpsBatteryCapacityWh,
    preferences.gpsConsumptionWhPerKm,
    preferences.rangeReserveMarginKm,
  ]);

  const refreshPermissions = useCallback(async () => {
    setCheckingPerms(true);
    try {
      const result = await checkRidePermissions();
      setPermissions(result.items);
    } finally {
      setCheckingPerms(false);
    }
  }, []);

  useEffect(() => {
    void refreshPermissions();
  }, [refreshPermissions]);

  useEffect(() => {
    if (!savedToast) {
      return;
    }
    const t = setTimeout(() => setSavedToast(null), 2400);
    return () => clearTimeout(t);
  }, [savedToast]);

  const handleRequestPermissions = async () => {
    setCheckingPerms(true);
    try {
      const result = await requestRidePermissions();
      setPermissions(result.items);
      const locationItem = result.items.find((i) => i.id === 'fine-location');
      if (locationItem?.status === 'granted') {
        await onRequestLocationWatch();
      }
      setSavedToast(
        result.allRequiredGranted
          ? 'All runtime permissions granted'
          : 'Permissions updated'
      );
    } finally {
      setCheckingPerms(false);
    }
  };

  const commitNumericPref = (
    key:
      | 'rangeReserveMarginKm'
      | 'gpsBatteryCapacityWh'
      | 'gpsConsumptionWhPerKm'
      | 'gpsBackupOdometerKm'
      | 'gpsBackupBatteryPercent',
    rawValue: string,
    minValue: number,
    fallback: number,
    maxValue?: number
  ) => {
    const parsed = Number.parseFloat(rawValue);
    if (!Number.isFinite(parsed) || parsed < minValue) {
      if (key === 'rangeReserveMarginKm') setReserveDraft(String(fallback));
      if (key === 'gpsBatteryCapacityWh') setCapacityDraft(String(fallback));
      if (key === 'gpsConsumptionWhPerKm') setConsumptionDraft(String(fallback));
      if (key === 'gpsBackupOdometerKm') setBackupOdoDraft(String(fallback));
      if (key === 'gpsBackupBatteryPercent') setBackupBattDraft(String(fallback));
      return;
    }
    const clamped =
      maxValue !== undefined ? Math.min(maxValue, parsed) : parsed;
    const rounded = Math.round(clamped * 10) / 10;
    void onUpdatePreferences({ [key]: rounded });
  };

  const stepNumericPref = (
    key:
      | 'rangeReserveMarginKm'
      | 'gpsBatteryCapacityWh'
      | 'gpsConsumptionWhPerKm'
      | 'gpsBackupOdometerKm'
      | 'gpsBackupBatteryPercent',
    current: number,
    delta: number,
    minValue: number,
    maxValue?: number
  ) => {
    const rawNext = Math.max(minValue, Math.round((current + delta) * 10) / 10);
    const next =
      maxValue !== undefined ? Math.min(maxValue, rawNext) : rawNext;
    void onUpdatePreferences({ [key]: next });
  };

  const handleResetAll = async () => {
    await onResetPreferences();
    setSavedToast('Preferences reset to defaults');
  };

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + 14, paddingBottom: 28 },
      ]}
    >
      <Text style={styles.title}>Settings & Permissions</Text>

      {savedToast ? (
        <View style={styles.toastBox}>
          <Text style={styles.toastText}>{savedToast}</Text>
        </View>
      ) : null}

      {/* Units & Display */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Display, Map & HUD</Text>

        <Text style={styles.label}>Distance & Speed Unit</Text>
        <View style={styles.segmentRow}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void onUpdatePreferences({ distanceUnit: 'km' });
            }}
            style={[
              styles.segmentBtn,
              preferences.distanceUnit === 'km' ? styles.segmentActive : null,
            ]}
          >
            <Text
              style={[
                styles.segmentText,
                preferences.distanceUnit === 'km'
                  ? styles.segmentTextActive
                  : null,
              ]}
            >
              Metric (km / km/h)
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void onUpdatePreferences({ distanceUnit: 'mi' });
            }}
            style={[
              styles.segmentBtn,
              preferences.distanceUnit === 'mi' ? styles.segmentActive : null,
            ]}
          >
            <Text
              style={[
                styles.segmentText,
                preferences.distanceUnit === 'mi'
                  ? styles.segmentTextActive
                  : null,
              ]}
            >
              Imperial (mi / mph)
            </Text>
          </Pressable>
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchCopy}>
            <Text style={styles.switchTitle}>High-Contrast Night Map</Text>
            <Text style={styles.switchSub}>
              Dark road styling for night glare reduction
            </Text>
          </View>
          <Switch
            value={preferences.highContrastMap}
            onValueChange={(value) => {
              void onUpdatePreferences({ highContrastMap: value });
            }}
            trackColor={{ false: '#334155', true: '#0284C7' }}
            thumbColor="#F8FAFC"
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchCopy}>
            <Text style={styles.switchTitle}>Keep Screen Awake</Text>
            <Text style={styles.switchSub}>
              Prevent display sleep while recording an active ride
            </Text>
          </View>
          <Switch
            value={preferences.keepScreenAwake}
            onValueChange={(value) => {
              void onUpdatePreferences({ keepScreenAwake: value });
            }}
            trackColor={{ false: '#334155', true: '#0284C7' }}
            thumbColor="#F8FAFC"
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchCopy}>
            <Text style={styles.switchTitle}>Lock HUD Position</Text>
            <Text style={styles.switchSub}>
              Pin odometer card in its corner during bumpy rides
            </Text>
          </View>
          <Switch
            value={preferences.hudLocked}
            onValueChange={(value) => {
              void onUpdatePreferences({ hudLocked: value });
            }}
            trackColor={{ false: '#334155', true: '#0284C7' }}
            thumbColor="#F8FAFC"
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchCopy}>
            <Text style={styles.switchTitle}>Warn on Tight Range</Text>
            <Text style={styles.switchSub}>
              Show amber alert when remaining reserve falls below margin
            </Text>
          </View>
          <Switch
            value={preferences.warnOnTightRange}
            onValueChange={(value) => {
              void onUpdatePreferences({ warnOnTightRange: value });
            }}
            trackColor={{ false: '#334155', true: '#0284C7' }}
            thumbColor="#F8FAFC"
          />
        </View>

        <Pressable
          accessibilityRole="button"
          onPress={() => {
            void onUpdatePreferences({ hudPosition: null });
            setSavedToast('HUD position reset to default corner');
          }}
          style={styles.outlineBtn}
        >
          <Text style={styles.outlineBtnText}>Reset HUD Corner Position</Text>
        </Pressable>
      </View>

      {/* Range & GPS Battery Model */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Range & GPS Battery Spec</Text>

        <View style={styles.numericRow}>
          <View style={styles.numericCopy}>
            <Text style={styles.switchTitle}>Reserve Margin (km)</Text>
            <Text style={styles.switchSub}>
              Minimum buffer before Tight Range warning
            </Text>
          </View>
          <View style={styles.stepper}>
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                stepNumericPref(
                  'rangeReserveMarginKm',
                  preferences.rangeReserveMarginKm,
                  -1,
                  0
                )
              }
              style={styles.stepBtn}
            >
              <Text style={styles.stepBtnText}>−</Text>
            </Pressable>
            <TextInput
              value={reserveDraft}
              onChangeText={setReserveDraft}
              onBlur={() =>
                commitNumericPref(
                  'rangeReserveMarginKm',
                  reserveDraft,
                  0,
                  preferences.rangeReserveMarginKm
                )
              }
              keyboardType="numeric"
              style={styles.numInput}
            />
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                stepNumericPref(
                  'rangeReserveMarginKm',
                  preferences.rangeReserveMarginKm,
                  1,
                  0
                )
              }
              style={styles.stepBtn}
            >
              <Text style={styles.stepBtnText}>+</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.numericRow}>
          <View style={styles.numericCopy}>
            <Text style={styles.switchTitle}>GPS Battery Capacity (Wh)</Text>
            <Text style={styles.switchSub}>
              Used in GPS fallback & simulator (e.g. 551 Wh G30)
            </Text>
          </View>
          <View style={styles.stepper}>
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                stepNumericPref(
                  'gpsBatteryCapacityWh',
                  preferences.gpsBatteryCapacityWh,
                  -50,
                  50
                )
              }
              style={styles.stepBtn}
            >
              <Text style={styles.stepBtnText}>−</Text>
            </Pressable>
            <TextInput
              value={capacityDraft}
              onChangeText={setCapacityDraft}
              onBlur={() =>
                commitNumericPref(
                  'gpsBatteryCapacityWh',
                  capacityDraft,
                  50,
                  preferences.gpsBatteryCapacityWh
                )
              }
              keyboardType="numeric"
              style={styles.numInput}
            />
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                stepNumericPref(
                  'gpsBatteryCapacityWh',
                  preferences.gpsBatteryCapacityWh,
                  50,
                  50
                )
              }
              style={styles.stepBtn}
            >
              <Text style={styles.stepBtnText}>+</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.numericRow}>
          <View style={styles.numericCopy}>
            <Text style={styles.switchTitle}>Consumption (Wh/km)</Text>
            <Text style={styles.switchSub}>
              Average scooter energy draw per kilometer
            </Text>
          </View>
          <View style={styles.stepper}>
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                stepNumericPref(
                  'gpsConsumptionWhPerKm',
                  preferences.gpsConsumptionWhPerKm,
                  -1,
                  5
                )
              }
              style={styles.stepBtn}
            >
              <Text style={styles.stepBtnText}>−</Text>
            </Pressable>
            <TextInput
              value={consumptionDraft}
              onChangeText={setConsumptionDraft}
              onBlur={() =>
                commitNumericPref(
                  'gpsConsumptionWhPerKm',
                  consumptionDraft,
                  5,
                  preferences.gpsConsumptionWhPerKm
                )
              }
              keyboardType="numeric"
              style={styles.numInput}
            />
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                stepNumericPref(
                  'gpsConsumptionWhPerKm',
                  preferences.gpsConsumptionWhPerKm,
                  1,
                  5
                )
              }
              style={styles.stepBtn}
            >
              <Text style={styles.stepBtnText}>+</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchCopy}>
            <Text style={styles.switchTitle}>
              Auto-Enable GPS Backup Odometer
            </Text>
            <Text style={styles.switchSub}>
              Automatically track speed, distance & range via GPS if no BLE
              scooter connects
            </Text>
          </View>
          <Switch
            value={preferences.autoEnableGpsBackup}
            onValueChange={(value) => {
              void onUpdatePreferences({ autoEnableGpsBackup: value });
            }}
            trackColor={{ false: '#334155', true: '#0284C7' }}
            thumbColor="#F8FAFC"
          />
        </View>

        <View style={styles.numericRow}>
          <View style={styles.numericCopy}>
            <Text style={styles.switchTitle}>GPS Backup Odometer (km)</Text>
            <Text style={styles.switchSub}>
              Calibrated cumulative GPS odometer persisted across trips
            </Text>
          </View>
          <View style={styles.stepper}>
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                stepNumericPref(
                  'gpsBackupOdometerKm',
                  preferences.gpsBackupOdometerKm,
                  -1,
                  0
                )
              }
              style={styles.stepBtn}
            >
              <Text style={styles.stepBtnText}>−</Text>
            </Pressable>
            <TextInput
              value={backupOdoDraft}
              onChangeText={setBackupOdoDraft}
              onBlur={() =>
                commitNumericPref(
                  'gpsBackupOdometerKm',
                  backupOdoDraft,
                  0,
                  preferences.gpsBackupOdometerKm
                )
              }
              keyboardType="numeric"
              style={styles.numInput}
            />
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                stepNumericPref(
                  'gpsBackupOdometerKm',
                  preferences.gpsBackupOdometerKm,
                  1,
                  0
                )
              }
              style={styles.stepBtn}
            >
              <Text style={styles.stepBtnText}>+</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.numericRow}>
          <View style={styles.numericCopy}>
            <Text style={styles.switchTitle}>GPS Backup Battery (%)</Text>
            <Text style={styles.switchSub}>
              Starting charge % for GPS backup range estimates
            </Text>
          </View>
          <View style={styles.stepper}>
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                stepNumericPref(
                  'gpsBackupBatteryPercent',
                  preferences.gpsBackupBatteryPercent,
                  -5,
                  0,
                  100
                )
              }
              style={styles.stepBtn}
            >
              <Text style={styles.stepBtnText}>−</Text>
            </Pressable>
            <TextInput
              value={backupBattDraft}
              onChangeText={setBackupBattDraft}
              onBlur={() =>
                commitNumericPref(
                  'gpsBackupBatteryPercent',
                  backupBattDraft,
                  0,
                  preferences.gpsBackupBatteryPercent,
                  100
                )
              }
              keyboardType="numeric"
              style={styles.numInput}
            />
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                stepNumericPref(
                  'gpsBackupBatteryPercent',
                  preferences.gpsBackupBatteryPercent,
                  5,
                  0,
                  100
                )
              }
              style={styles.stepBtn}
            >
              <Text style={styles.stepBtnText}>+</Text>
            </Pressable>
          </View>
        </View>
      </View>

      {/* Live Riders (Waze-Style) */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Live Riders (Waze-Style)</Text>
        <Text style={styles.switchSub}>
          Slow background updates (30s–120s) keep server bandwidth and phone
          battery drain ultra-low while showing nearby scooter riders.
        </Text>

        <View style={styles.switchRow}>
          <View style={styles.switchCopy}>
            <Text style={styles.switchTitle}>Show Nearby Live Riders</Text>
            <Text style={styles.switchSub}>
              Display nearby scooter riders on the ride map
            </Text>
          </View>
          <Switch
            value={preferences.showLiveRiders}
            onValueChange={(value) => {
              void onUpdatePreferences({ showLiveRiders: value });
            }}
            trackColor={{ false: '#334155', true: '#14B8A6' }}
            thumbColor="#F8FAFC"
          />
        </View>

        <View style={styles.switchRow}>
          <View style={styles.switchCopy}>
            <Text style={styles.switchTitle}>Share Anonymous Position</Text>
            <Text style={styles.switchSub}>
              Opt-in heartbeat quantized to ~100m grid for privacy
            </Text>
          </View>
          <Switch
            value={preferences.shareLiveLocation}
            onValueChange={(value) => {
              void onUpdatePreferences({ shareLiveLocation: value });
            }}
            trackColor={{ false: '#334155', true: '#14B8A6' }}
            thumbColor="#F8FAFC"
          />
        </View>

        <Text style={styles.label}>Refresh Cadence (protects server & battery)</Text>
        <View style={styles.segmentRow}>
          {LIVE_RIDER_CADENCE_OPTIONS.map((seconds) => {
            const active = preferences.liveRidersPollSeconds === seconds;
            return (
              <Pressable
                key={seconds}
                accessibilityRole="button"
                accessibilityLabel={`Poll live riders every ${seconds} seconds`}
                onPress={() => {
                  void onUpdatePreferences({ liveRidersPollSeconds: seconds });
                }}
                style={[
                  styles.segmentBtn,
                  active ? styles.segmentActive : null,
                ]}
              >
                <Text
                  style={[
                    styles.segmentText,
                    active ? styles.segmentTextActive : null,
                  ]}
                >
                  {seconds}s
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Platform Permissions Checklist */}
      <View style={styles.card}>
        <View style={styles.permHeader}>
          <Text style={styles.cardTitle}>
            Permissions ({getCurrentPlatformKind().toUpperCase()})
          </Text>
          <Pressable
            accessibilityRole="button"
            disabled={checkingPerms}
            onPress={() => {
              void handleRequestPermissions();
            }}
            style={styles.permBtn}
          >
            <Text style={styles.permBtnText}>
              {checkingPerms ? 'Checking…' : 'Request Permissions'}
            </Text>
          </Pressable>
        </View>

        {permissions.map((item) => {
          const badge = getPermissionStatusStyle(item.status);
          return (
            <View key={item.id} style={styles.permItem}>
              <View style={styles.permTop}>
                <Text style={styles.permLabel}>{item.label}</Text>
                <View style={[styles.permBadge, { backgroundColor: badge.bg }]}>
                  <Text style={[styles.permBadgeText, { color: badge.color }]}>
                    {badge.label}
                  </Text>
                </View>
              </View>
              <Text style={styles.permRationale}>{item.rationale}</Text>
            </View>
          );
        })}
      </View>

      <Pressable
        accessibilityRole="button"
        onPress={() => {
          void handleResetAll();
        }}
        style={styles.resetBtn}
      >
        <Text style={styles.resetBtnText}>Reset All Preferences to Default</Text>
      </Pressable>
    </ScrollView>
  );
};

export default SettingsScreen;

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
  toastBox: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(34, 197, 94, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(34, 197, 94, 0.4)',
  },
  toastText: {
    color: '#86EFAC',
    fontSize: 12,
    fontWeight: '700',
  },
  card: {
    borderRadius: 18,
    backgroundColor: '#0F172A',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.18)',
    padding: 14,
    gap: 12,
  },
  cardTitle: {
    color: '#F1F5F9',
    fontSize: 16,
    fontWeight: '800',
  },
  label: {
    color: '#CBD5E1',
    fontSize: 12,
    fontWeight: '700',
  },
  segmentRow: {
    flexDirection: 'row',
    gap: 8,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(30, 41, 59, 0.85)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.22)',
    alignItems: 'center',
  },
  segmentActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.2)',
    borderColor: '#38BDF8',
  },
  segmentText: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '700',
  },
  segmentTextActive: {
    color: '#E0F2FE',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchCopy: {
    flex: 1,
    gap: 2,
  },
  switchTitle: {
    color: '#F1F5F9',
    fontSize: 14,
    fontWeight: '700',
  },
  switchSub: {
    color: '#94A3B8',
    fontSize: 11,
    lineHeight: 15,
  },
  outlineBtn: {
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: 'rgba(30, 41, 59, 0.7)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
    alignItems: 'center',
  },
  outlineBtnText: {
    color: '#CBD5E1',
    fontSize: 12,
    fontWeight: '700',
  },
  numericRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  numericCopy: {
    flex: 1,
    gap: 2,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stepBtn: {
    width: 32,
    height: 34,
    borderRadius: 8,
    backgroundColor: 'rgba(30, 41, 59, 0.95)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: {
    color: '#E2E8F0',
    fontSize: 16,
    fontWeight: '800',
  },
  numInput: {
    width: 58,
    height: 34,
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
  permHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  permBtn: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 9,
    backgroundColor: '#38BDF8',
  },
  permBtnText: {
    color: '#082F49',
    fontSize: 12,
    fontWeight: '800',
  },
  permItem: {
    paddingTop: 9,
    borderTopWidth: 1,
    borderTopColor: 'rgba(148, 163, 184, 0.14)',
    gap: 4,
  },
  permTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  permLabel: {
    flex: 1,
    color: '#E2E8F0',
    fontSize: 13,
    fontWeight: '700',
  },
  permBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  permBadgeText: {
    fontSize: 10,
    fontWeight: '800',
  },
  permRationale: {
    color: '#94A3B8',
    fontSize: 11,
    lineHeight: 16,
  },
  resetBtn: {
    height: 44,
    borderRadius: 12,
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  resetBtnText: {
    color: '#FCA5A5',
    fontSize: 13,
    fontWeight: '800',
  },
});
