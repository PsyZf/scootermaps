import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_ORIGIN,
  GOOGLE_ROUTES_COMPUTE_URL,
  PRESET_DESTINATIONS,
  RerouteGuard,
  assessRouteRange,
  clampHudPosition,
  computeOfflineBearing,
  computeRoute,
  decodePolyline,
  distanceToPolylineMeters,
  encodePolyline,
  estimateRemainingRouteMeters,
  formatDistance,
  formatDurationEta,
  formatSpeed,
  formatStepDistance,
  getDefaultHudPosition,
  getHudSafeRect,
  getPresetDestinations,
  haversineDistanceMeters,
  snapHudToNearestCorner,
  type HudBounds,
} from '../src/maps/index';
import type { RouteCoordinate } from '../src/storage/types';

describe('polyline & geodesic math', () => {
  it('decodes official Google Encoded Polyline vector accurately', () => {
    // Official Google example: _p~iF~ps|U_ulLnnqC_mqNvxq`@
    const points = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
    assert.equal(points.length, 3);
    assert.ok(Math.abs((points[0]?.latitude ?? 0) - 38.5) < 1e-5);
    assert.ok(Math.abs((points[0]?.longitude ?? 0) - -120.2) < 1e-5);
    assert.ok(Math.abs((points[1]?.latitude ?? 0) - 40.7) < 1e-5);
    assert.ok(Math.abs((points[1]?.longitude ?? 0) - -120.95) < 1e-5);
    assert.ok(Math.abs((points[2]?.latitude ?? 0) - 43.252) < 1e-5);
    assert.ok(Math.abs((points[2]?.longitude ?? 0) - -126.453) < 1e-5);
  });

  it('handles empty and round-trip polylines', () => {
    assert.deepEqual(decodePolyline(''), []);

    const sample: RouteCoordinate[] = [
      { latitude: 37.7749, longitude: -122.4194 },
      { latitude: 37.7812, longitude: -122.4111 },
      { latitude: 37.7955, longitude: -122.3937 },
    ];
    const encoded = encodePolyline(sample);
    const decoded = decodePolyline(encoded);
    assert.equal(decoded.length, sample.length);
    for (let i = 0; i < sample.length; i += 1) {
      assert.ok(
        Math.abs((decoded[i]?.latitude ?? 0) - (sample[i]?.latitude ?? 0)) < 1e-5
      );
      assert.ok(
        Math.abs((decoded[i]?.longitude ?? 0) - (sample[i]?.longitude ?? 0)) <
          1e-5
      );
    }
  });

  it('computes haversineDistanceMeters accurately', () => {
    const a: RouteCoordinate = { latitude: 0, longitude: 0 };
    const b: RouteCoordinate = { latitude: 1, longitude: 0 };
    assert.equal(haversineDistanceMeters(a, a), 0);

    const oneDegLatMeters = haversineDistanceMeters(a, b);
    // Spherical Earth 1 deg = 6,371,000 * pi / 180 ≈ 111,194.93 m
    assert.ok(Math.abs(oneDegLatMeters - 111_195) < 10);
    assert.equal(
      haversineDistanceMeters(a, b),
      haversineDistanceMeters(b, a)
    );

    const ferry: RouteCoordinate = { latitude: 37.7955, longitude: -122.3937 };
    const civicToFerry = haversineDistanceMeters(DEFAULT_ORIGIN, ferry);
    assert.ok(civicToFerry > 3_100 && civicToFerry < 3_400);
  });

  it('computes distanceToPolylineMeters and remaining route distance', () => {
    const line: RouteCoordinate[] = [
      { latitude: 37.7749, longitude: -122.4194 },
      { latitude: 37.7749, longitude: -122.4094 },
    ];

    assert.equal(distanceToPolylineMeters(DEFAULT_ORIGIN, []), Infinity);

    const onLine: RouteCoordinate = { latitude: 37.7749, longitude: -122.4144 };
    assert.ok(distanceToPolylineMeters(onLine, line) < 1);

    // ~0.00045 deg north ≈ 50m off polyline
    const off50m: RouteCoordinate = {
      latitude: 37.7749 + 0.00045,
      longitude: -122.4144,
    };
    const offDist = distanceToPolylineMeters(off50m, line);
    assert.ok(offDist > 45 && offDist < 55);

    const remaining = estimateRemainingRouteMeters(onLine, line);
    const halfLength = haversineDistanceMeters(onLine, line[1]!);
    assert.ok(Math.abs(remaining - halfLength) < 5);
  });
});

