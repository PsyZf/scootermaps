import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LiveRiderMarker } from '../src/components/mapTypes';
import {
  LiveRidersClient,
  MIN_LIVE_RIDERS_POLL_SECONDS,
  capNearbyRiders,
  clampLiveRidersPollSeconds,
  createDemoNearbyRiders,
  pruneStaleRiders,
  quantizeCoordinate,
} from '../src/community';

describe('liveRidersService', () => {
  it('enforces >= 30s polling floor and quantizes coordinates to ~100m grid', () => {
    assert.equal(clampLiveRidersPollSeconds(5), MIN_LIVE_RIDERS_POLL_SECONDS);
    assert.equal(clampLiveRidersPollSeconds(undefined), 45);
    assert.equal(clampLiveRidersPollSeconds(60), 60);

    const snapped = quantizeCoordinate({
      latitude: 37.774929,
      longitude: -122.419416,
    });
    assert.equal(snapped.latitude, 37.775);
    assert.equal(snapped.longitude, -122.419);
  });

  it('prunes stale riders and caps nearby markers by distance and count', () => {
    const now = 1_000_000;
    const origin = { latitude: 37.775, longitude: -122.419 };
    const riders: LiveRiderMarker[] = [
      {
        id: 'fresh-near',
        label: 'Ninebot',
        brand: 'ninebot',
        coordinate: { latitude: 37.776, longitude: -122.419 },
        speedKmh: 22,
        updatedAtMs: now - 20_000,
      },
      {
        id: 'stale',
        label: 'Old',
        brand: 'xiaomi',
        coordinate: { latitude: 37.7755, longitude: -122.419 },
        speedKmh: 18,
        updatedAtMs: now - 300_000,
      },
      {
        id: 'too-far',
        label: 'Far',
        brand: 'vesc',
        coordinate: { latitude: 37.9, longitude: -122.419 },
        speedKmh: 30,
        updatedAtMs: now - 10_000,
      },
    ];

    const fresh = pruneStaleRiders(riders, now, 180_000);
    assert.equal(fresh.length, 2);

    const nearby = capNearbyRiders(fresh, origin, 20, 5);
    assert.deepEqual(
      nearby.map((r) => r.id),
      ['fresh-near']
    );
  });

  it('throttles backend calls to pollSeconds and serves cached riders in between', async () => {
    let nowMs = 500_000;
    let fetchCalls = 0;

    const client = new LiveRidersClient({
      baseUrl: 'https://api.example.test',
      pollSeconds: 10, // clamped up to 30s!
      now: () => nowMs,
      fetchFn: (async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({
            riders: createDemoNearbyRiders(
              { latitude: 37.775, longitude: -122.419 },
              nowMs
            ),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch,
    });

    assert.equal(client.getPollIntervalMs(), 30_000);

    const first = await client.fetchNearbyRiders({
      latitude: 37.7749,
      longitude: -122.4194,
    });
    assert.equal(first.fromCache, false);
    assert.equal(fetchCalls, 1);
    assert.ok(first.riders.length > 0);

    // Within 30s cooldown -> served from cache with zero network requests
    nowMs += 15_000;
    const second = await client.fetchNearbyRiders({
      latitude: 37.7749,
      longitude: -122.4194,
    });
    assert.equal(second.fromCache, true);
    assert.equal(fetchCalls, 1);

    // After 30s -> triggers fresh slow poll
    nowMs += 20_000;
    const third = await client.fetchNearbyRiders({
      latitude: 37.7749,
      longitude: -122.4194,
    });
    assert.equal(third.fromCache, false);
    assert.equal(fetchCalls, 2);
  });

  it('throttles heartbeats and quantizes broadcast coordinates', async () => {
    let nowMs = 200_000;
    let postBodies: unknown[] = [];

    const client = new LiveRidersClient({
      baseUrl: 'https://api.example.test',
      pollSeconds: 45,
      now: () => nowMs,
      fetchFn: (async (_url, init) => {
        postBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    });

    const first = await client.sendHeartbeat({
      anonymousId: 'anon-1',
      brand: 'ninebot',
      coordinate: { latitude: 37.77491, longitude: -122.41949 },
      speedKmh: 24.6,
      timestampMs: nowMs,
    });
    assert.equal(first.sent, true);
    assert.deepEqual(first.quantizedCoordinate, {
      latitude: 37.775,
      longitude: -122.419,
    });
    assert.equal(postBodies.length, 1);

    nowMs += 20_000;
    const skipped = await client.sendHeartbeat({
      anonymousId: 'anon-1',
      brand: 'ninebot',
      coordinate: { latitude: 37.776, longitude: -122.42 },
      speedKmh: 25,
      timestampMs: nowMs,
    });
    assert.equal(skipped.sent, false);
    assert.equal(postBodies.length, 1);
  });
});
