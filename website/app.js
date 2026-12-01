(function () {
  'use strict';

  var gpxLib = window.ScooterMapsGpx;
  if (!gpxLib || typeof gpxLib.parseGpx !== 'function') {
    return;
  }

  var KM_TO_MILES = 0.621371192237334;
  var METERS_TO_FEET = 3.280839895013123;

  var PRESETS = {
    g30: { capacityWh: 551, consumptionWhPerKm: 16, startPercent: 100, reserveKm: 4 },
    pro2: { capacityWh: 474, consumptionWhPerKm: 15, startPercent: 100, reserveKm: 4 },
    vesc: { capacityWh: 960, consumptionWhPerKm: 24, startPercent: 100, reserveKm: 6 },
    apollo: { capacityWh: 864, consumptionWhPerKm: 21, startPercent: 100, reserveKm: 5 },
  };

  var state = {
    unit: 'km',
    hudMode: 'ble',
    colorMode: 'speed',
    ride: null,
    hoverIndex: null,
    pinnedIndex: null,
    projectedMap: [],
    projectedSpark: [],
    range: {
      capacityWh: 551,
      consumptionWhPerKm: 16,
      startPercent: 100,
      reserveKm: 4,
      plannedKm: 18,
    },
  };

  // DOM helpers
  function $(id) {
    return document.getElementById(id);
  }

  function formatDist(km, decimals) {
    var d = typeof decimals === 'number' ? decimals : 2;
    var val = state.unit === 'mi' ? km * KM_TO_MILES : km;
    return val.toFixed(d) + ' ' + state.unit;
  }

  function formatSpeedVal(kmh, decimals) {
    var d = typeof decimals === 'number' ? decimals : 1;
    var val = state.unit === 'mi' ? kmh * KM_TO_MILES : kmh;
    return val.toFixed(d);
  }

  function speedUnitLabel() {
    return state.unit === 'mi' ? 'mph' : 'km/h';
  }

  function formatElevation(meters, decimals) {
    var d = typeof decimals === 'number' ? decimals : 1;
    if (state.unit === 'mi') {
      return Math.round(meters * METERS_TO_FEET) + ' ft';
    }
    return meters.toFixed(d) + ' m';
  }

  function formatDuration(seconds) {
    var total = Math.max(0, Math.round(seconds));
    var hrs = Math.floor(total / 3600);
    var mins = Math.floor((total % 3600) / 60);
    var secs = total % 60;
    var mm = String(mins).padStart(2, '0');
    var ss = String(secs).padStart(2, '0');
    if (hrs > 0) {
      return hrs + 'h ' + mm + 'm ' + ss + 's';
    }
    return mins + 'm ' + ss + 's';
  }

  function formatTimestamp(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) {
      return '—';
    }
    var d = new Date(ms);
    var hh = String(d.getUTCHours()).padStart(2, '0');
    var mm = String(d.getUTCMinutes()).padStart(2, '0');
    var ss = String(d.getUTCSeconds()).padStart(2, '0');
    return hh + ':' + mm + ':' + ss + ' UTC';
  }

  function getActivePointIndex() {
    if (!state.ride || state.ride.points.length === 0) {
      return null;
    }
    if (state.hoverIndex !== null && state.hoverIndex < state.ride.points.length) {
      return state.hoverIndex;
    }
    if (state.pinnedIndex !== null && state.pinnedIndex < state.ride.points.length) {
      return state.pinnedIndex;
    }
    return null;
  }

  // Hero HUD Preview Updater
  function updateHeroHud() {
    var brandPill = $('hero-hud-brand-pill');
    var authPill = $('hero-hud-auth-pill');
    var speedEl = $('hero-hud-speed');
    var speedUnitEl = $('hero-hud-speed-unit');
    var submodeEl = $('hero-hud-submode');
    var batEl = $('hero-hud-bat');
    var batFill = $('hero-hud-bat-fill');
    var rangeEl = $('hero-hud-range');
    var tripEl = $('hero-hud-trip');
    var odoEl = $('hero-hud-odo');
    var marginEl = $('hero-hud-margin');

    var isBle = state.hudMode === 'ble';
    var speedKmh = isBle ? 25 : 22;
    var batPct = isBle ? 84 : 78;
    var estRangeKm = isBle ? 34.0 : 26.8;
    var tripKm = 3.1;
    var odoKm = isBle ? 412.6 : 128.4;
    var marginKm = isBle ? 14.2 : 8.4;

    if (brandPill) {
      brandPill.textContent = isBle ? 'NINEBOT' : 'GPS BACKUP';
      brandPill.className = 'hud-brand-pill ' + (isBle ? 'is-ninebot' : 'is-gps');
    }
    if (authPill) {
      authPill.textContent = isBle ? 'AUTH • ENCRYPTED' : 'AUTO ODOMETER • 16 Wh/km';
    }
    if (speedEl) {
      speedEl.textContent = formatSpeedVal(speedKmh, 0);
    }
    if (speedUnitEl) {
      speedUnitEl.textContent = speedUnitLabel();
    }
    if (submodeEl) {
      submodeEl.textContent = isBle
        ? 'Sport Mode • 39.8 V • 29°C'
        : 'Haversine Step • Phone GPS Only';
    }
    if (batEl) {
      batEl.textContent = batPct + '%';
    }
    if (batFill) {
      batFill.style.width = batPct + '%';
    }
    if (rangeEl) {
      rangeEl.textContent = 'Est. ' + formatDist(estRangeKm, 1) + ' left';
    }
    if (tripEl) {
      tripEl.textContent = formatDist(tripKm, 1);
    }
    if (odoEl) {
      odoEl.textContent = formatDist(odoKm, 1);
    }
    if (marginEl) {
      marginEl.textContent = '+' + formatDist(marginKm, 1);
    }
  }

  // Error Banner
  function showGpxError(message) {
    var el = $('gpx-error-banner');
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.textContent = message;
    el.hidden = false;
  }

  // Load GPX text into viewer
  function loadGpxText(xmlText, sourceLabel) {
    try {
      var parsed = gpxLib.parseGpx(xmlText);
      showGpxError('');
      state.ride = parsed;
      state.hoverIndex = null;
      state.pinnedIndex = parsed.points.length > 0 ? 0 : null;
      renderRideOverview(sourceLabel);
      renderPointInspector();
      drawAllCanvases();
    } catch (err) {
      showGpxError(
        err instanceof Error
          ? err.message
          : 'Unable to parse GPX file. Ensure it is valid GPX 1.1 XML.'
      );
    }
  }

  function detectSpeedSourceSummary(points) {
    if (!points || points.length === 0) {
      return { badge: 'No Points', badgeClass: 'badge-muted', detail: '—' };
    }
    var extCount = 0;
    var compCount = 0;
    for (var i = 0; i < points.length; i++) {
      if (points[i].speedSource === 'extension') extCount++;
      else if (points[i].speedSource === 'computed') compCount++;
    }
    if (extCount > 0 && compCount === 0) {
      return {
        badge: 'scootermaps:speedKmh Extension',
        badgeClass: 'badge-cyan',
        detail: 'Direct BLE / GPX extension tags',
      };
    }
    if (extCount === 0 && compCount > 0) {
      return {
        badge: 'Haversine / Δt Computed',
        badgeClass: 'badge-amber',
        detail: 'Computed from coordinates & timestamps',
      };
    }
    if (extCount > 0 && compCount > 0) {
      return {
        badge: 'Hybrid Extension + Haversine',
        badgeClass: 'badge-cyan',
        detail: extCount + ' extension / ' + compCount + ' computed',
      };
    }
    return {
      badge: 'Coordinates Only',
      badgeClass: 'badge-muted',
      detail: 'No speed tags or timestamps',
    };
  }

  function renderRideOverview(sourceLabel) {
    var ride = state.ride;
    if (!ride) return;

    var nameEl = $('ride-name');
    var descEl = $('ride-description');
    var srcBadge = $('ride-speed-source-badge');
    var boundsPill = $('ride-bounds-pill');

    if (nameEl) {
      nameEl.textContent = ride.name;
    }
    if (descEl) {
      var desc = ride.description || (sourceLabel ? 'Loaded from ' + sourceLabel : '');
      descEl.textContent = desc || 'No description metadata in GPX file.';
    }

    var speedSummary = detectSpeedSourceSummary(ride.points);
    if (srcBadge) {
      srcBadge.textContent = speedSummary.badge;
      srcBadge.className = 'badge ' + speedSummary.badgeClass;
    }

    if (boundsPill) {
      if (ride.stats.bounds) {
        var b = ride.stats.bounds;
        boundsPill.textContent =
          'Bounds: ' +
          b.minLat.toFixed(4) + ', ' + b.minLon.toFixed(4) +
          ' → ' +
          b.maxLat.toFixed(4) + ', ' + b.maxLon.toFixed(4);
      } else {
        boundsPill.textContent = 'Bounds: —';
      }
    }

    $('stat-distance').textContent = formatDist(ride.stats.distanceKm, 2);
    $('stat-duration').textContent = formatDuration(ride.stats.durationSeconds);
    $('stat-max-speed').textContent =
      formatSpeedVal(ride.stats.maxSpeedKmh, 1) + ' ' + speedUnitLabel();
    $('stat-avg-speed').textContent =
      formatSpeedVal(ride.stats.avgSpeedKmh, 1) + ' ' + speedUnitLabel();
    $('stat-ele-gain').textContent = '+' + formatElevation(ride.stats.elevationGainM, 1);
    $('stat-point-count').textContent = String(ride.stats.pointCount);

    $('spark-source-label').textContent = speedSummary.detail;

    var minEle = Infinity;
    var maxEle = -Infinity;
    var firstTs = null;
    var lastTs = null;
    for (var i = 0; i < ride.points.length; i++) {
      var pt = ride.points[i];
      if (pt.elevationM !== null) {
        if (pt.elevationM < minEle) minEle = pt.elevationM;
        if (pt.elevationM > maxEle) maxEle = pt.elevationM;
      }
      if (pt.timestampMs !== null) {
        if (firstTs === null) firstTs = pt.timestampMs;
        lastTs = pt.timestampMs;
      }
    }

    $('spark-ele-span').textContent =
      Number.isFinite(minEle) && Number.isFinite(maxEle)
        ? formatElevation(minEle, 1) + ' → ' + formatElevation(maxEle, 1)
        : 'Unavailable';

    $('spark-time-span').textContent =
      firstTs !== null && lastTs !== null
        ? formatTimestamp(firstTs) + ' → ' + formatTimestamp(lastTs)
        : 'No timestamps';
  }

  function renderPointInspector() {
    var ride = state.ride;
    var idx = getActivePointIndex();
    var hasPoints = Boolean(ride && ride.points.length > 0);
    var prevBtn = $('prev-point-btn');
    var nextBtn = $('next-point-btn');
    var unpinBtn = $('unpin-point-btn');

    if (prevBtn) prevBtn.disabled = !hasPoints;
    if (nextBtn) nextBtn.disabled = !hasPoints;
    if (unpinBtn) unpinBtn.hidden = state.pinnedIndex === null;

    if (!hasPoints || idx === null) {
      $('inspector-badge').textContent = 'Point Inspector';
      $('insp-speed').textContent = '—';
      $('insp-ele').textContent = '—';
      $('insp-dist').textContent = '—';
      $('insp-time').textContent = '—';
      $('insp-coords').textContent = '—';
      return;
    }

    var pt = ride.points[idx];
    var pinTag = state.pinnedIndex === idx && state.hoverIndex === null ? ' (Pinned)' : '';
    $('inspector-badge').textContent =
      'Point #' + (idx + 1) + ' / ' + ride.points.length + pinTag;
    $('insp-speed').textContent =
      formatSpeedVal(pt.speedKmh, 1) + ' ' + speedUnitLabel();
    $('insp-ele').textContent =
      pt.elevationM !== null ? formatElevation(pt.elevationM, 1) : '—';
    $('insp-dist').textContent = formatDist(pt.cumulativeDistanceKm, 2);
    $('insp-time').textContent = formatTimestamp(pt.timestampMs);
    $('insp-coords').textContent =
      pt.latitude.toFixed(6) + ', ' + pt.longitude.toFixed(6);
  }

  // Canvas DPI Helper
  function prepareCanvas(canvas, fallbackW, fallbackH) {
    if (!canvas) return null;
    var parent = canvas.parentElement;
    var rect = parent ? parent.getBoundingClientRect() : null;
    var cssW = rect && rect.width > 20 ? rect.width : fallbackW;
    var cssH = rect && rect.height > 20 ? rect.height : fallbackH;
    var dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);

    var ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, width: cssW, height: cssH };
  }

  function speedToColor(speedKmh, maxSpeedKmh) {
    if (state.colorMode === 'cyan') {
      return '#38BDF8';
    }
    var maxRef = Math.max(10, maxSpeedKmh);
    var ratio = Math.max(0, Math.min(1, speedKmh / maxRef));
    if (ratio < 0.35) return '#22C55E';
    if (ratio < 0.72) return '#38BDF8';
    if (ratio < 0.9) return '#F59E0B';
    return '#EF4444';
  }

  function drawRoundedPill(ctx, x, y, w, h, r) {
    var radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function drawRouteMap() {
    var canvas = $('route-canvas');
    var info = prepareCanvas(canvas, 620, 330);
    if (!info) return;

    var ctx = info.ctx;
    var w = info.width;
    var h = info.height;

    state.projectedMap = [];

    // Background + subtle cartographic grid
    ctx.fillStyle = '#060B16';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)';
    ctx.lineWidth = 1;
    var gridStep = 44;
    for (var gx = gridStep; gx < w; gx += gridStep) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }
    for (var gy = gridStep; gy < h; gy += gridStep) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    var ride = state.ride;
    if (!ride || ride.points.length === 0) {
      ctx.fillStyle = '#64748B';
      ctx.font = '600 14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('No <trkpt> coordinates in this GPX file', w / 2, h / 2);
      return;
    }

    var points = ride.points;
    var bounds = ride.stats.bounds;
    var meanLatRad = (((bounds.minLat + bounds.maxLat) / 2) * Math.PI) / 180;
    var cosLat = Math.max(0.2, Math.cos(meanLatRad));

    var rawXSpan = (bounds.maxLon - bounds.minLon) * cosLat;
    var rawYSpan = bounds.maxLat - bounds.minLat;

    var pad = 42;
    var availW = Math.max(40, w - pad * 2);
    var availH = Math.max(40, h - pad * 2);

    var scale = 1;
    if (rawXSpan > 0 && rawYSpan > 0) {
      scale = Math.min(availW / rawXSpan, availH / rawYSpan);
    } else if (rawXSpan > 0) {
      scale = availW / rawXSpan;
    } else if (rawYSpan > 0) {
      scale = availH / rawYSpan;
    }

    var drawnW = rawXSpan * scale;
    var drawnH = rawYSpan * scale;
    var offsetX = (w - drawnW) / 2;
    var offsetY = (h - drawnH) / 2;

    var projected = [];
    for (var i = 0; i < points.length; i++) {
      var pt = points[i];
      var px =
        rawXSpan === 0 && rawYSpan === 0
          ? w / 2
          : offsetX + (pt.longitude - bounds.minLon) * cosLat * scale;
      var py =
        rawXSpan === 0 && rawYSpan === 0
          ? h / 2
          : offsetY + (bounds.maxLat - pt.latitude) * scale;
      projected.push({ x: px, y: py, index: i });
    }
    state.projectedMap = projected;

    // Outer glow pass
    if (projected.length > 1) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(projected[0].x, projected[0].y);
      for (var g = 1; g < projected.length; g++) {
        ctx.lineTo(projected[g].x, projected[g].y);
      }
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)';
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();

      // Speed-colored or cyan segments
      for (var s = 1; s < projected.length; s++) {
        ctx.beginPath();
        ctx.moveTo(projected[s - 1].x, projected[s - 1].y);
        ctx.lineTo(projected[s].x, projected[s].y);
        ctx.strokeStyle = speedToColor(points[s].speedKmh, ride.stats.maxSpeedKmh);
        ctx.lineWidth = 3.5;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    }

    // Trackpoint nodes
    for (var k = 0; k < projected.length; k++) {
      ctx.beginPath();
      ctx.arc(projected[k].x, projected[k].y, 2.3, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(248, 250, 252, 0.55)';
      ctx.fill();
    }

    // Start & End markers
    var startPt = projected[0];
    var endPt = projected[projected.length - 1];
    drawMarker(ctx, endPt.x, endPt.y, '#EF4444', 'E');
    drawMarker(ctx, startPt.x, startPt.y, '#22C55E', 'S');

    // Scale bar in bottom-left
    if (rawXSpan > 0 || rawYSpan > 0) {
      var degPerPx = 1 / scale;
      var kmPerPx = degPerPx * 111.195;
      var targetMeters = kmPerPx * 90 * 1000;
      var candidates = [25, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
      var chosenM = candidates[0];
      for (var c = 0; c < candidates.length; c++) {
        if (candidates[c] <= targetMeters * 1.35) {
          chosenM = candidates[c];
        }
      }
      var barPx = Math.max(26, Math.min(130, chosenM / 1000 / kmPerPx));
      var scaleLabel =
        state.unit === 'mi'
          ? ((chosenM / 1000) * KM_TO_MILES).toFixed(2) + ' mi'
          : chosenM >= 1000
            ? chosenM / 1000 + ' km'
            : chosenM + ' m';

      ctx.strokeStyle = 'rgba(203, 213, 225, 0.75)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(16, h - 18);
      ctx.lineTo(16 + barPx, h - 18);
      ctx.moveTo(16, h - 22);
      ctx.lineTo(16, h - 14);
      ctx.moveTo(16 + barPx, h - 22);
      ctx.lineTo(16 + barPx, h - 14);
      ctx.stroke();

      ctx.fillStyle = '#94A3B8';
      ctx.font = '600 11px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.fillText(scaleLabel, 16, h - 26);
    }

    // North compass badge in top-right
    ctx.fillStyle = 'rgba(13, 22, 40, 0.85)';
    drawRoundedPill(ctx, w - 42, 12, 28, 28, 8);
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#38BDF8';
    ctx.font = '700 11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('N', w - 28, 30);

    // Active / hovered point highlight + callout
    var activeIdx = getActivePointIndex();
    if (activeIdx !== null && projected[activeIdx]) {
      var ap = projected[activeIdx];
      var apt = points[activeIdx];

      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(ap.x, 0);
      ctx.lineTo(ap.x, h);
      ctx.moveTo(0, ap.y);
      ctx.lineTo(w, ap.y);
      ctx.stroke();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(ap.x, ap.y, 11, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.24)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(ap.x, ap.y, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = '#F8FAFC';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#38BDF8';
      ctx.stroke();

      var label =
        '#' +
        (activeIdx + 1) +
        ' • ' +
        formatSpeedVal(apt.speedKmh, 1) +
        ' ' +
        speedUnitLabel();
      ctx.font = '700 11px ui-monospace, monospace';
      var textW = ctx.measureText(label).width;
      var boxW = textW + 18;
      var boxH = 24;
      var boxX = ap.x + 12;
      var boxY = ap.y - 30;
      if (boxX + boxW > w - 10) boxX = ap.x - boxW - 12;
      if (boxY < 10) boxY = ap.y + 14;

      ctx.fillStyle = 'rgba(7, 13, 25, 0.92)';
      drawRoundedPill(ctx, boxX, boxY, boxW, boxH, 7);
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.65)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#F8FAFC';
      ctx.textAlign = 'left';
      ctx.fillText(label, boxX + 9, boxY + 16);
    }
  }

  function drawMarker(ctx, x, y, color, letter) {
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#070D19';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();

    ctx.fillStyle = '#041322';
    ctx.font = '800 9px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(letter, x, y + 0.5);
    ctx.textBaseline = 'alphabetic';
  }

  function drawSpeedProfile() {
    var canvas = $('speed-canvas');
    var info = prepareCanvas(canvas, 500, 260);
    if (!info) return;

    var ctx = info.ctx;
    var w = info.width;
    var h = info.height;

    state.projectedSpark = [];

    ctx.fillStyle = '#060B16';
    ctx.fillRect(0, 0, w, h);

    var ride = state.ride;
    if (!ride || ride.points.length === 0) {
      ctx.fillStyle = '#64748B';
      ctx.font = '600 13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Speed profile will render once a GPX ride is loaded', w / 2, h / 2);
      return;
    }

    var points = ride.points;
    var pad = { top: 24, right: 18, bottom: 28, left: 48 };
    var plotW = Math.max(40, w - pad.left - pad.right);
    var plotH = Math.max(40, h - pad.top - pad.bottom);

    var maxKmh = Math.max(10, Math.ceil(ride.stats.maxSpeedKmh / 5) * 5);

    // Gridlines & Y labels
    ctx.font = '600 10px ui-monospace, monospace';
    ctx.textAlign = 'right';
    var steps = [0, 0.5, 1];
    for (var s = 0; s < steps.length; s++) {
      var frac = steps[s];
      var gy = pad.top + plotH * (1 - frac);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.left, gy);
      ctx.lineTo(pad.left + plotW, gy);
      ctx.stroke();

      var labelSpeed = formatSpeedVal(maxKmh * frac, 0);
      ctx.fillStyle = '#64748B';
      ctx.fillText(labelSpeed, pad.left - 8, gy + 3);
    }

    // X positioning (timestamp-proportional when available)
    var firstTs = points[0].timestampMs;
    var lastTs = points[points.length - 1].timestampMs;
    var useTimeAxis =
      points.length > 1 &&
      firstTs !== null &&
      lastTs !== null &&
      lastTs > firstTs;

    var sparkPts = [];
    var minEle = Infinity;
    var maxEle = -Infinity;
    for (var e = 0; e < points.length; e++) {
      if (points[e].elevationM !== null) {
        if (points[e].elevationM < minEle) minEle = points[e].elevationM;
        if (points[e].elevationM > maxEle) maxEle = points[e].elevationM;
      }
    }
    var hasEleSpan = Number.isFinite(minEle) && Number.isFinite(maxEle) && maxEle > minEle;

    for (var i = 0; i < points.length; i++) {
      var pt = points[i];
      var xFrac = 0;
      if (points.length > 1) {
        if (useTimeAxis && pt.timestampMs !== null) {
          xFrac = (pt.timestampMs - firstTs) / (lastTs - firstTs);
        } else {
          xFrac = i / (points.length - 1);
        }
      } else {
        xFrac = 0.5;
      }
      var x = pad.left + xFrac * plotW;
      var y = pad.top + plotH * (1 - Math.min(1, pt.speedKmh / maxKmh));
      var eleY = null;
      if (hasEleSpan && pt.elevationM !== null) {
        var eleFrac = (pt.elevationM - minEle) / (maxEle - minEle);
        eleY = pad.top + plotH - eleFrac * (plotH * 0.55);
      }
      sparkPts.push({ x: x, y: y, eleY: eleY, index: i });
    }
    state.projectedSpark = sparkPts;

    // Subtle elevation silhouette behind speed
    if (hasEleSpan && sparkPts.length > 1) {
      ctx.beginPath();
      var startedEle = false;
      var firstEleX = pad.left;
      var lastEleX = pad.left + plotW;
      for (var j = 0; j < sparkPts.length; j++) {
        if (sparkPts[j].eleY !== null) {
          if (!startedEle) {
            firstEleX = sparkPts[j].x;
            ctx.moveTo(firstEleX, pad.top + plotH);
            ctx.lineTo(sparkPts[j].x, sparkPts[j].eleY);
            startedEle = true;
          } else {
            ctx.lineTo(sparkPts[j].x, sparkPts[j].eleY);
          }
          lastEleX = sparkPts[j].x;
        }
      }
      if (startedEle) {
        ctx.lineTo(lastEleX, pad.top + plotH);
        ctx.closePath();
        ctx.fillStyle = 'rgba(34, 197, 94, 0.1)';
        ctx.fill();
      }
    }

    // Speed gradient area fill
    if (sparkPts.length > 1) {
      var grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.34)');
      grad.addColorStop(1, 'rgba(56, 189, 248, 0.01)');

      ctx.beginPath();
      ctx.moveTo(sparkPts[0].x, pad.top + plotH);
      for (var f = 0; f < sparkPts.length; f++) {
        ctx.lineTo(sparkPts[f].x, sparkPts[f].y);
      }
      ctx.lineTo(sparkPts[sparkPts.length - 1].x, pad.top + plotH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Speed line
      ctx.beginPath();
      ctx.moveTo(sparkPts[0].x, sparkPts[0].y);
      for (var l = 1; l < sparkPts.length; l++) {
        ctx.lineTo(sparkPts[l].x, sparkPts[l].y);
      }
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 2.5;
      ctx.lineJoin = 'round';
      ctx.stroke();
    } else if (sparkPts.length === 1) {
      ctx.beginPath();
      ctx.arc(sparkPts[0].x, sparkPts[0].y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#38BDF8';
      ctx.fill();
    }

    // Average speed dashed reference line
    if (ride.stats.avgSpeedKmh > 0) {
      var avgY =
        pad.top + plotH * (1 - Math.min(1, ride.stats.avgSpeedKmh / maxKmh));
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = 'rgba(34, 197, 94, 0.72)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(pad.left, avgY);
      ctx.lineTo(pad.left + plotW, avgY);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = '#86EFAC';
      ctx.font = '700 10px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.fillText(
        'AVG ' + formatSpeedVal(ride.stats.avgSpeedKmh, 1) + ' ' + speedUnitLabel(),
        pad.left + 6,
        Math.max(pad.top + 10, avgY - 5)
      );
    }

    // Axis bottom labels
    ctx.fillStyle = '#64748B';
    ctx.font = '600 10px ui-monospace, monospace';
    ctx.textAlign = 'left';
    ctx.fillText('0:00', pad.left, h - 9);
    ctx.textAlign = 'right';
    ctx.fillText(
      ride.stats.durationSeconds > 0
        ? formatDuration(ride.stats.durationSeconds)
        : points.length + ' pts',
      pad.left + plotW,
      h - 9
    );

    // Active / hovered cursor line
    var activeIdx = getActivePointIndex();
    if (activeIdx !== null && sparkPts[activeIdx]) {
      var sp = sparkPts[activeIdx];
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sp.x, pad.top);
      ctx.lineTo(sp.x, pad.top + plotH);
      ctx.stroke();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#F8FAFC';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#38BDF8';
      ctx.stroke();
    }
  }

  function drawAllCanvases() {
    drawRouteMap();
    drawSpeedProfile();
  }

  // Canvas Interaction Hit-Testing
  function findNearestPoint(projectedList, mouseX, mouseY, xOnly) {
    if (!projectedList || projectedList.length === 0) return null;
    var bestIdx = null;
    var bestDist = Infinity;
    for (var i = 0; i < projectedList.length; i++) {
      var p = projectedList[i];
      var dx = p.x - mouseX;
      var dy = xOnly ? 0 : p.y - mouseY;
      var d2 = dx * dx + dy * dy;
      if (d2 < bestDist) {
        bestDist = d2;
        bestIdx = p.index;
      }
    }
    return bestIdx;
  }

  function bindCanvasEvents(canvas, getList, xOnly) {
    if (!canvas) return;

    function getRelativeCoords(evt) {
      var rect = canvas.getBoundingClientRect();
      return {
        x: evt.clientX - rect.left,
        y: evt.clientY - rect.top,
      };
    }

    canvas.addEventListener('mousemove', function (evt) {
      var list = getList();
      if (!list.length) return;
      var pos = getRelativeCoords(evt);
      var idx = findNearestPoint(list, pos.x, pos.y, xOnly);
      if (idx !== state.hoverIndex) {
        state.hoverIndex = idx;
        renderPointInspector();
        drawAllCanvases();
      }
    });

    canvas.addEventListener('mouseleave', function () {
      if (state.hoverIndex !== null) {
        state.hoverIndex = null;
        renderPointInspector();
        drawAllCanvases();
      }
    });

    canvas.addEventListener('click', function (evt) {
      var list = getList();
      if (!list.length) return;
      var pos = getRelativeCoords(evt);
      var idx = findNearestPoint(list, pos.x, pos.y, xOnly);
      if (idx === null) return;
      state.pinnedIndex = state.pinnedIndex === idx ? null : idx;
      renderPointInspector();
      drawAllCanvases();
    });
  }

  // File reading (works via file:// and HTTP)
  function handleFile(file) {
    if (!file) return;
    if (typeof file.text === 'function') {
      file.text().then(
        function (text) {
          loadGpxText(text, file.name);
        },
        function () {
          showGpxError('Could not read the selected file.');
        }
      );
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      loadGpxText(String(reader.result || ''), file.name);
    };
    reader.onerror = function () {
      showGpxError('Could not read the selected file.');
    };
    reader.readAsText(file);
  }

  // GPS Backup & Range Estimator
  function syncRangeInputsFromState() {
    var r = state.range;
    var factor = state.unit === 'mi' ? KM_TO_MILES : 1;

    $('range-capacity').value = String(r.capacityWh);
    $('input-capacity').value = String(r.capacityWh);

    $('range-consumption').value = String(r.consumptionWhPerKm);
    $('input-consumption').value = String(r.consumptionWhPerKm);

    $('range-soc').value = String(r.startPercent);
    $('input-soc').value = String(r.startPercent);

    var reserveDisplay = Math.round(r.reserveKm * factor * 10) / 10;
    $('range-reserve').max = String(Math.round(25 * factor));
    $('range-reserve').value = String(reserveDisplay);
    $('input-reserve').value = String(reserveDisplay);

    var plannedDisplay = Math.round(r.plannedKm * factor * 10) / 10;
    $('range-planned').max = String(Math.round(80 * factor));
    $('range-planned').value = String(plannedDisplay);
    $('input-planned').value = String(plannedDisplay);

    var unitSpans = document.querySelectorAll('.unit-dist-label');
    for (var i = 0; i < unitSpans.length; i++) {
      unitSpans[i].textContent = state.unit;
    }
  }

  function updateRangeOutputs() {
    var r = state.range;
    var capacity = Math.max(1, r.capacityWh);
    var consumption = Math.max(0.5, r.consumptionWhPerKm);
    var soc = Math.max(0, Math.min(100, r.startPercent));
    var reserveKm = Math.max(0, r.reserveKm);
    var plannedKm = Math.max(0, r.plannedKm);

    var usableWh = capacity * (soc / 100);
    var grossKm = usableWh / consumption;
    var safeKm = Math.max(0, grossKm - reserveKm);
    var roundTripKm = safeKm / 2;
    var reserveWh = Math.min(usableWh, reserveKm * consumption);

    var factor = state.unit === 'mi' ? KM_TO_MILES : 1;

    $('out-safe-range').textContent = (safeKm * factor).toFixed(1);
    $('out-safe-unit').textContent = state.unit;
    $('out-gross-range').textContent = formatDist(grossKm, 1);
    $('out-roundtrip-range').textContent = formatDist(roundTripKm, 1);
    $('out-reserve-wh').textContent = Math.round(reserveWh) + ' Wh';
    $('out-usable-wh').textContent = Math.round(usableWh) + ' Wh usable';

    var consumedByTripWh = plannedKm * consumption;
    var remainingAfterTripPct = Math.max(
      0,
      ((usableWh - consumedByTripWh) / capacity) * 100
    );
    $('out-after-trip-soc').textContent =
      Math.round(remainingAfterTripPct) + '% SOC';

    // Margin assessment matching src/maps/rangeAnalyzer.ts
    var marginKm = grossKm - plannedKm;
    var pill = $('out-assessment-pill');
    if (marginKm < 0) {
      pill.textContent =
        'Insufficient range — short by ' + formatDist(Math.abs(marginKm), 1);
      pill.className = 'assessment-pill is-short';
    } else if (marginKm < reserveKm) {
      pill.textContent =
        'Tight range — ' + formatDist(marginKm, 1) + ' reserve left';
      pill.className = 'assessment-pill is-tight';
    } else {
      pill.textContent =
        'Range OK — +' + formatDist(marginKm, 1) + ' reserve';
      pill.className = 'assessment-pill is-ok';
    }

    // Energy budget segments
    var safeWh = Math.max(0, usableWh - reserveWh);
    var safePctOfPack = (safeWh / capacity) * 100;
    var reservePctOfPack = (reserveWh / capacity) * 100;
    var depletedPct = Math.max(0, 100 - soc);

    $('bar-safe').style.width = safePctOfPack.toFixed(1) + '%';
    $('bar-reserve').style.width = reservePctOfPack.toFixed(1) + '%';
    $('bar-used').style.width = depletedPct.toFixed(1) + '%';
  }

  function clearActivePreset() {
    var btns = document.querySelectorAll('.preset-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.remove('is-active');
    }
  }

  function bindRangePair(rangeId, numId, onValue) {
    var rangeEl = $(rangeId);
    var numEl = $(numId);
    if (!rangeEl || !numEl) return;

    rangeEl.addEventListener('input', function () {
      numEl.value = rangeEl.value;
      clearActivePreset();
      onValue(Number.parseFloat(rangeEl.value));
      updateRangeOutputs();
    });

    numEl.addEventListener('input', function () {
      var parsed = Number.parseFloat(numEl.value);
      if (!Number.isFinite(parsed)) return;
      rangeEl.value = String(parsed);
      clearActivePreset();
      onValue(parsed);
      updateRangeOutputs();
    });
  }

  function setUnit(unit) {
    if (unit !== 'km' && unit !== 'mi') return;
    state.unit = unit;
    var unitBtns = document.querySelectorAll('.unit-btn');
    for (var i = 0; i < unitBtns.length; i++) {
      var isMatch = unitBtns[i].getAttribute('data-unit') === unit;
      unitBtns[i].classList.toggle('is-active', isMatch);
      unitBtns[i].setAttribute('aria-pressed', String(isMatch));
    }
    updateHeroHud();
    renderRideOverview();
    renderPointInspector();
    drawAllCanvases();
    syncRangeInputsFromState();
    updateRangeOutputs();
  }

  function init() {
    // Unit toggle buttons
    var unitBtns = document.querySelectorAll('.unit-btn');
    for (var u = 0; u < unitBtns.length; u++) {
      unitBtns[u].addEventListener('click', function () {
        setUnit(this.getAttribute('data-unit'));
      });
    }

    // Hero HUD mode toggle
    var hudBtns = document.querySelectorAll('.hud-mode-btn');
    for (var h = 0; h < hudBtns.length; h++) {
      hudBtns[h].addEventListener('click', function () {
        state.hudMode = this.getAttribute('data-hud-mode') === 'gps' ? 'gps' : 'ble';
        for (var j = 0; j < hudBtns.length; j++) {
          hudBtns[j].classList.toggle('is-active', hudBtns[j] === this);
        }
        updateHeroHud();
      });
    }

    // Route color mode toggle
    var colorBtns = document.querySelectorAll('.chip-btn');
    for (var c = 0; c < colorBtns.length; c++) {
      colorBtns[c].addEventListener('click', function () {
        state.colorMode = this.getAttribute('data-color-mode') === 'cyan' ? 'cyan' : 'speed';
        for (var j = 0; j < colorBtns.length; j++) {
          var active = colorBtns[j] === this;
          colorBtns[j].classList.toggle('is-active', active);
          colorBtns[j].setAttribute('aria-pressed', String(active));
        }
        drawRouteMap();
      });
    }

    // Load Sample buttons
    function loadSampleAndFocus(shouldScroll) {
      loadGpxText(gpxLib.SAMPLE_NINEBOT_GPX, 'Built-in Ninebot Max G30 Sample');
      if (shouldScroll) {
        var target = $('gpx-viewer');
        if (target && typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    }

    $('load-sample-btn').addEventListener('click', function () {
      loadSampleAndFocus(false);
    });
    $('hero-load-sample-btn').addEventListener('click', function () {
      loadSampleAndFocus(true);
    });

    // Download sample GPX button (100% client-side Blob)
    $('download-sample-btn').addEventListener('click', function () {
      var blob = new Blob([gpxLib.SAMPLE_NINEBOT_GPX], {
        type: 'application/gpx+xml;charset=utf-8',
      });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'ninebot-g30-ferry-building.gpx';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 1000);
    });

    // File input & Drag-and-drop
    var fileInput = $('gpx-file-input');
    var dropzone = $('gpx-dropzone');

    fileInput.addEventListener('change', function () {
      if (fileInput.files && fileInput.files[0]) {
        handleFile(fileInput.files[0]);
      }
      fileInput.value = '';
    });

    dropzone.addEventListener('dragover', function (evt) {
      evt.preventDefault();
      dropzone.classList.add('is-dragover');
    });

    dropzone.addEventListener('dragleave', function () {
      dropzone.classList.remove('is-dragover');
    });

    dropzone.addEventListener('drop', function (evt) {
      evt.preventDefault();
      dropzone.classList.remove('is-dragover');
      if (evt.dataTransfer && evt.dataTransfer.files && evt.dataTransfer.files[0]) {
        handleFile(evt.dataTransfer.files[0]);
      }
    });

    dropzone.addEventListener('keydown', function (evt) {
      if (evt.key === 'Enter' || evt.key === ' ') {
        evt.preventDefault();
        fileInput.click();
      }
    });

    // Point inspector steppers
    $('prev-point-btn').addEventListener('click', function () {
      if (!state.ride || state.ride.points.length === 0) return;
      var cur = state.pinnedIndex !== null ? state.pinnedIndex : 0;
      state.pinnedIndex = (cur - 1 + state.ride.points.length) % state.ride.points.length;
      renderPointInspector();
      drawAllCanvases();
    });

    $('next-point-btn').addEventListener('click', function () {
      if (!state.ride || state.ride.points.length === 0) return;
      var cur = state.pinnedIndex !== null ? state.pinnedIndex : -1;
      state.pinnedIndex = (cur + 1) % state.ride.points.length;
      renderPointInspector();
      drawAllCanvases();
    });

    $('unpin-point-btn').addEventListener('click', function () {
      state.pinnedIndex = null;
      renderPointInspector();
      drawAllCanvases();
    });

    // Bind interactive canvases
    bindCanvasEvents(
      $('route-canvas'),
      function () {
        return state.projectedMap;
      },
      false
    );
    bindCanvasEvents(
      $('speed-canvas'),
      function () {
        return state.projectedSpark;
      },
      true
    );

    // Range estimator presets & sliders
    var presetBtns = document.querySelectorAll('.preset-btn');
    for (var p = 0; p < presetBtns.length; p++) {
      presetBtns[p].addEventListener('click', function () {
        var key = this.getAttribute('data-preset');
        var preset = PRESETS[key];
        if (!preset) return;
        for (var j = 0; j < presetBtns.length; j++) {
          presetBtns[j].classList.toggle('is-active', presetBtns[j] === this);
        }
        state.range.capacityWh = preset.capacityWh;
        state.range.consumptionWhPerKm = preset.consumptionWhPerKm;
        state.range.startPercent = preset.startPercent;
        state.range.reserveKm = preset.reserveKm;
        syncRangeInputsFromState();
        updateRangeOutputs();
      });
    }

    bindRangePair('range-capacity', 'input-capacity', function (v) {
      state.range.capacityWh = Math.max(1, v);
    });
    bindRangePair('range-consumption', 'input-consumption', function (v) {
      state.range.consumptionWhPerKm = Math.max(0.5, v);
    });
    bindRangePair('range-soc', 'input-soc', function (v) {
      state.range.startPercent = Math.max(0, Math.min(100, v));
    });
    bindRangePair('range-reserve', 'input-reserve', function (v) {
      var km = state.unit === 'mi' ? v / KM_TO_MILES : v;
      state.range.reserveKm = Math.max(0, km);
    });
    bindRangePair('range-planned', 'input-planned', function (v) {
      var km = state.unit === 'mi' ? v / KM_TO_MILES : v;
      state.range.plannedKm = Math.max(0, km);
    });

    // Resize handling
    if (typeof ResizeObserver === 'function') {
      var ro = new ResizeObserver(function () {
        drawAllCanvases();
      });
      var mapStage = $('route-canvas').parentElement;
      var sparkStage = $('speed-canvas').parentElement;
      if (mapStage) ro.observe(mapStage);
      if (sparkStage) ro.observe(sparkStage);
    } else {
      window.addEventListener('resize', drawAllCanvases);
    }

    // Initial render
    updateHeroHud();
    syncRangeInputsFromState();
    updateRangeOutputs();
    loadSampleAndFocus(false);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