describe('RerouteGuard off-route & cooldown throttling', () => {
  const straightRoute: RouteCoordinate[] = [
    { latitude: 37.7749, longitude: -122.42 },
    { latitude: 37.7749, longitude: -122.41 },
  ];

  // ~111.19m per 0.001 deg latitude -> 0.00018 deg ≈ 20m, 0.00045 deg ≈ 50m
  const onRoute20m: RouteCoordinate = {
    latitude: 37.7749 + 0.00018,
    longitude: -122.415,
  };
  const offRoute50m: RouteCoordinate = {
    latitude: 37.7749 + 0.00045,
    longitude: -122.415,
  };

  it('does not reroute when on-route or without an active polyline', () => {
    const guard = new RerouteGuard({
      offRouteThresholdMeters: 35,
      cooldownMs: 20_000,
    });

    const emptyDecision = guard.evaluate(offRoute50m, [], 1_000);
    assert.equal(emptyDecision.shouldReroute, false);
    assert.equal(emptyDecision.reason, 'no-active-route');

    const onRouteDecision = guard.evaluate(onRoute20m, straightRoute, 2_000);
    assert.equal(onRouteDecision.shouldReroute, false);
    assert.equal(onRouteDecision.reason, 'on-route');
    assert.ok(onRouteDecision.distanceFromRouteMeters < 35);
  });

  it('triggers reroute >35m off polyline and enforces >=20s cooldown', () => {
    const guard = new RerouteGuard({
      offRouteThresholdMeters: 35,
      cooldownMs: 20_000,
    });

    const first = guard.evaluate(offRoute50m, straightRoute, 100_000);
    assert.equal(first.shouldReroute, true);
    assert.equal(first.reason, 'off-route-reroute');
    assert.ok(first.distanceFromRouteMeters > 35);

    // 10s later -> blocked by cooldown
    const withinCooldown = guard.evaluate(offRoute50m, straightRoute, 110_000);
    assert.equal(withinCooldown.shouldReroute, false);
    assert.equal(withinCooldown.reason, 'cooldown-active');
    assert.equal(withinCooldown.cooldownRemainingMs, 10_000);

    // 19.999s later -> still blocked by 1ms
    const almostReady = guard.evaluate(offRoute50m, straightRoute, 119_999);
    assert.equal(almostReady.shouldReroute, false);
    assert.equal(almostReady.cooldownRemainingMs, 1);

    // Exactly 20s later -> allowed
    const afterCooldown = guard.evaluate(offRoute50m, straightRoute, 120_000);
    assert.equal(afterCooldown.shouldReroute, true);
    assert.equal(afterCooldown.reason, 'off-route-reroute');

    // Reset clears cooldown immediately
    guard.reset();
    const afterReset = guard.evaluate(offRoute50m, straightRoute, 121_000);
    assert.equal(afterReset.shouldReroute, true);
  });

  it('supports consecutiveOffRouteSamples smoothing', () => {
    const guard = new RerouteGuard({
      offRouteThresholdMeters: 35,
      cooldownMs: 20_000,
      consecutiveOffRouteSamples: 2,
    });

    const sample1 = guard.evaluate(offRoute50m, straightRoute, 10_000);
    assert.equal(sample1.shouldReroute, false);
    assert.equal(sample1.reason, 'insufficient-samples');

    // Returning on-route resets consecutive counter
    const backOnRoute = guard.evaluate(onRoute20m, straightRoute, 11_000);
    assert.equal(backOnRoute.reason, 'on-route');
    assert.equal(guard.getConsecutiveOffRouteCount(), 0);

    // Two consecutive off-route samples trigger reroute
    assert.equal(guard.shouldReroute(offRoute50m, straightRoute, 12_000), false);
    assert.equal(guard.shouldReroute(offRoute50m, straightRoute, 13_000), true);
  });
});

