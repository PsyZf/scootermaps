(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ScooterMapsGpx = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var EARTH_RADIUS_KM = 6371.0088;

  function toRadians(deg) {
    return (deg * Math.PI) / 180;
  }

  /**
   * Computes great-circle distance in kilometers between two WGS-84 coordinates.
   */
  function haversineDistanceKm(a, b) {
    if (
      !a ||
      !b ||
      !Number.isFinite(a.latitude) ||
      !Number.isFinite(a.longitude) ||
      !Number.isFinite(b.latitude) ||
      !Number.isFinite(b.longitude)
    ) {
      return 0;
    }

    var dLat = toRadians(b.latitude - a.latitude);
    var dLon = toRadians(b.longitude - a.longitude);
    var lat1 = toRadians(a.latitude);
    var lat2 = toRadians(b.latitude);

    var sinLat = Math.sin(dLat / 2);
    var sinLon = Math.sin(dLon / 2);
    var h =
      sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
    var c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
    return EARTH_RADIUS_KM * c;
  }

  /**
   * Decodes standard XML 1.0 entities and numeric character references in a single pass.
   */
  function unescapeXml(value) {
    if (typeof value !== 'string' || value.length === 0) {
      return '';
    }
    return value.replace(
      /&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g,
      function (entity) {
        switch (entity) {
          case '&amp;':
            return '&';
          case '&lt;':
            return '<';
          case '&gt;':
            return '>';
          case '&quot;':
            return '"';
          case '&apos;':
            return "'";
          default: {
            if (entity.charAt(2) === 'x' || entity.charAt(2) === 'X') {
              var hexCode = parseInt(entity.slice(3, -1), 16);
              if (Number.isFinite(hexCode) && hexCode >= 0 && hexCode <= 0x10ffff) {
                return String.fromCodePoint(hexCode);
              }
              return entity;
            }
            var decCode = parseInt(entity.slice(2, -1), 10);
            if (Number.isFinite(decCode) && decCode >= 0 && decCode <= 0x10ffff) {
              return String.fromCodePoint(decCode);
            }
            return entity;
          }
        }
      }
    );
  }

  function stripXmlComments(xml) {
    return xml.replace(/<!--[\s\S]*?-->/g, '');
  }

  function unwrapCdata(text) {
    return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  }

  function extractTagText(xml, tagNamePattern) {
    if (typeof xml !== 'string' || xml.length === 0) {
      return null;
    }
    var regex = new RegExp(
      '<' + tagNamePattern + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tagNamePattern + '>',
      'i'
    );
    var match = regex.exec(xml);
    if (!match) {
      return null;
    }
    var raw = unwrapCdata(match[1] || '').trim();
    return unescapeXml(raw);
  }

  function parseAttributes(attrText) {
    var attrs = {};
    if (typeof attrText !== 'string' || attrText.length === 0) {
      return attrs;
    }
    var attrRegex = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    var match;
    while ((match = attrRegex.exec(attrText)) !== null) {
      var key = match[1].toLowerCase();
      var val = match[2] !== undefined ? match[2] : match[3] || '';
      attrs[key] = unescapeXml(val);
    }
    return attrs;
  }

  function parsePointSpeed(body) {
    if (typeof body !== 'string' || body.length === 0) {
      return { speedKmh: null, speedSource: 'none' };
    }

    // 1. ScooterMaps explicit km/h extension (<scootermaps:speedKmh> or <*:speedKmh>)
    var kmhText =
      extractTagText(body, 'scootermaps:speedKmh') ||
      extractTagText(body, '(?:[a-zA-Z0-9_-]+:)?speedKmh');
    if (kmhText !== null && kmhText.length > 0) {
      var kmhVal = Number.parseFloat(kmhText);
      if (Number.isFinite(kmhVal)) {
        return { speedKmh: Math.max(0, kmhVal), speedSource: 'extension' };
      }
    }

    // 2. ScooterMaps explicit m/s extension (<scootermaps:speedMs> or <*:speedMs>)
    var msText =
      extractTagText(body, 'scootermaps:speedMs') ||
      extractTagText(body, '(?:[a-zA-Z0-9_-]+:)?speedMs');
    if (msText !== null && msText.length > 0) {
      var msVal = Number.parseFloat(msText);
      if (Number.isFinite(msVal)) {
        return { speedKmh: Math.max(0, msVal * 3.6), speedSource: 'extension' };
      }
    }

    // 3. Generic GPX TrackPointExtension <speed> (m/s)
    var genericSpeedText = extractTagText(
      body,
      '(?:[a-zA-Z0-9_-]+:)?speed'
    );
    if (genericSpeedText !== null && genericSpeedText.length > 0) {
      var genericMs = Number.parseFloat(genericSpeedText);
      if (Number.isFinite(genericMs)) {
        return {
          speedKmh: Math.max(0, genericMs * 3.6),
          speedSource: 'extension',
        };
      }
    }

    return { speedKmh: null, speedSource: 'none' };
  }

  function extractTrackHeader(cleanedXml) {
    var trkMatch = /<trk\b[^>]*>([\s\S]*?)<\/trk>/i.exec(cleanedXml);
    if (!trkMatch) {
      return '';
    }
    var trkBody = trkMatch[1] || '';
    var segIdx = trkBody.search(/<trkseg\b/i);
    return segIdx >= 0 ? trkBody.slice(0, segIdx) : trkBody;
  }

  function extractRawPoints(cleanedXml, tagName) {
    var results = [];
    var pointRegex = new RegExp(
      '<' +
        tagName +
        '\\b((?:[^>"\']|"[^"]*"|\'[^\']*\')*?)(?:\\/>|>([\\s\\S]*?)<\\/' +
        tagName +
        '>)',
      'gi'
    );
    var match;
    while ((match = pointRegex.exec(cleanedXml)) !== null) {
      var attrs = parseAttributes(match[1] || '');
      var lat = Number.parseFloat(attrs.lat);
      var lon = Number.parseFloat(attrs.lon);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        Math.abs(lat) > 90 ||
        Math.abs(lon) > 180
      ) {
        continue;
      }

      var body = match[2] || '';
      var eleText = extractTagText(body, 'ele');
      var eleVal = eleText !== null && eleText.length > 0 ? Number.parseFloat(eleText) : NaN;
      var elevationM = Number.isFinite(eleVal) ? eleVal : null;

      var timeText = extractTagText(body, 'time');
      var parsedMs = timeText !== null && timeText.length > 0 ? Date.parse(timeText) : NaN;
      var timestampMs = Number.isFinite(parsedMs) ? parsedMs : null;

      var speedInfo = parsePointSpeed(body);

      results.push({
        latitude: lat,
        longitude: lon,
        elevationM: elevationM,
        timestampMs: timestampMs,
        timeIso: timeText || null,
        speedKmh: speedInfo.speedKmh !== null ? speedInfo.speedKmh : 0,
        speedSource: speedInfo.speedSource,
        cumulativeDistanceKm: 0,
      });
    }
    return results;
  }

  /**
   * Parses a GPX 1.1 XML string (including ScooterMaps <scootermaps:speedKmh> extensions)
   * into normalized points and summary ride statistics.
   */
  function parseGpx(xmlText) {
    if (typeof xmlText !== 'string' || xmlText.trim().length === 0) {
      throw new Error('Invalid GPX input: expected a non-empty XML string.');
    }

    var cleaned = stripXmlComments(xmlText);
    if (!/<gpx\b/i.test(cleaned)) {
      throw new Error('Invalid GPX XML: missing <gpx> root element.');
    }

    var metadataMatch = /<metadata\b[^>]*>([\s\S]*?)<\/metadata>/i.exec(cleaned);
    var metadataBody = metadataMatch ? metadataMatch[1] : '';
    var trkHeader = extractTrackHeader(cleaned);

    var metaName = extractTagText(metadataBody, 'name');
    var trkName = extractTagText(trkHeader, 'name');
    var name =
      metaName && metaName.length > 0
        ? metaName
        : trkName && trkName.length > 0
          ? trkName
          : 'Untitled Ride';

    var metaDesc = extractTagText(metadataBody, 'desc');
    var trkDesc = extractTagText(trkHeader, 'desc');
    var description =
      metaDesc !== null ? metaDesc : trkDesc !== null ? trkDesc : '';

    var points = extractRawPoints(cleaned, 'trkpt');
    if (points.length === 0) {
      points = extractRawPoints(cleaned, 'rtept');
    }

    var distanceKm = 0;
    var elevationGainM = 0;
    var maxSpeedKmh = 0;
    var sumSpeedKmh = 0;
    var minLat = Infinity;
    var maxLat = -Infinity;
    var minLon = Infinity;
    var maxLon = -Infinity;
    var prevEle = null;
    var firstTimestampMs = null;
    var lastTimestampMs = null;

    for (var i = 0; i < points.length; i++) {
      var pt = points[i];

      if (pt.latitude < minLat) minLat = pt.latitude;
      if (pt.latitude > maxLat) maxLat = pt.latitude;
      if (pt.longitude < minLon) minLon = pt.longitude;
      if (pt.longitude > maxLon) maxLon = pt.longitude;

      if (pt.timestampMs !== null) {
        if (firstTimestampMs === null) {
          firstTimestampMs = pt.timestampMs;
        }
        lastTimestampMs = pt.timestampMs;
      }

      if (pt.elevationM !== null) {
        if (prevEle !== null && pt.elevationM > prevEle) {
          elevationGainM += pt.elevationM - prevEle;
        }
        prevEle = pt.elevationM;
      }

      var segmentKm = 0;
      if (i > 0) {
        var prev = points[i - 1];
        segmentKm = haversineDistanceKm(prev, pt);
        distanceKm += segmentKm;
        pt.cumulativeDistanceKm = distanceKm;

        if (
          pt.speedSource === 'none' &&
          prev.timestampMs !== null &&
          pt.timestampMs !== null &&
          pt.timestampMs > prev.timestampMs
        ) {
          var deltaHours = (pt.timestampMs - prev.timestampMs) / 3600000;
          pt.speedKmh = deltaHours > 0 ? segmentKm / deltaHours : 0;
          pt.speedSource = 'computed';
        }
      }

      if (pt.speedKmh > maxSpeedKmh) {
        maxSpeedKmh = pt.speedKmh;
      }
      sumSpeedKmh += pt.speedKmh;
    }

    var durationSeconds =
      firstTimestampMs !== null &&
      lastTimestampMs !== null &&
      lastTimestampMs >= firstTimestampMs
        ? (lastTimestampMs - firstTimestampMs) / 1000
        : 0;

    var avgSpeedKmh = 0;
    if (durationSeconds > 0 && distanceKm > 0) {
      avgSpeedKmh = distanceKm / (durationSeconds / 3600);
    } else if (points.length > 0 && sumSpeedKmh > 0) {
      avgSpeedKmh = sumSpeedKmh / points.length;
    }

    var bounds =
      points.length > 0
        ? {
            minLat: minLat,
            maxLat: maxLat,
            minLon: minLon,
            maxLon: maxLon,
          }
        : null;

    return {
      name: name,
      description: description,
      points: points,
      stats: {
        distanceKm: distanceKm,
        durationSeconds: durationSeconds,
        maxSpeedKmh: maxSpeedKmh,
        avgSpeedKmh: avgSpeedKmh,
        elevationGainM: elevationGainM,
        pointCount: points.length,
        bounds: bounds,
      },
    };
  }

  /**
   * Built-in Ninebot Max G30 waterfront commute GPX 1.1 sample matching ScooterMaps export format.
   */
  var SAMPLE_NINEBOT_GPX = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="ScooterMaps" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:scootermaps="https://scootermaps.app/gpx/1" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">',
    '  <metadata>',
    '    <name>Ninebot Max G30 -&gt; Ferry Building</name>',
    '    <desc>Brand: ninebot | Source: ble | Distance: 3.11 km | Avg Speed: 26.7 km/h | Max Speed: 29.4 km/h</desc>',
    '    <time>2026-04-12T17:15:00.000Z</time>',
    '    <bounds minlat="37.795500" minlon="-122.421200" maxlat="37.808720" maxlon="-122.393680" />',
    '  </metadata>',
    '  <trk>',
    '    <name>Ninebot Max G30 -&gt; Ferry Building</name>',
    '    <src>ble</src>',
    '    <type>ninebot</type>',
    '    <trkseg>',
    '      <trkpt lat="37.806500" lon="-122.421200">',
    '        <ele>4.2</ele>',
    '        <time>2026-04-12T17:15:00.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>0.00</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>0.00</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.807150" lon="-122.419650">',
    '        <ele>5.6</ele>',
    '        <time>2026-04-12T17:15:25.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>19.40</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>5.39</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.807850" lon="-122.417850">',
    '        <ele>7.8</ele>',
    '        <time>2026-04-12T17:15:50.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>24.80</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>6.89</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.808320" lon="-122.415800">',
    '        <ele>11.4</ele>',
    '        <time>2026-04-12T17:16:15.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>26.20</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>7.28</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.808610" lon="-122.413620">',
    '        <ele>9.1</ele>',
    '        <time>2026-04-12T17:16:40.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>28.10</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>7.81</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.808720" lon="-122.411450">',
    '        <ele>6.4</ele>',
    '        <time>2026-04-12T17:17:05.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>27.40</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>7.61</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.808580" lon="-122.409680">',
    '        <ele>4.8</ele>',
    '        <time>2026-04-12T17:17:30.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>14.20</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>3.94</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.807950" lon="-122.408120">',
    '        <ele>5.2</ele>',
    '        <time>2026-04-12T17:17:55.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>21.60</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>6.00</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.806980" lon="-122.406350">',
    '        <ele>7.9</ele>',
    '        <time>2026-04-12T17:18:20.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>26.90</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>7.47</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.805820" lon="-122.404400">',
    '        <ele>12.5</ele>',
    '        <time>2026-04-12T17:18:45.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>29.40</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>8.17</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.804550" lon="-122.402420">',
    '        <ele>14.8</ele>',
    '        <time>2026-04-12T17:19:10.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>28.70</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>7.97</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.803220" lon="-122.400680">',
    '        <ele>10.2</ele>',
    '        <time>2026-04-12T17:19:35.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>24.10</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>6.69</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.801720" lon="-122.399120">',
    '        <ele>6.0</ele>',
    '        <time>2026-04-12T17:20:00.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>23.50</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>6.53</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.800150" lon="-122.397650">',
    '        <ele>5.5</ele>',
    '        <time>2026-04-12T17:20:25.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>22.80</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>6.33</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.798620" lon="-122.396200">',
    '        <ele>7.4</ele>',
    '        <time>2026-04-12T17:20:50.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>25.40</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>7.06</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.797100" lon="-122.394920">',
    '        <ele>6.1</ele>',
    '        <time>2026-04-12T17:21:15.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>18.60</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>5.17</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.795950" lon="-122.394020">',
    '        <ele>4.6</ele>',
    '        <time>2026-04-12T17:21:40.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>11.20</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>3.11</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '      <trkpt lat="37.795500" lon="-122.393680">',
    '        <ele>4.5</ele>',
    '        <time>2026-04-12T17:22:00.000Z</time>',
    '        <extensions>',
    '          <scootermaps:speedKmh>0.00</scootermaps:speedKmh>',
    '          <scootermaps:speedMs>0.00</scootermaps:speedMs>',
    '        </extensions>',
    '      </trkpt>',
    '    </trkseg>',
    '  </trk>',
    '</gpx>',
  ].join('\n');

  return {
    parseGpx: parseGpx,
    SAMPLE_NINEBOT_GPX: SAMPLE_NINEBOT_GPX,
    haversineDistanceKm: haversineDistanceKm,
    unescapeXml: unescapeXml,
  };
});
