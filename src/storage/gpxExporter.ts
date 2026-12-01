import type { RideRecord } from './types';

/**
 * Escapes XML 1.0 special characters and strips invalid control characters.
 */
export function escapeXml(value: string): string {
  // Remove XML 1.0 disallowed control chars while keeping tab (0x09), LF (0x0A), CR (0x0D)
  const sanitized = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
  return sanitized
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatIsoTimestamp(timestampMs: number): string {
  const safeMs = Number.isFinite(timestampMs) ? timestampMs : 0;
  return new Date(safeMs).toISOString();
}

function formatCoord(value: number): string {
  return value.toFixed(6);
}

function formatNumber(value: number, decimals = 2): string {
  const safe = Number.isFinite(value) ? value : 0;
  return safe.toFixed(decimals);
}

function extractElevationMeters(
  point: RideRecord['trackPoints'][number] & { elevationM?: number; altitudeM?: number }
): number {
  const candidate = point.elevationM ?? point.altitudeM;
  if (typeof candidate === 'number' && Number.isFinite(candidate)) {
    return candidate;
  }
  return 0;
}

/**
 * Serializes a RideRecord into a valid GPX 1.1 XML document with metadata,
 * bounds, and <trkpt> entries containing elevation, ISO-8601 timestamp, and speed extensions.
 */
export function exportRideToGpx(ride: RideRecord): string {
  const title = ride.destinationLabel
    ? `${ride.scooterName} -> ${ride.destinationLabel}`
    : `${ride.scooterName} Ride`;

  const description = [
    `Brand: ${ride.brand}`,
    `Source: ${ride.source}`,
    `Distance: ${formatNumber(ride.tripDistanceKm, 2)} km`,
    `Avg Speed: ${formatNumber(ride.avgSpeedKmh, 1)} km/h`,
    `Max Speed: ${formatNumber(ride.maxSpeedKmh, 1)} km/h`,
  ].join(' | ');

  const validPoints = ride.trackPoints.filter(
    (point) =>
      Number.isFinite(point.latitude) &&
      Number.isFinite(point.longitude) &&
      Math.abs(point.latitude) <= 90 &&
      Math.abs(point.longitude) <= 180
  );

  let boundsXml = '';
  if (validPoints.length > 0) {
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;

    for (const point of validPoints) {
      if (point.latitude < minLat) minLat = point.latitude;
      if (point.latitude > maxLat) maxLat = point.latitude;
      if (point.longitude < minLon) minLon = point.longitude;
      if (point.longitude > maxLon) maxLon = point.longitude;
    }

    boundsXml = `\n    <bounds minlat="${formatCoord(minLat)}" minlon="${formatCoord(minLon)}" maxlat="${formatCoord(maxLat)}" maxlon="${formatCoord(maxLon)}" />`;
  }

  const trkptsXml = validPoints
    .map((point) => {
      const speedKmh = Number.isFinite(point.speedKmh) ? Math.max(0, point.speedKmh) : 0;
      const speedMs = speedKmh / 3.6;
      const elevationM = extractElevationMeters(point);

      return [
        `      <trkpt lat="${formatCoord(point.latitude)}" lon="${formatCoord(point.longitude)}">`,
        `        <ele>${formatNumber(elevationM, 1)}</ele>`,
        `        <time>${formatIsoTimestamp(point.timestampMs)}</time>`,
        `        <extensions>`,
        `          <scootermaps:speedKmh>${formatNumber(speedKmh, 2)}</scootermaps:speedKmh>`,
        `          <scootermaps:speedMs>${formatNumber(speedMs, 2)}</scootermaps:speedMs>`,
        `        </extensions>`,
        `      </trkpt>`,
      ].join('\n');
    })
    .join('\n');

  const trksegContent = trkptsXml.length > 0 ? `\n${trkptsXml}\n    ` : '';

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="ScooterMaps" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:scootermaps="https://scootermaps.app/gpx/1" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">`,
    `  <metadata>`,
    `    <name>${escapeXml(title)}</name>`,
    `    <desc>${escapeXml(description)}</desc>`,
    `    <time>${formatIsoTimestamp(ride.startedAtMs)}</time>${boundsXml}`,
    `  </metadata>`,
    `  <trk>`,
    `    <name>${escapeXml(title)}</name>`,
    `    <src>${escapeXml(ride.source)}</src>`,
    `    <type>${escapeXml(ride.brand)}</type>`,
    `    <trkseg>${trksegContent}</trkseg>`,
    `  </trk>`,
    `</gpx>`,
  ].join('\n');
}