describe('rangeAnalyzer & formatting helpers', () => {
  it('assesses ok, tight, insufficient, and unknown range statuses accurately', () => {
    const okExact = assessRouteRange(10, 14, 4);
    assert.equal(okExact.status, 'ok');
    assert.equal(okExact.marginKm, 4);
    assert.ok(okExact.message.includes('Range OK'));

    const tight = assessRouteRange(10, 12.5, 4);
    assert.equal(tight.status, 'tight');
    assert.equal(tight.marginKm, 2.5);
    assert.ok(tight.message.includes('Tight range'));

    const tightZeroMargin = assessRouteRange(10, 10, 4);
    assert.equal(tightZeroMargin.status, 'tight');
    assert.equal(tightZeroMargin.marginKm, 0);

    const insufficient = assessRouteRange(12.4, 10, 4);
    assert.equal(insufficient.status, 'insufficient');
    assert.equal(insufficient.marginKm, -2.4);
    assert.ok(insufficient.message.includes('Insufficient range'));

    const unknownNull = assessRouteRange(10, null, 4);
    assert.equal(unknownNull.status, 'unknown');
    assert.equal(unknownNull.estimatedRangeKm, null);
    assert.equal(unknownNull.marginKm, null);

    const unknownNaN = assessRouteRange(10, Number.NaN, 4);
    assert.equal(unknownNaN.status, 'unknown');
  });

  it('converts and formats distances, speeds, step distances, and ETAs', () => {
    assert.equal(formatDistance(12.34, 'km'), '12.3 km');
    assert.equal(formatDistance(10, 'mi'), '6.2 mi');
    assert.equal(formatDistance(-5, 'km'), '0.0 km');

    assert.equal(formatSpeed(25, 'km'), '25 km/h');
    assert.equal(formatSpeed(25, 'mi'), '16 mph');
    assert.equal(formatSpeed(Number.NaN, 'mi'), '0 mph');

    assert.equal(formatStepDistance(0, 'km'), '0 m');
    assert.equal(formatStepDistance(0, 'mi'), '0 ft');
    assert.equal(formatStepDistance(146, 'km'), '150 m');
    assert.equal(formatStepDistance(1460, 'km'), '1.5 km');
    assert.equal(formatStepDistance(60, 'mi'), '200 ft');
    assert.equal(formatStepDistance(1609, 'mi'), '1.0 mi');

    assert.equal(formatDurationEta(0), '0 min');
    assert.equal(formatDurationEta(840), '14 min');
    assert.equal(formatDurationEta(4320), '1h 12m');
  });
});

describe('hudMath clamping & corner snapping', () => {
  const bounds: HudBounds = {
    containerWidth: 400,
    containerHeight: 800,
    cardWidth: 200,
    cardHeight: 120,
    topInset: 48,
    bottomInset: 34,
    edgePadding: 12,
  };
  // Safe rect: minX = 12, maxX = 400 - 200 - 12 = 188
  //            minY = 48 + 12 = 60, maxY = 800 - 120 - 34 - 12 = 634

  it('clamps HUD position strictly inside safe viewport bounds', () => {
    const safeRect = getHudSafeRect(bounds);
    assert.deepEqual(safeRect, { minX: 12, maxX: 188, minY: 60, maxY: 634 });

    assert.deepEqual(clampHudPosition(-50, -20, bounds), { x: 12, y: 60 });
    assert.deepEqual(clampHudPosition(999, 999, bounds), { x: 188, y: 634 });
    assert.deepEqual(clampHudPosition(100, 300, bounds), { x: 100, y: 300 });
    assert.deepEqual(
      clampHudPosition(Number.NaN, Number.POSITIVE_INFINITY, bounds),
      { x: 12, y: 60 }
    );
  });

  it('handles tiny viewport dimensions safely without inverted bounds', () => {
    const tiny: HudBounds = {
      containerWidth: 150,
      containerHeight: 150,
      cardWidth: 200,
      cardHeight: 140,
      topInset: 20,
      bottomInset: 20,
      edgePadding: 10,
    };
    const clamped = clampHudPosition(80, 90, tiny);
    assert.deepEqual(clamped, { x: 10, y: 30 });
  });

  it('snaps HUD to all 4 safe viewport corners accurately', () => {
    assert.deepEqual(snapHudToNearestCorner(20, 80, bounds), { x: 12, y: 60 });
    assert.deepEqual(snapHudToNearestCorner(170, 80, bounds), {
      x: 188,
      y: 60,
    });
    assert.deepEqual(snapHudToNearestCorner(20, 580, bounds), {
      x: 12,
      y: 634,
    });
    assert.deepEqual(snapHudToNearestCorner(170, 580, bounds), {
      x: 188,
      y: 634,
    });

    assert.deepEqual(getDefaultHudPosition(bounds), { x: 188, y: 634 });
  });
});

