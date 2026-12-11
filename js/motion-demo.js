// Interactive demonstration for the motion-tracking case study.
// Plays an anonymised clip and keeps a subject panel and canvas charts synchronised with video.currentTime.
// All numbers come from ../assets/data/motion/<clip>.json (exported by build_demo_timeline.py). No dependencies.
(function () {
  'use strict';
  var root = document.getElementById('motion-demo');
  if (!root) return;
  var BASE = root.getAttribute('data-base') || '../assets/';
  var CLIPS = [
    { name: 'station_a', label: 'Station A · wall balls' },
    { name: 'corridor_b', label: 'Corridor B · burpees + lunges' }
  ];
  var C = { ink: '#e6edf1', muted: '#9fb2bf', line: '#23394a', grid: '#1b3140', imuA: '#e6edf1', imuB: '#7f97a6' };
  var video = root.querySelector('video');
  var panel = root.querySelector('.md-panel');
  var charts = root.querySelector('.md-charts');
  var tableBox = root.querySelector('.md-table');
  var syncBadge = root.querySelector('.md-sync');
  var caption = root.querySelector('.md-caption');
  var tabs = root.querySelectorAll('.md-tab');
  var cache = {}, data = null, chartObjs = [], cards = [], raf = null, lastRep = {};

  function fmt(x, n) { return (x === null || x === undefined || !isFinite(x)) ? '—' : Number(x).toFixed(n); }
  function lastIdx(arr, t) { // index of last element <= t (arr sorted)
    var lo = 0, hi = arr.length - 1, r = -1;
    while (lo <= hi) { var m = (lo + hi) >> 1; if (arr[m] <= t) { r = m; lo = m + 1; } else hi = m - 1; }
    return r;
  }
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; }

  // ---------- subject panel ----------
  function buildPanel() {
    panel.innerHTML = ''; cards = [];
    data.subjects.forEach(function (s) {
      var c = el('div', 'md-card');
      c.innerHTML = '<h4><span class="md-swatch" style="background:' + s.color + '"></span>' + s.id + '</h4>' +
        '<dl class="md-kv">' +
        '<dt>Exercise (GRU)</dt><dd data-k="ex">—</dd>' +
        '<dt>Repetitions</dt><dd data-k="reps">—</dd>' +
        '<dt>Tracking confidence</dt><dd data-k="conf">—</dd>' +
        '<dt>Track stability (2 s)</dt><dd data-k="stab">—</dd>' +
        '<dt>' + (s.exercise_key === 'Burpees' ? 'Box-aspect excursion' : 'Hip ROM, last rep') + '</dt><dd data-k="rom">—</dd>' +
        '<dt>Peak / mean velocity</dt><dd data-k="vel">—</dd>' +
        '<dt>Inertial sync</dt><dd data-k="sync">—</dd>' +
        '</dl>';
      panel.appendChild(c);
      var q = {}; c.querySelectorAll('[data-k]').forEach(function (d) { q[d.getAttribute('data-k')] = d; });
      cards.push({ el: c, q: q, s: s });
    });
  }

  function updatePanel(t) {
    cards.forEach(function (c) {
      var s = c.s, q = c.q;
      var gi = lastIdx(s.gru.t, t);
      var g = (gi >= 0 && t - s.gru.t[gi] < 0.5) ? s.gru.label[gi] : null;
      q.ex.textContent = g ? ({ WallBalls: 'Wall ball', Burpees: 'Burpee', Zancadas: 'Walking lunge', otro: 'Idle / other' })[g] : '— (not in view)';
      var nv = 0; s.reps.forEach(function (r) { if (r.t <= t) nv++; });
      var ni = lastIdx(s.imu_reps, t) + 1;
      var imuTxt = s.exercise_key === 'Zancadas' ? ni + ' left <small>(×2 = ' + 2 * ni + ')</small>' : String(ni);
      q.reps.innerHTML = nv + ' <small>vision</small> · ' + imuTxt + ' <small>IMU</small>';
      var ti = lastIdx(s.tracking.t, t);
      var conf = ti >= 0 ? s.tracking.conf[ti] : null;
      q.conf.innerHTML = conf === null ? '<small>not detected</small>' :
        '<span class="md-bar"><i style="width:' + Math.round(conf * 100) + '%;background:' + s.color + '"></i></span>' + fmt(conf, 2);
      var n = 0, k = 0;
      for (var i = ti; i >= 0 && s.tracking.t[i] > t - 2; i--) { n++; if (s.tracking.conf[i] !== null) k++; }
      q.stab.innerHTML = n ? Math.round(100 * k / n) + '% <small>· ID ' + s.track_ids.join(', ') + '</small>' : '—';
      var last = null; s.reps.forEach(function (r) { if (r.t <= t) last = r; });
      if (s.exercise_key === 'Burpees') {
        q.rom.innerHTML = last ? fmt(last.counter_depth, 2) + ' <small>h/w</small>' : '—';
        q.vel.innerHTML = '<small>n/a for this signal</small>';
      } else {
        q.rom.innerHTML = last ? fmt(last.counter_depth, 2) + ' <small>TL</small>' : '—';
        q.vel.innerHTML = last ? fmt(last.v_peak_tls, 2) + ' / ' + fmt(last.v_mean_tls, 2) + ' <small>TL/s</small>' : '—';
      }
      var inImu = s.imu.forearm_gyro_dps[Math.min(s.imu.forearm_gyro_dps.length - 1, Math.max(0, Math.round(t / s.imu.dt)))] !== null;
      q.sync.innerHTML = inImu ? 'Synced <small>' + (data.sync.offset_s > 0 ? '+' : '') + fmt(data.sync.offset_s, 2) + ' s</small>' : '<small>IMU not recording</small>';
      if (last && lastRep[s.id] !== last.t) { lastRep[s.id] = last.t; c.el.classList.remove('md-flash'); void c.el.offsetWidth; c.el.classList.add('md-flash'); }
    });
  }

  // ---------- charts ----------
  function Chart(spec) {
    var box = el('div', 'md-chart');
    var head = el('div', 'md-chart-head');
    var legend = spec.series.map(function (s) {
      return '<span><i class="' + (s.dash ? 'dash' : '') + '" style="border-color:' + s.color + '"></i>' + s.name + '</span>';
    }).concat((spec.events || []).map(function (e) {
      return '<span><i class="tick" style="background:' + e.color + '"></i>' + e.name + '</span>';
    })).join('');
    head.innerHTML = '<span><strong>' + spec.title + '</strong> · ' + spec.unit + '</span><span class="md-legend">' + legend + '</span>';
    var cv = el('canvas'); cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', spec.title + ' over the clip; click to seek');
    var tip = el('div', 'md-tip');
    box.appendChild(head); box.appendChild(cv); box.appendChild(tip);
    charts.appendChild(box);
    var lo = Infinity, hi = -Infinity;
    spec.series.forEach(function (s) { s.y.forEach(function (v) { if (v !== null) { if (v < lo) lo = v; if (v > hi) hi = v; } }); });
    if (spec.yMin !== undefined) lo = spec.yMin;
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    var pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
    var T = data.duration, hover = null;
    var L = 38, R = 8, TOP = 6, B = 18;
    function size() {
      var dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      var ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); return { ctx: ctx, w: w, h: h };
    }
    var S = size();
    function X(t) { return L + (S.w - L - R) * t / T; }
    function Y(v) { return TOP + (S.h - TOP - B) * (1 - (v - lo) / (hi - lo)); }
    function draw(now) {
      var ctx = S.ctx; ctx.clearRect(0, 0, S.w, S.h);
      ctx.font = '10px Inter, -apple-system, sans-serif'; ctx.fillStyle = C.muted; ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
      var ticks = [lo + pad, (lo + hi) / 2, hi - pad];
      ticks.forEach(function (v) {
        ctx.beginPath(); ctx.moveTo(L, Y(v)); ctx.lineTo(S.w - R, Y(v)); ctx.stroke();
        ctx.textAlign = 'right'; ctx.fillText(fmt(v, Math.abs(hi - lo) < 5 ? 1 : 0), L - 5, Y(v) + 3);
      });
      ctx.textAlign = 'center';
      for (var s = 0; s <= T; s += 5) ctx.fillText(s + ' s', X(s), S.h - 4);
      // events (ticks)
      (spec.events || []).forEach(function (e) {
        ctx.strokeStyle = e.color; ctx.lineWidth = 2;
        e.t.forEach(function (t) {
          var x = X(t), y0 = e.row === 0 ? TOP : TOP + 9;
          ctx.globalAlpha = t <= now ? 1 : 0.35;
          ctx.beginPath(); ctx.moveTo(x, y0); ctx.lineTo(x, y0 + 8); ctx.stroke();
        });
        ctx.globalAlpha = 1;
      });
      // series
      spec.series.forEach(function (s) {
        ctx.strokeStyle = s.color; ctx.lineWidth = s.width || 1.6; ctx.setLineDash(s.dash ? [4, 3] : []);
        ctx.beginPath(); var pen = false;
        for (var i = 0; i < s.y.length; i++) {
          var v = s.y[i], t = s.t ? s.t[i] : i * s.dt;
          if (v === null || t < 0 || t > T) { pen = false; continue; }
          if (!pen) { ctx.moveTo(X(t), Y(v)); pen = true; } else ctx.lineTo(X(t), Y(v));
        }
        ctx.stroke(); ctx.setLineDash([]);
      });
      // future shading + cursor
      ctx.fillStyle = 'rgba(13,27,36,0.45)'; ctx.fillRect(X(now), 0, S.w - R - X(now), S.h - B);
      ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(X(now), 0); ctx.lineTo(X(now), S.h - B); ctx.stroke();
      if (hover !== null) { ctx.strokeStyle = C.muted; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(X(hover), 0); ctx.lineTo(X(hover), S.h - B); ctx.stroke(); ctx.setLineDash([]); }
    }
    function valueAt(s, t) {
      if (s.t) { var i = lastIdx(s.t, t); return i >= 0 && t - s.t[i] < 0.3 ? s.y[i] : null; }
      return s.y[Math.round(t / s.dt)];
    }
    function tAt(ev) { var r = cv.getBoundingClientRect(); return Math.max(0, Math.min(T, (ev.clientX - r.left - L) / (r.width - L - R) * T)); }
    cv.addEventListener('mousemove', function (ev) {
      hover = tAt(ev);
      tip.innerHTML = '<b>t = ' + fmt(hover, 2) + ' s</b><br>' + spec.series.map(function (s) {
        return s.name + ': ' + fmt(valueAt(s, hover), spec.digits === undefined ? 2 : spec.digits) + ' ' + spec.unit;
      }).join('<br>');
      var r = cv.getBoundingClientRect(), x = ev.clientX - r.left;
      tip.style.display = 'block'; tip.style.top = '24px';
      tip.style.left = (x > r.width - 170 ? x - 170 : x + 12) + 'px';
      draw(video.currentTime);
    });
    cv.addEventListener('mouseleave', function () { hover = null; tip.style.display = 'none'; draw(video.currentTime); });
    cv.addEventListener('click', function (ev) { video.currentTime = tAt(ev); });
    return { draw: draw, resize: function () { S = size(); draw(video.currentTime); } };
  }

  function buildCharts() {
    charts.innerHTML = ''; chartObjs = [];
    data.subjects.forEach(function (s) {
      var vis = s.exercise_key === 'Burpees'
        ? { name: 'box height / width', y: s.vision.box_aspect, unit: 'h/w (dimensionless)' }
        : { name: 'hip height above ankles', y: s.vision.hip_tl, unit: 'torso lengths (TL)' };
      var ev = [{ name: 'vision repetition', color: s.color, row: 0, t: s.reps.map(function (r) { return r.t; }) },
                { name: 'IMU repetition' + (s.exercise_key === 'Zancadas' ? ' (left leg)' : ''), color: C.ink, row: 1, t: s.imu_reps }];
      chartObjs.push(Chart({ title: s.id + ' — vision signal', unit: vis.unit,
        series: [{ name: vis.name, t: s.vision.t, y: vis.y, color: s.color, width: 2 }], events: ev }));
      chartObjs.push(Chart({ title: s.id + ' — inertial angular velocity |ω|', unit: 'deg/s', digits: 0, yMin: 0,
        series: [{ name: 'ankle pod', dt: s.imu.dt, y: s.imu.ankle_gyro_dps, color: C.imuA },
                 { name: 'forearm pod', dt: s.imu.dt, y: s.imu.forearm_gyro_dps, color: C.imuB, dash: true }], events: ev }));
      chartObjs.push(Chart({ title: s.id + ' — inertial linear acceleration |a|', unit: 'm/s²', digits: 1, yMin: 0,
        series: [{ name: 'ankle pod', dt: s.imu.dt, y: s.imu.ankle_acc, color: C.imuA },
                 { name: 'forearm pod', dt: s.imu.dt, y: s.imu.forearm_acc, color: C.imuB, dash: true }] }));
      if (s.vision.knee_deg) {
        chartObjs.push(Chart({ title: s.id + ' — knee angle, 2-D image-plane projection (' + (s.vision.knee_side === 'L' ? 'left' : 'right') + ')', unit: 'deg', digits: 0,
          series: [{ name: 'hip–knee–ankle angle', t: s.vision.t, y: s.vision.knee_deg, color: s.color, width: 2 }], events: [ev[0]] }));
      }
    });
  }

  function buildTable() {
    var h = '<details><summary>Per-repetition table (vision vs. IMU) — accessible view of the charts</summary>';
    data.subjects.forEach(function (s) {
      var burpee = s.exercise_key === 'Burpees';
      h += '<table><caption style="text-align:left;color:#9fb2bf;padding:8px 0 2px">' + s.id + ' · ' + s.exercise +
        ' · vision ' + s.reps.length + ' in clip / IMU reference ' + s.reference_count + (s.imu_reps_note ? ' (' + s.imu_reps_note + ')' : '') + '</caption>' +
        '<thead><tr><th>#</th><th>Vision t (s)</th><th>Nearest IMU t (s)</th><th>' + (burpee ? 'Box-aspect excursion' : 'Hip ROM (TL)') +
        '</th><th>Peak v (TL/s)</th><th>Mean v (TL/s)</th>' + (s.vision.knee_deg ? '<th>Min 2-D knee angle (deg)</th>' : '') + '</tr></thead><tbody>';
      s.reps.forEach(function (r, i) {
        var near = null; s.imu_reps.forEach(function (x) { if (near === null || Math.abs(x - r.t) < Math.abs(near - r.t)) near = x; });
        h += '<tr><td>' + (i + 1) + '</td><td>' + fmt(r.t, 2) + '</td><td>' + fmt(near, 2) + '</td><td>' + fmt(r.counter_depth, 2) +
          '</td><td>' + fmt(r.v_peak_tls, 2) + '</td><td>' + fmt(r.v_mean_tls, 2) + '</td>' + (s.vision.knee_deg ? '<td>' + fmt(r.knee_min_deg, 0) + '</td>' : '') + '</tr>';
      });
      h += '</tbody></table>';
    });
    tableBox.innerHTML = h + '</details>';
  }

  function tick() {
    var t = video.currentTime;
    updatePanel(t);
    chartObjs.forEach(function (c) { c.draw(t); });
    raf = video.paused ? null : requestAnimationFrame(tick);
  }

  function load(i) {
    var clip = CLIPS[i];
    tabs.forEach(function (b, k) { b.setAttribute('aria-selected', String(k === i)); });
    function go(d) {
      data = d; lastRep = {};
      video.poster = BASE + 'video/motion/' + clip.name + '_poster.jpg';
      video.src = BASE + 'video/motion/' + clip.name + '.mp4';
      syncBadge.innerHTML = '<span class="md-dot" aria-hidden="true"></span>IMU ↔ video offset ' + fmt(d.sync.offset_s, 2) +
        ' s (MAD ' + fmt(d.sync.mad_s, 2) + ' s) · source ' + fmt(d.source_fps, 1) + ' fps';
      caption.textContent = d.title + '. ' + d.subjects.map(function (s) { return s.id + ': ' + s.exercise; }).join(' · ') + '.';
      buildPanel(); buildCharts(); buildTable(); tick();
    }
    if (cache[clip.name]) go(cache[clip.name]);
    else fetch(BASE + 'data/motion/' + clip.name + '.json').then(function (r) { return r.json(); })
      .then(function (d) { cache[clip.name] = d; go(d); })
      .catch(function () { caption.textContent = 'Demo data could not be loaded.'; });
  }

  tabs.forEach(function (b, i) { b.addEventListener('click', function () { load(i); }); });
  ['play', 'seeked', 'timeupdate', 'loadedmetadata'].forEach(function (e) {
    video.addEventListener(e, function () { if (!raf) tick(); });
  });
  var rt; window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { chartObjs.forEach(function (c) { c.resize(); }); }, 150); });
  load(0);
})();
