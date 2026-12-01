import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { exportRideToGpx } from '../src/storage/gpxExporter';
import type { RideRecord } from '../src/storage/types';
import {
  SAMPLE_NINEBOT_GPX,
  haversineDistanceKm,
  parseGpx,
} from '../website/gpxParser.js';

type RideTrackPointWithElevation = RideRecord['trackPoints'][number] & {
  elevationM?: number;
};

function makeTestRide(
  trackPoints: RideTrackPointWithElevation[],
  overrides: Partial<RideRecord> = {}
): RideRecord {
  return {
    id: 'gpx-roundtrip-1',
    startedAtMs: 1_710_000_000_000,
    endedAtMs: 1_710_000_060_000,
    brand: 'ninebot',
    source: 'ble',
    scooterName: 'Ninebot Max G30',
    odometerStartKm: 100.0,
    odometerEndKm: 100.4,
    tripDistanceKm: 0.4,
    maxSpeedKmh: 28.8,
    avgSpeedKmh: 24.0,
    batteryStartPercent: 92,
    batteryEndPercent: 90,
    destinationLabel: 'Pier 27',
    trackPoints,
    ...overrides,
  };
}

describe('website/gpxParser', () => {
  it('round-trips ScooterMaps exportRideToGpx output including XML-escaped names, coordinates, speed extensions, elevation, and stats', () => {
    const t0 = 1_710_000_000_000;
    const trackPoints: RideTrackPointWithElevation[] = [
      {
        latitude: 37.7749,
        longitude: -122.4194,
        timestampMs: t0,
        speedKmh: 18.0,
        elevationM: 10.0,
      },
      {
        latitude: 37.7769,
        longitude: -122.4194,
        timestampMs: t0 + 30_000,
        speedKmh: 26.69,
        elevationM: 18.5,
      },
      {
        latitude: 37.7789,
        longitude: -122.4194,
        timestampMs: t0 + 60_000,
        speedKmh: 29.5,
        elevationM: 15.0,
      },
      {
        latitude: 37.7809,
        longitude: -122.4194,
        timestampMs: t0 + 90_000,
        speedKmh: 21.25,
        elevationM: 22.0,
      },
    ];

    const ride = makeTestRide(trackPoints, {
      scooterName: 'G30 & "Max" <Pro>',
      destinationLabel: "Bob's Cafe & Bakery",
      endedAtMs: t0 + 90_000,
    });

    const gpxXml = exportRideToGpx(ride);
    const parsed = parseGpx(gpxXml);

    assert.equal(parsed.name, 'G30 & "Max" <Pro> -> Bob\'s Cafe & Bakery');
    assert.match(parsed.description, /^Brand: ninebot \| Source: ble \|/);
    assert.equal(parsed.stats.pointCount, 4);
    assert.equal(parsed.points.length, 4);

    // Coordinates, timestamps, elevation, and <scootermaps:speedKmh> round-trip accurately
    for (let i = 0; i < trackPoints.length; i++) {
      const expected = trackPoints[i];
      const actual = parsed.points[i];
      assert.ok(expected && actual);
      assert.ok(Math.abs(actual.latitude - expected.latitude) < 1e-6);
      assert.ok(Math.abs(actual.longitude - expected.longitude) < 1e-6);
      assert.equal(actual.timestampMs, expected.timestampMs);
      assert.equal(actual.elevationM, expected.elevationM);
      assert.equal(actual.speedSource, 'extension');
      assert.ok(Math.abs(actual.speedKmh - expected.speedKmh) < 0.01);
    }

    // Check computed stats
    const expectedDistKm =
      haversineDistanceKm(trackPoints[0]!, trackPoints[1]!) +
      haversineDistanceKm(trackPoints[1]!, trackPoints[2]!) +
      haversineDistanceKm(trackPoints[2]!, trackPoints[3]!);

    assert.ok(Math.abs(parsed.stats.distanceKm - expectedDistKm) < 1e-6);
    assert.equal(parsed.stats.durationSeconds, 90);
    assert.equal(parsed.stats.maxSpeedKmh, 29.5);
    assert.ok(
      Math.abs(parsed.stats.avgSpeedKmh - expectedDistKm / (90 / 3600)) < 1e-6
    );
    // Elevation climbs: (18.5 - 10.0) + (22.0 - 15.0) = 15.5m
    assert.ok(Math.abs(parsed.stats.elevationGainM - 15.5) < 1e-6);
    assert.deepEqual(parsed.stats.bounds, {
      minLat: 37.7749,
      maxLat: 37.7809,
      minLon: -122.4194,
      maxLon: -122.4194,
    });
  });

  it('computes speed from Haversine distance / delta time when <scootermaps:speedKmh> extensions are omitted', () => {
    const t0 = 1_710_000_000_000;
    const p0 = { latitude: 37.7749, longitude: -122.4194 };
    // ~0.009 deg latitude north is ~1.00 km
    const p1 = { latitude: 37.7839, longitude: -122.4194 };
    const p2 = { latitude: 37.7929, longitude: -122.4194 };

    const seg1Km = haversineDistanceKm(p0, p1);
    const seg2Km = haversineDistanceKm(p1, p2);

    // 180s for ~1 km -> ~20 km/h; 120s for ~1 km -> ~30 km/h
    const dt1Seconds = 180;
    const dt2Seconds = 120;

    const gpxWithoutExtensions = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="GenericRecorder" xmlns="http://www.topografix.com/GPX/1/1">',
      '  <metadata>',
      '    <name>Generic Commute Without Speed Tags</name>',
      '    <desc>Standard GPX 1.1 track</desc>',
      '  </metadata>',
      '  <trk>',
      '    <trkseg>',
      `      <trkpt lat="${p0.latitude}" lon="${p0.longitude}">`,
      '        <ele>12.0</ele>',
      `        <time>${new Date(t0).toISOString()}</time>`,
      '      </trkpt>',
      `      <trkpt lat="${p1.latitude}" lon="${p1.longitude}">`,
      '        <ele>16.0</ele>',
      `        <time>${new Date(t0 + dt1Seconds * 1000).toISOString()}</time>`,
      '      </trkpt>',
      `      <trkpt lat="${p2.latitude}" lon="${p2.longitude}">`,
      '        <ele>14.0</ele>',
      `        <time>${new Date(t0 + (dt1Seconds + dt2Seconds) * 1000).toISOString()}</time>`,
      '      </trkpt>',
      '    </trkseg>',
      '  </trk>',
      '</gpx>',
    ].join('\n');

    const parsed = parseGpx(gpxWithoutExtensions);

    assert.equal(parsed.name, 'Generic Commute Without Speed Tags');
    assert.equal(parsed.description, 'Standard GPX 1.1 track');
    assert.equal(parsed.stats.pointCount, 3);
    assert.equal(parsed.stats.durationSeconds, dt1Seconds + dt2Seconds);
    assert.equal(parsed.stats.elevationGainM, 4);

    const expectedSpeed1 = seg1Km / (dt1Seconds / 3600);
    const expectedSpeed2 = seg2Km / (dt2Seconds / 3600);

    assert.equal(parsed.points[0]?.speedKmh, 0);
    assert.equal(parsed.points[0]?.speedSource, 'none');

    assert.equal(parsed.points[1]?.speedSource, 'computed');
    assert.ok(Math.abs((parsed.points[1]?.speedKmh ?? 0) - expectedSpeed1) < 1e-6);

    assert.equal(parsed.points[2]?.speedSource, 'computed');
    assert.ok(Math.abs((parsed.points[2]?.speedKmh ?? 0) - expectedSpeed2) < 1e-6);

    assert.ok(Math.abs(parsed.stats.maxSpeedKmh - expectedSpeed2) < 1e-6);
    assert.ok(
      Math.abs(
        parsed.stats.avgSpeedKmh -
          (seg1Km + seg2Km) / ((dt1Seconds + dt2Seconds) / 3600)
      ) < 1e-6
    );
  });

  it('parses built-in SAMPLE_NINEBOT_GPX with realistic San Francisco ride metrics', () => {
    const parsed = parseGpx(SAMPLE_NINEBOT_GPX);

    assert.equal(parsed.name, 'Ninebot Max G30 -> Ferry Building');
    assert.match(parsed.description, /Brand: ninebot/);
    assert.equal(parsed.stats.pointCount, 18);
    assert.equal(parsed.stats.durationSeconds, 420);
    assert.ok(parsed.stats.distanceKm > 2.5 && parsed.stats.distanceKm < 4.0);
    assert.equal(parsed.stats.maxSpeedKmh, 29.4);
    assert.ok(parsed.stats.avgSpeedKmh > 20 && parsed.stats.avgSpeedKmh < 30);
    assert.ok(parsed.stats.elevationGainM > 10);
    assert.ok(parsed.stats.bounds !== null);
    assert.ok(parsed.stats.bounds.minLat < parsed.stats.bounds.maxLat);
    assert.ok(parsed.stats.bounds.minLon < parsed.stats.bounds.maxLon);
    assert.ok(
      parsed.points.every((pt) => pt.speedSource === 'extension')
    );
  });

  it('handles zero-trackpoint exported GPX, self-closing trkpt, and invalid GPX inputs cleanly', () => {
    const emptyGpx = exportRideToGpx(makeTestRide([]));
    const emptyParsed = parseGpx(emptyGpx);
    assert.equal(emptyParsed.stats.pointCount, 0);
    assert.deepEqual(emptyParsed.points, []);
    assert.equal(emptyParsed.stats.distanceKm, 0);
    assert.equal(emptyParsed.stats.durationSeconds, 0);
    assert.equal(emptyParsed.stats.maxSpeedKmh, 0);
    assert.equal(emptyParsed.stats.avgSpeedKmh, 0);
    assert.equal(emptyParsed.stats.elevationGainM, 0);
    assert.equal(emptyParsed.stats.bounds, null);

    const selfClosingGpx = `<?xml version="1.0"?>
      <gpx version="1.1">
        <trk><name>Minimal Track</name><trkseg>
          <trkpt lat="37.7749" lon="-122.4194" />
        </trkseg></trk>
      </gpx>`;
    const singlePt = parseGpx(selfClosingGpx);
    assert.equal(singlePt.name, 'Minimal Track');
    assert.equal(singlePt.stats.pointCount, 1);
    assert.equal(singlePt.stats.distanceKm, 0);
    assert.deepEqual(singlePt.stats.bounds, {
      minLat: 37.7749,
      maxLat: 37.7749,
      minLon: -122.4194,
      maxLon: -122.4194,
    });

    assert.throws(() => parseGpx(''), /non-empty XML string/);
    assert.throws(() => parseGpx('<notgpx></notgpx>'), /missing <gpx>/);
  });
});