describe('routesService offline demo & Google Routes API v2 client', () => {
  it('computes offline demo routes when no API key is configured', async () => {
    const preset = PRESET_DESTINATIONS[0]!;
    const route = await computeRoute({
      origin: DEFAULT_ORIGIN,
      destination: preset.coordinate,
      destinationLabel: preset.label,
      apiKey: '',
      nowMs: () => 1_700_000_000_000,
    });

    assert.equal(route.source, 'offline-demo');
    assert.equal(route.destinationLabel, preset.label);
    assert.equal(route.computedAtMs, 1_700_000_000_000);
    assert.ok(route.polyline.length >= 5);
    assert.deepEqual(route.polyline[0], DEFAULT_ORIGIN);
    assert.deepEqual(
      route.polyline[route.polyline.length - 1],
      preset.coordinate
    );
    assert.ok(route.distanceMeters > 1000);
    assert.ok(route.durationSeconds > 120);
    assert.ok(route.steps.length >= 2);

    const stepDistSum = route.steps.reduce((s, st) => s + st.distanceMeters, 0);
    assert.equal(stepDistSum, route.distanceMeters);
  });

  it('resolves string destinations offline and generates local presets far from SF', async () => {
    const matched = await computeRoute({
      origin: DEFAULT_ORIGIN,
      destination: 'Ferry Building',
      forceOfflineDemo: true,
    });
    assert.equal(matched.destinationLabel, 'Ferry Building');
    assert.ok(matched.distanceMeters > 2000);

    const custom = await computeRoute({
      origin: DEFAULT_ORIGIN,
      destination: 'Blue Bottle Coffee',
      forceOfflineDemo: true,
    });
    assert.equal(custom.destinationLabel, 'Blue Bottle Coffee');
    assert.ok(custom.distanceMeters >= 1500);

    const tokyoOrigin: RouteCoordinate = { latitude: 35.6762, longitude: 139.6503 };
    const tokyoPresets = getPresetDestinations(tokyoOrigin);
    assert.equal(tokyoPresets.length, 4);
    assert.ok(
      haversineDistanceMeters(tokyoOrigin, tokyoPresets[0]!.coordinate) < 10_000
    );
  });

  it('calls Google Routes API v2 with expected headers, parses steps, and falls back travel modes', async () => {
    const encoded = encodePolyline([
      { latitude: 37.7749, longitude: -122.4194 },
      { latitude: 37.785, longitude: -122.408 },
      { latitude: 37.7955, longitude: -122.3937 },
    ]);

    const recordedCalls: Array<{
      url: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = JSON.parse((init?.body as string) ?? '{}') as Record<
        string,
        unknown
      >;
      recordedCalls.push({ url, headers, body });

      // Simulate TWO_WHEELER unsupported in US (HTTP 400), succeeding on BICYCLE fallback
      if (body.travelMode === 'TWO_WHEELER') {
        return new Response(
          JSON.stringify({
            error: {
              code: 400,
              message: 'TWO_WHEELER not supported in this region',
            },
          }),
          { status: 400 }
        );
      }

      return new Response(
        JSON.stringify({
          routes: [
            {
              distanceMeters: 3420,
              duration: '615s',
              polyline: { encodedPolyline: encoded },
              legs: [
                {
                  distanceMeters: 3420,
                  duration: '615s',
                  steps: [
                    {
                      distanceMeters: 1520,
                      staticDuration: '280s',
                      navigationInstruction: {
                        maneuver: 'DEPART',
                        instructions: 'Head northeast on Market St',
                      },
                      startLocation: {
                        latLng: { latitude: 37.7749, longitude: -122.4194 },
                      },
                      endLocation: {
                        latLng: { latitude: 37.785, longitude: -122.408 },
                      },
                    },
                    {
                      distanceMeters: 1900,
                      staticDuration: '335s',
                      navigationInstruction: {
                        maneuver: 'ARRIVE',
                        instructions: 'Arrive at Ferry Building',
                      },
                      startLocation: {
                        latLng: { latitude: 37.785, longitude: -122.408 },
                      },
                      endLocation: {
                        latLng: { latitude: 37.7955, longitude: -122.3937 },
                      },
                    },
                  ],
                },
              ],
            },
          ],
        }),
        { status: 200 }
      );
    };

    const route = await computeRoute({
      origin: DEFAULT_ORIGIN,
      destination: 'Ferry Building, San Francisco',
      travelMode: 'TWO_WHEELER',
      apiKey: 'test-key-123',
      fetchImpl: mockFetch,
      nowMs: () => 42_000,
    });

    assert.equal(recordedCalls.length, 2);
    assert.equal(recordedCalls[0]?.url, GOOGLE_ROUTES_COMPUTE_URL);
    assert.equal(recordedCalls[0]?.headers['X-Goog-Api-Key'], 'test-key-123');
    assert.ok(
      (recordedCalls[0]?.headers['X-Goog-FieldMask'] ?? '').includes(
        'routes.polyline.encodedPolyline'
      )
    );
    assert.equal(recordedCalls[0]?.body.travelMode, 'TWO_WHEELER');
    assert.equal(recordedCalls[1]?.body.travelMode, 'BICYCLE');

    assert.equal(route.source, 'google-routes-api');
    assert.equal(route.distanceMeters, 3420);
    assert.equal(route.durationSeconds, 615);
    assert.equal(route.polyline.length, 3);
    assert.equal(route.steps.length, 2);
    assert.equal(route.steps[0]?.maneuver, 'DEPART');
    assert.equal(route.steps[0]?.instruction, 'Head northeast on Market St');
    assert.equal(route.steps[1]?.maneuver, 'ARRIVE');
    assert.equal(route.computedAtMs, 42_000);
  });
});

