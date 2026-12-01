import React, { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { formatDistance, type DistanceUnit } from '../maps/rangeAnalyzer';
import {
  PRESET_DESTINATIONS,
  type PresetDestination,
} from '../maps/routesService';

export interface DestinationSearchBarProps {
  query?: string;
  onChangeQuery?: (text: string) => void;
  presets?: readonly PresetDestination[];
  distanceUnit?: DistanceUnit;
  hasActiveRoute: boolean;
  destinationLabel?: string | null;
  searchExpanded?: boolean;
  onSearchExpandedChange?: (expanded: boolean) => void;
  isLoading?: boolean;
  isOfflineDemoMode?: boolean;
  errorMessage?: string | null;
  onSubmitDestination: (destinationQuery: string) => void;
  onSelectPreset: (preset: PresetDestination) => void;
  onClearRoute: () => void;
}

/**
 * Destination search input with quick-pick test presets, Go action, and Clear Route button.
 */
export const DestinationSearchBar: React.FC<DestinationSearchBarProps> = ({
  query,
  onChangeQuery,
  presets = PRESET_DESTINATIONS,
  distanceUnit = 'km',
  hasActiveRoute,
  destinationLabel = null,
  searchExpanded,
  onSearchExpandedChange,
  isLoading = false,
  isOfflineDemoMode = false,
  errorMessage = null,
  onSubmitDestination,
  onSelectPreset,
  onClearRoute,
}) => {
  const [internalQuery, setInternalQuery] = useState('');
  const [internalExpanded, setInternalExpanded] = useState(false);

  const currentQuery = query !== undefined ? query : internalQuery;
  const isExpanded =
    searchExpanded !== undefined ? searchExpanded : internalExpanded;

  const setExpanded = (next: boolean) => {
    if (searchExpanded === undefined) {
      setInternalExpanded(next);
    }
    onSearchExpandedChange?.(next);
  };

  const handleTextChange = (text: string) => {
    if (query === undefined) {
      setInternalQuery(text);
    }
    onChangeQuery?.(text);
  };

  const handleSubmit = () => {
    const trimmed = currentQuery.trim();
    if (!trimmed || isLoading) {
      return;
    }
    setExpanded(false);
    onSubmitDestination(trimmed);
  };

  const handlePresetPress = (preset: PresetDestination) => {
    if (isLoading) {
      return;
    }
    handleTextChange(preset.label);
    setExpanded(false);
    onSelectPreset(preset);
  };

  const handleClear = () => {
    handleTextChange('');
    setExpanded(false);
    onClearRoute();
  };

  if (hasActiveRoute && !isExpanded) {
    const labelText =
      destinationLabel?.trim() || currentQuery.trim() || 'Active Route';
    return (
      <View style={styles.collapsedCard}>
        <View style={styles.collapsedRow}>
          <Text style={styles.collapsedDest} numberOfLines={1}>
            To {labelText}
          </Text>

          <View style={styles.collapsedActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Search new destination"
              onPress={() => setExpanded(true)}
              style={({ pressed }) => [
                styles.collapsedSearchBtn,
                pressed ? styles.btnPressed : null,
              ]}
            >
              <Text style={styles.collapsedSearchText}>Search</Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear active route"
              onPress={handleClear}
              style={({ pressed }) => [
                styles.collapsedClearBtn,
                pressed ? styles.btnPressed : null,
              ]}
            >
              <Text style={styles.clearBtnText}>Clear</Text>
            </Pressable>
          </View>
        </View>

        {errorMessage ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{errorMessage}</Text>
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <View style={styles.card}>
      <View style={styles.inputRow}>
        <TextInput
          value={currentQuery}
          onChangeText={handleTextChange}
          onSubmitEditing={handleSubmit}
          placeholder="Search destination or pick preset..."
          placeholderTextColor="#64748B"
          returnKeyType="go"
          autoCapitalize="words"
          autoCorrect={false}
          editable={!isLoading}
          style={styles.input}
          accessibilityLabel="Destination search input"
        />

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Compute scooter route"
          onPress={handleSubmit}
          disabled={isLoading || currentQuery.trim().length === 0}
          style={({ pressed }) => [
            styles.goBtn,
            isLoading || currentQuery.trim().length === 0
              ? styles.goBtnDisabled
              : null,
            pressed ? styles.btnPressed : null,
          ]}
        >
          {isLoading ? (
            <ActivityIndicator size="small" color="#082F49" />
          ) : (
            <Text style={styles.goBtnText}>Go</Text>
          )}
        </Pressable>

        {hasActiveRoute ? (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Collapse search bar"
              onPress={() => setExpanded(false)}
              style={({ pressed }) => [
                styles.collapsedSearchBtn,
                pressed ? styles.btnPressed : null,
              ]}
            >
              <Text style={styles.collapsedSearchText}>Done</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear active route"
              onPress={handleClear}
              style={({ pressed }) => [
                styles.clearBtn,
                pressed ? styles.btnPressed : null,
              ]}
            >
              <Text style={styles.clearBtnText}>Clear</Text>
            </Pressable>
          </>
        ) : null}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.presetsScroll}
        keyboardShouldPersistTaps="handled"
      >
        {presets.map((preset) => (
          <Pressable
            key={preset.id}
            accessibilityRole="button"
            accessibilityLabel={`Route to ${preset.label}`}
            onPress={() => handlePresetPress(preset)}
            disabled={isLoading}
            style={({ pressed }) => [
              styles.presetChip,
              pressed ? styles.btnPressed : null,
            ]}
          >
            <Text style={styles.presetTitle} numberOfLines={1}>
              {preset.label}
            </Text>
            <Text style={styles.presetDist}>
              ~{formatDistance(preset.approxKm, distanceUnit)}
            </Text>
          </Pressable>
        ))}
      </ScrollView>

      {errorMessage ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{errorMessage}</Text>
        </View>
      ) : isOfflineDemoMode ? (
        <Text style={styles.offlineHint}>
          Offline Demo Routing • Set EXPO_PUBLIC_GOOGLE_ROUTES_API_KEY for live Google Routes
        </Text>
      ) : null}
    </View>
  );
};

export default DestinationSearchBar;

const styles = StyleSheet.create({
  card: {
    borderRadius: 18,
    backgroundColor: 'rgba(10, 15, 28, 0.93)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
    padding: 10,
    gap: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.38,
    shadowRadius: 12,
    elevation: 8,
  },
  collapsedCard: {
    borderRadius: 16,
    backgroundColor: 'rgba(10, 15, 28, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 6,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 7,
  },
  collapsedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  collapsedDest: {
    flex: 1,
    color: '#F1F5F9',
    fontSize: 13,
    fontWeight: '700',
  },
  collapsedActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  collapsedSearchBtn: {
    height: 34,
    paddingHorizontal: 11,
    borderRadius: 10,
    backgroundColor: 'rgba(51, 65, 85, 0.85)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.28)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  collapsedSearchText: {
    color: '#E2E8F0',
    fontSize: 12,
    fontWeight: '700',
  },
  collapsedClearBtn: {
    height: 34,
    paddingHorizontal: 11,
    borderRadius: 10,
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  input: {
    flex: 1,
    height: 42,
    borderRadius: 12,
    backgroundColor: 'rgba(15, 23, 42, 0.95)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.25)',
    paddingHorizontal: 12,
    color: '#F8FAFC',
    fontSize: 14,
    fontWeight: '600',
  },
  goBtn: {
    height: 42,
    minWidth: 52,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: '#38BDF8',
    alignItems: 'center',
    justifyContent: 'center',
  },
  goBtnDisabled: {
    backgroundColor: 'rgba(56, 189, 248, 0.35)',
  },
  goBtnText: {
    color: '#082F49',
    fontSize: 14,
    fontWeight: '800',
  },
  clearBtn: {
    height: 42,
    paddingHorizontal: 11,
    borderRadius: 12,
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearBtnText: {
    color: '#FCA5A5',
    fontSize: 12,
    fontWeight: '800',
  },
  btnPressed: {
    opacity: 0.78,
  },
  presetsScroll: {
    gap: 7,
    paddingRight: 4,
  },
  presetChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: 'rgba(30, 41, 59, 0.9)',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.22)',
  },
  presetTitle: {
    color: '#E2E8F0',
    fontSize: 12,
    fontWeight: '700',
    maxWidth: 150,
  },
  presetDist: {
    color: '#38BDF8',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  errorBox: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.35)',
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: 11,
    fontWeight: '600',
  },
  offlineHint: {
    color: '#94A3B8',
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 2,
  },
});