describe('computeOfflineBearing straight-line compass math', () => {
  it('handles zero-distance edge case safely', () => {
    const info = computeOfflineBearing(DEFAULT_ORIGIN, DEFAULT_ORIGIN);
    assert.deepEqual(info, {
      bearingDegrees: 0,
      cardinal: 'N',
      distanceMeters: 0,
      estimatedMinutesAt18Kmh: 0,
    });
  });

  it('computes accurate N, E, S, W, and NE bearings, distances, and 18 km/h ETAs', () => {
    const equatorOrigin: RouteCoordinate = { latitude: 0, longitude: 0 };

    const north = computeOfflineBearing(equatorOrigin, {
      latitude: 0.02,
      longitude: 0,
    });
    assert.equal(north.cardinal, 'N');
    assert.ok(north.bearingDegrees < 0.01 || north.bearingDegrees > 359.99);
    assert.ok(Math.abs(north.distanceMeters - 2223.9) < 5);
    assert.ok(Math.abs(north.estimatedMinutesAt18Kmh - 7.41) < 0.1);

    const east = computeOfflineBearing(equatorOrigin, {
      latitude: 0,
      longitude: 0.01,
    });
    assert.equal(east.cardinal, 'E');
    assert.ok(Math.abs(east.bearingDegrees - 90) < 0.1);

    const south = computeOfflineBearing(equatorOrigin, {
      latitude: -0.01,
      longitude: 0,
    });
    assert.equal(south.cardinal, 'S');
    assert.ok(Math.abs(south.bearingDegrees - 180) < 0.1);

    const west = computeOfflineBearing(equatorOrigin, {
      latitude: 0,
      longitude: -0.01,
    });
    assert.equal(west.cardinal, 'W');
    assert.ok(Math.abs(west.bearingDegrees - 270) < 0.1);

    const northEast = computeOfflineBearing(equatorOrigin, {
      latitude: 0.01,
      longitude: 0.01,
    });
    assert.equal(northEast.cardinal, 'NE');
    assert.ok(
      northEast.bearingDegrees > 40 && northEast.bearingDegrees < 50
    );
  });
});
