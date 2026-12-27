(function () {
  'use strict';
  var TZ = 'America/New_York', HORIZON = 60, STALE_MS = 3 * 3600 * 1000;
  var data = window.__DATA__, units = {}, filter = 'all', months = {}, selected = {}, showAll = false, MAXCARDS = 6, calMode = {};
  try { calMode = JSON.parse(localStorage.getItem('calMode') || '{}') || {}; } catch (e) {}
  try { filter = localStorage.getItem('filter') || 'all'; } catch (e) {}

  function todayNY() { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date()); }
  function addDays(d, n) { var t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
  function fmt(d, opts) { return new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', Object.assign({ timeZone: 'UTC' }, opts)); }
  function nice(d) { return fmt(d, { weekday: 'short', month: 'short', day: 'numeric' }); }
  function nightsTxt(s) { var n = Math.round((Date.parse(s.end) - Date.parse(s.start)) / 864e5); return n + ' night' + (n === 1 ? '' : 's'); }
  function stayTxt(s, long) { var f = long ? nice : function (d) { return fmt(d, { month: 'short', day: 'numeric' }); }; return 'Check in ' + f(s.start) + ' · Checkout ' + f(s.end) + ' · ' + nightsTxt(s); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function related(a, b) { return a.id === b.id || (a.prop === b.prop && !a.separate && !b.separate && (a.whole || b.whole)); }
  function el(id) { return document.getElementById(id); }

  function index() {
    units = {};
    data.properties.forEach(function (p) { p.units.forEach(function (u) { u.prop = p.id; u.propName = p.name; units[u.id] = u; }); });
    if (filter === 'camp' && units['camp-up']) filter = 'unit:camp-up';
    if (filter === 'marblehead' && units['marble-beacons']) filter = 'unit:marble-beacons';
    if (filter !== 'all' && !tabOptions().some(function (p) { return p.id === filter; })) filter = 'all';
  }
  function tabOptions() {
    var out = [];
    data.properties.forEach(function (p) {
      if (p.id === 'camp') {
        [['camp-up', 'Camp Up'], ['camp-down', 'Camp Down'], ['camp-whole', 'Whole House']].forEach(function (x) {
          if (units[x[0]]) out.push({ id: 'unit:' + x[0], name: x[1] });
        });
      } else if (p.id === 'marblehead') {
        marbleTabs().forEach(function (x) {
          if (units[x[0]]) out.push({ id: 'unit:' + x[0], name: x[1] });
        });
      } else out.push(p);
    });
    return out;
  }
  function marbleTabs() {
    return [['marble-beacons', 'Beacons'], ['marble-limestones', 'Limestones'], ['marble-keepers', 'Keepers (Whole House)']];
  }
  function wholeForFloor(id) {
    if (isCampFloor(id)) return 'camp-whole';
    if (id === 'marble-beacons' || id === 'marble-limestones') return 'marble-keepers';
    return null;
  }
  function isWholeHouse(id) { return id === 'camp-whole' || id === 'marble-keepers'; }
  function visible(unitId) {
    var u = units[unitId];
    if (!u) return false;
    if (filter === 'all' || u.prop === filter) return true;
    if (filter.indexOf('unit:') === 0) {
      var id = filter.slice(5);
      return unitId === id || (wholeForFloor(id) !== null && unitId === wholeForFloor(id));
    }
    return false;
  }
  function stays() { return data.stays.filter(function (s) { return units[s.unit]; }); }

  function renderHeader() {
    var g = new Date(data.generatedAt);
    el('updated').textContent = 'Last updated ' + g.toLocaleString('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
    var now = Date.now(), msgs = [];
    if (now - g.getTime() > STALE_MS) msgs.push('⚠️ This schedule hasn\'t updated in over 3 hours. Bookings may have changed — check with Branson if unsure.');
    else if ((data.feeds || []).some(function (f) { return !f.ok && (!f.lastOk || now - Date.parse(f.lastOk) > STALE_MS); }))
      msgs.push('⚠️ One calendar couldn\'t refresh for over 3 hours. Showing the last known bookings.');
    el('warn').hidden = !msgs.length; el('warn').textContent = msgs.join(' ');
  }

  function renderFilters() {
    var f = el('filters');
    if (data.properties.length < 2) { f.hidden = true; return; }
    var opts = [{ id: 'all', name: 'All' }].concat(tabOptions());
    f.innerHTML = opts.map(function (o) { return '<button data-f="' + esc(o.id) + '" class="' + (o.id === filter ? 'on' : '') + '">' + esc(o.name) + '</button>'; }).join('');
    f.onclick = function (e) { var b = e.target.closest('button'); if (!b) return; filter = b.getAttribute('data-f'); try { localStorage.setItem('filter', filter); } catch (x) {} render(); };
  }

  function nextArrival(s, all) {
    var u = units[s.unit], best = null;
    all.forEach(function (o) {
      if (o === s || o.type !== 'stay' || o.start < s.end) return;
      if (!related(u, units[o.unit])) return;
      if (!best || o.start < best.start) best = o;
    });
    return best;
  }

  function renderList() {
    var today = todayNY(), end = addDays(today, HORIZON), all = stays();
    var items = all.filter(function (s) { return s.type === 'stay' && s.end >= today && s.end <= end && visible(s.unit); })
      .sort(function (a, b) { return a.end.localeCompare(b.end) || units[a.unit].propName.localeCompare(units[b.unit].propName); });
    var groups = [['Today', []], ['Tomorrow', []], ['This week', []], ['Later', []]];
    items.forEach(function (s) {
      var g = s.end === today ? 0 : s.end === addDays(today, 1) ? 1 : s.end <= addDays(today, 6) ? 2 : 3;
      groups[g][1].push(s);
    });
    var html = '', shown = 0;
    groups.forEach(function (g) {
      var list = g[1].filter(function (s, i) { return showAll || g[0] === 'Today' || g[0] === 'Tomorrow' || shown + i < MAXCARDS; });
      if (!list.length) return;
      html += '<div class="grp">' + g[0] + '</div>';
      shown += list.length;
      list.forEach(function (s) {
        var u = units[s.unit], n = nextArrival(s, all), nx;
        var nl = n ? '<div class="next">Next guests: <b>' + stayTxt(n, true) + '</b>' + (n.unit !== s.unit ? ' (' + esc(units[n.unit].short) + ')' : '') + '</div>' : '';
        if (n && n.start === s.end) nx = '<span class="sameday">SAME-DAY TURNOVER – guests arrive today</span>' + nl;
        else if (n) nx = nl;
        else nx = '<div class="next">Next guests: <b>none booked yet</b></div>';
        var X = window.Pay ? Pay.crossed(s) : null;
        var S = window.Pay && Pay.skipped ? Pay.skipped(s) : null;
        html += '<div class="card' + (X ? ' crossed' : '') + (S ? ' skipped' : '') + '" data-id="' + esc(s.unit + '|' + s.end) + '" style="border-left-color:' + u.color + '">' +
          '<div class="date">' + nice(s.end) + '</div>' +
          '<div class="where">' + esc(u.propName) + ' · ' + esc(u.short) + '</div>' +
          '<div class="meta"><span class="pill">🧹 Clean after checkout</span><span class="pill ' + s.source + '">' + s.source + '</span></div><div class="staytxt">' + stayTxt(s) + '</div>' +
          nx +
          (s.source === 'Blocked' && !X ? '<div class="note">Dates blocked on Airbnb (usually a booking from another listing/site). Confirm with Branson if unsure.</div>' : '') +
          (window.Pay ? Pay.cardHtml(s) : '') +
          '</div>';
      });
    });
    if (items.length > shown) html += '<button class="more" id="more">Show all ' + items.length + ' cleanings (next ' + HORIZON + ' days)</button>';
    else if (showAll && items.length > MAXCARDS) html += '<button class="more" id="more">Show fewer</button>';
    el('list').innerHTML = html || '<div class="empty">No cleanings in the next ' + HORIZON + ' days.</div>';
    var mb = el('more'); if (mb) mb.onclick = function () { showAll = !showAll; renderList(); };
  }

  // ---- Calendars ----
  // rows: [{ color, stays:[{unit,start,end,type,source}] }]; turnKey(s, o) decides if an arrival makes a same-day turnover
  function dayInfo(d, rows, sameSpace) {
    var out = { rows: [], brooms: 0, turn: false, lines: [] };
    rows.forEach(function (row) {
      var L = null, R = null;
      row.stays.forEach(function (s) {
        if (s.start < d && d <= s.end) L = s;
        if (s.start <= d && d < s.end) R = s;
      });
      out.rows.push({ color: row.color, L: L, R: R, split: L && R && L !== R });
      row.stays.forEach(function (s) {
        var nm = esc(row.name || units[s.unit].short);
        if (s.type === 'stay' && s.end === d) {
          var cx = window.Pay ? Pay.crossed(s) : null;
          var sk = window.Pay && Pay.skipped ? Pay.skipped(s) : null;
          if (sk) { out.lines.push('Skipped (no clean): <s>' + nm + '</s>'); return; }
          if (cx) { out.lines.push('❌ <s>Clean: ' + nm + '</s> — crossed off (' + esc(cx.reason) + ')'); return; }
          out.brooms++; out.lines.push('🧹 Checkout / clean: <b>' + nm + '</b> (' + esc(sourceName(s.source)) + ') — ' + stayTxt(s));
          if (sameSpace(s, d)) out.turn = true;
        }
        if (s.type === 'stay' && s.start === d) out.lines.push('🔑 Guests arrive: <b>' + nm + '</b> (' + esc(sourceName(s.source)) + ') — ' + stayTxt(s));
        if (s.start < d && d < s.end) out.lines.push((s.type === 'closed' ? '⛔ Closed/blocked: ' : (s.source === 'Blocked' ? '🚫 Blocked: ' : '🛏️ Occupied: ')) + '<b>' + nm + '</b>' + (isBooking(s) ? ' (' + esc(sourceName(s.source)) + ')' : '') + ' — ' + stayTxt(s));
      });
    });
    return out;
  }

  var AIRBNB_COLOR = '#ff8a80', VRBO_COLOR = '#1d4ed8', WHOLE_COLOR = '#fbbf24';
  function platform(source) {
    var v = String(source || '').toLowerCase();
    return v === 'airbnb' ? 'Airbnb' : v === 'vrbo' ? 'Vrbo' : source;
  }
  function sourceName(source) { var p = platform(source); return p === 'Vrbo' ? 'VRBO' : String(p || ''); }
  function segColor(s, c) {
    if (!s) return 'transparent';
    if (s.type === 'closed') return '#cbd5e1';
    if (s.source === 'Blocked') return '#e2e8f0';
    if (isWholeHouse(s.unit)) return WHOLE_COLOR;
    var p = platform(s.source);
    return p === 'Airbnb' ? AIRBNB_COLOR : p === 'Vrbo' ? VRBO_COLOR : '#e9d5ff';
  }

  function labelCandidates(s, multi, showWhole) {
    var src = s.type === 'closed' ? 'Closed' : sourceName(s.source);
    if (isWholeHouse(s.unit) && isBooking(s)) return [['Whole House'], ['Whole', 'House']];
    var prefix = '';
    if (multi && units[s.unit]) prefix = units[s.unit].short;
    var out = [];
    function add(lines) {
      var k = lines.join('|');
      if (!out.some(function (x) { return x.join('|') === k; })) out.push(lines);
    }
    if (prefix) {
      add([prefix + ' · ' + src]);
      add([prefix, src]);
      if (prefix.indexOf(' ') >= 0) add(prefix.split(' ').concat([src]));
    } else add([src]);
    return out;
  }

  // One continuous bar per stay per week-row (no gaps at cell borders). Check-in starts mid-cell, checkout ends mid-cell.
  // Flat caps at week wraps; rounded caps only at the true start/end so back-to-back stays stay distinct.
  function weekBars(weekStart, rows, multi, showWhole) {
    var weekEnd = addDays(weekStart, 6), html = '', laneCount = 0;
    rows.forEach(function (row) {
      var lanes = [];
      row.stays.slice().sort(function (a, b) { return a.start.localeCompare(b.start) || a.end.localeCompare(b.end); }).forEach(function (s) {
        if (s.end < weekStart || s.start > weekEnd) return;
        var startDay = 0, startFrac = 0, capL = false;
        var endDay = 6, endFrac = 1, capR = false;
        if (s.start >= weekStart) {
          startDay = Math.round((Date.parse(s.start) - Date.parse(weekStart)) / 864e5);
          startFrac = 0.53; capL = true;
        }
        if (s.end <= weekEnd) {
          endDay = Math.round((Date.parse(s.end) - Date.parse(weekStart)) / 864e5);
          endFrac = 0.47; capR = true;
        }
        if (endDay + endFrac <= startDay + startFrac) return;
        var a = startDay + startFrac, z = endDay + endFrac, li = 0;
        while (lanes[li] && lanes[li].some(function (o) { return a < o.z && z > o.a; })) li++;
        if (!lanes[li]) lanes[li] = [];
        lanes[li].push({ a: a, z: z });
        var lane = laneCount + li;
        var left = 'calc(' + a + ' * (100% - 6 * var(--gg)) / 7 + ' + startDay + ' * var(--gg))';
        var width = 'calc(' + (z - a) + ' * (100% - 6 * var(--gg)) / 7 + ' + (endDay - startDay) + ' * var(--gg))';
        var p = platform(s.source);
        var kind = s.type === 'closed' ? 'closed' : s.source === 'Blocked' ? 'blocked' : p === 'Airbnb' ? 'airbnb' : p === 'Vrbo' ? 'vrbo' : 'other';
        var whole = isWholeHouse(s.unit) && isBooking(s);
        var cls = 'bar ' + kind + (capL ? ' s' : '') + (capR ? ' e' : '') + (whole ? ' whole-booking' : '');
        var st = '--lane:' + lane + ';left:' + left + ';width:' + width;
        if (s.type !== 'closed') st += ';background:' + segColor(s, row.color);
        var labels = labelCandidates(s, multi, showWhole);
        var id = [s.unit, s.start, s.end, s.source, s.type].join('|');
        var title = (units[s.unit] ? units[s.unit].name + ' · ' : '') + (s.type === 'closed' ? 'Closed' : sourceName(s.source)) + ' · ' + stayTxt(s);
        html += '<div class="' + cls + '" style="' + st + '" data-stay="' + esc(id) + '" data-labels="' + esc(JSON.stringify(labels)) + '" data-source="' + esc(s.type === 'closed' ? 'Closed' : sourceName(s.source)) + '" title="' + esc(title) + '"><span class="barlabel">' + esc(labels[0][0]) + '</span></div>';
      });
      laneCount += lanes.length;
    });
    return { html: html, count: Math.max(1, laneCount) };
  }

  var measureCanvas = document.createElement('canvas');
  function fitLabels() {
    var ctx = measureCanvas.getContext('2d');
    if (!ctx) return;
    document.querySelectorAll('#cals .cal[data-k]').forEach(function (cal) {
      var bars = Array.prototype.slice.call(cal.querySelectorAll('.bar[data-labels]'));
      var failed = [];

      function choose(bar, width) {
        var candidates = JSON.parse(bar.getAttribute('data-labels'));
        var pad = 6;
        var availW = width - pad, availH = bar.clientHeight - 2;
        var family = getComputedStyle(bar).fontFamily;
        var base = window.innerWidth < 600 ? 11 : 12;
        var sizes = [base, base - 1, 10];
        var best = null;
        for (var j = 0; j < sizes.length; j++) {
          var size = sizes[j];
          ctx.font = '700 ' + size + 'px ' + family;
          for (var i = 0; i < candidates.length; i++) {
            var lines = candidates[i];
            if (lines.length * (size + 1) > availH + 1) continue;
            var w = Math.max.apply(null, lines.map(function (t) { return ctx.measureText(t).width; }));
            if (w <= availW) return { lines: lines, size: size, scale: 1, fits: true };
            var scale = availW / w;
            if (size === 10 && (!best || scale > best.scale)) best = { lines: lines, size: size, scale: scale, fits: false };
          }
        }
        if (best && best.scale >= 0.85) { best.fits = true; return best; }
        return best || { lines: [bar.getAttribute('data-source')], size: 10, scale: 0.5, fits: false };
      }

      bars.forEach(function (bar) {
        var chosen = choose(bar, bar.clientWidth);
        setLabel(bar.querySelector('.barlabel'), chosen);
        bar.classList.remove('continued');
        if (!chosen.fits) failed.push(bar);
      });

      failed.forEach(function (bar) {
        var week = bar.parentElement, wr = week.getBoundingClientRect(), br = bar.getBoundingClientRect();
        var leftLimit = wr.left, rightLimit = wr.right;
        Array.prototype.forEach.call(week.querySelectorAll('.bar'), function (o) {
          if (o === bar || o.style.getPropertyValue('--lane') !== bar.style.getPropertyValue('--lane')) return;
          var r = o.getBoundingClientRect();
          if (r.right <= br.left + 1) leftLimit = Math.max(leftLimit, r.right + 2);
          if (r.left >= br.right - 1) rightLimit = Math.min(rightLimit, r.left - 2);
        });

        // Give a short week-edge fragment room for a full label, using free space
        // within its check-in or checkout day whenever possible.
        var cell = (wr.width + 2) / 7;
        var maxExtra = cell * 0.55;
        if (bar.classList.contains('s')) leftLimit = Math.max(leftLimit, br.left - maxExtra);
        else leftLimit = br.left;
        if (bar.classList.contains('e')) rightLimit = Math.min(rightLimit, br.right + maxExtra);
        else rightLimit = br.right;
        leftLimit = Math.min(leftLimit, br.left);
        rightLimit = Math.max(rightLimit, br.right);

        var freeLeft = br.left - leftLimit, freeRight = rightLimit - br.right;
        var maxWidth = br.width + freeLeft + freeRight;
        var label = bar.querySelector('.barlabel');
        var chosen = choose(bar, maxWidth);
        if (chosen.fits) {
          var lo = br.width, hi = maxWidth;
          for (var i = 0; i < 12; i++) {
            var mid = (lo + hi) / 2;
            if (choose(bar, mid).fits) hi = mid; else lo = mid;
          }
          var extra = Math.min(maxWidth - br.width, hi - br.width + 1);
          var takeLeft = Math.min(freeLeft, extra);
          var takeRight = Math.min(freeRight, extra - takeLeft);
          bar.style.left = (br.left - wr.left - takeLeft) + 'px';
          bar.style.width = (br.width + takeLeft + takeRight) + 'px';
          setLabel(label, choose(bar, bar.clientWidth));
          return;
        }

        // Back-to-back stays can leave two short fragments on the same day.
        // Borrow space from an adjacent bar only if that bar's label still fits.
        function minimumWidth(b) {
          var lo = 0, hi = Math.max(b.getBoundingClientRect().width, 200);
          for (var j = 0; j < 14; j++) {
            var mid = (lo + hi) / 2;
            if (choose(b, mid).fits) hi = mid; else lo = mid;
          }
          return hi + 2;
        }
        var needed = minimumWidth(bar);
        var neighbors = Array.prototype.filter.call(week.querySelectorAll('.bar'), function (o) {
          return o !== bar && o.style.getPropertyValue('--lane') === bar.style.getPropertyValue('--lane');
        });
        var borrowed = false;
        neighbors.forEach(function (o) {
          if (borrowed) return;
          var or = o.getBoundingClientRect();
          var onRight = or.left >= br.right - 1;
          var onLeft = or.right <= br.left + 1;
          if (!onRight && !onLeft) return;
          // Only consider the nearest neighbor in each direction.
          var between = neighbors.some(function (n) {
            if (n === o) return false;
            var nr = n.getBoundingClientRect();
            return onRight ? nr.left >= br.right - 1 && nr.left < or.left : nr.right <= br.left + 1 && nr.right > or.right;
          });
          if (between) return;
          var extraNeeded = needed - br.width;
          var gap = Math.max(0, onRight ? or.left - br.right - 2 : br.left - or.right - 2);
          var surplus = Math.max(0, or.width - minimumWidth(o));
          if (gap + surplus < extraNeeded) return;
          var shrink = Math.max(0, extraNeeded - gap);
          if (onRight) {
            o.style.left = (or.left - wr.left + shrink) + 'px';
            o.style.width = (or.width - shrink) + 'px';
            bar.style.width = needed + 'px';
          } else {
            o.style.width = (or.width - shrink) + 'px';
            bar.style.left = (br.left - wr.left - extraNeeded) + 'px';
            bar.style.width = needed + 'px';
          }
          setLabel(o.querySelector('.barlabel'), choose(o, o.clientWidth));
          setLabel(label, choose(bar, bar.clientWidth));
          borrowed = true;
        });
        if (borrowed) return;

        var id = bar.getAttribute('data-stay');
        var sibling = bars.some(function (o) {
          return o !== bar && o.getAttribute('data-stay') === id && failed.indexOf(o) < 0;
        });
        if (sibling) {
          label.textContent = '';
          bar.classList.add('continued');
          return;
        }

        // Last resort for an isolated fragment: show the platform name in full,
        // using additional free space if the neighboring days allow it.
        var src = bar.getAttribute('data-source');
        var lines = bar.classList.contains('whole-booking') ? ['Whole', 'House'] : [src];
        ctx.font = '700 10px ' + getComputedStyle(bar).fontFamily;
        var need = Math.max.apply(null, lines.map(function (t) { return ctx.measureText(t).width; })) + 8;
        var hardLeft = wr.left, hardRight = wr.right;
        Array.prototype.forEach.call(week.querySelectorAll('.bar'), function (o) {
          if (o === bar || o.style.getPropertyValue('--lane') !== bar.style.getPropertyValue('--lane')) return;
          var r = o.getBoundingClientRect();
          if (r.right <= br.left + 1) hardLeft = Math.max(hardLeft, r.right + 2);
          if (r.left >= br.right - 1) hardRight = Math.min(hardRight, r.left - 2);
        });
        var extra2 = Math.max(0, need - br.width);
        var l2 = Math.min(extra2, Math.max(0, br.left - hardLeft));
        var r2 = Math.min(extra2 - l2, Math.max(0, hardRight - br.right));
        bar.style.left = (br.left - wr.left - l2) + 'px';
        bar.style.width = (br.width + l2 + r2) + 'px';
        setLabel(label, { lines: lines, size: 10, scale: Math.min(1, (bar.clientWidth - 4) / (need - 8)) });
      });
    });
  }
  function setLabel(label, chosen) {
    label.innerHTML = chosen.lines.map(function (t) { return '<span>' + esc(t) + '</span>'; }).join('');
    label.style.fontSize = chosen.size + 'px';
    label.style.lineHeight = (chosen.size + 1) + 'px';
    label.style.transform = chosen.scale < 1 ? 'scaleX(' + Math.max(0.1, chosen.scale) + ')' : '';
  }

  function monthHtml(key, pid, title, sub, color, legend, rows, sameSpace, multi, showWhole) {
    var today = todayNY(), m = months[pid] || today.slice(0, 7);
    var first = m + '-01', dow = new Date(first + 'T12:00:00Z').getUTCDay(), start = addDays(first, -dow);
    var h = '<div class="cal" data-p="' + pid + '" data-k="' + esc(key) + '"' + (color ? ' style="border-top:6px solid ' + color + '"' : '') + '>' +
      '<div class="calhead"><button class="nav" data-nav="-1" aria-label="Previous month">‹</button><h3>' + title + '<small>' + esc(sub) + ' · ' + fmt(first, { month: 'long', year: 'numeric' }) + '</small></h3><button class="nav" data-nav="1" aria-label="Next month">›</button></div>';
    if (m !== today.slice(0, 7)) h += '<div style="text-align:center"><button class="todaybtn" data-nav="0">Back to this month</button></div>';
    h += '<div class="legend">' + legend + '<span>🧹 cleaning</span><span><i class="sw" style="box-shadow:inset 0 0 0 2px #dc2626"></i>same-day</span><span><i class="sw closed"></i>closed</span></div>';
    h += '<div class="grid"><div class="dows">' + ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(function (x) { return '<div class="dow">' + x + '</div>'; }).join('') + '</div>';
    for (var w = 0; w < 6; w++) {
      var ws = addDays(start, w * 7);
      if (w === 5 && ws.slice(0, 7) !== m) break;
      var bars = weekBars(ws, rows, multi, showWhole);
      h += '<div class="week" style="--lanes:' + bars.count + '"><div class="weekdays">';
      for (var i = 0; i < 7; i++) {
        var d = addDays(ws, i);
        var info = dayInfo(d, rows, sameSpace);
        var cls = 'day' + (d.slice(0, 7) !== m ? ' out' : '') + (d === today ? ' today' : '') + (info.turn ? ' turn' : '') + (selected[key] === d ? ' sel' : '');
        h += '<div class="' + cls + '" data-d="' + d + '"><div class="dn"><span>' + Number(d.slice(8)) + '</span>' + (info.brooms ? '<span class="broom">🧹</span>' : '') + '</div><div class="rowspace"></div></div>';
      }
      h += '</div><div class="lanes" aria-hidden="true">' + bars.html + '</div></div>';
    }
    h += '</div>';
    var sd = selected[key];
    if (sd) {
      var inf = dayInfo(sd, rows, sameSpace);
      h += '<div class="detail"><b>' + nice(sd) + '</b>' + (inf.turn ? ' <span class="pill" style="background:#dc2626;color:#fff">SAME-DAY TURNOVER</span>' : '') + (inf.lines.length ? '<ul><li>' + inf.lines.join('</li><li>') + '</li></ul>' : '<div>Nothing scheduled.</div>') + '</div>';
    }
    return h + '</div>';
  }

  function feedStays(f) {
    return f.events.map(function (e) {
      var n = Math.round((Date.parse(e.end) - Date.parse(e.start)) / 864e5);
      return { unit: f.unit, start: e.start, end: e.end, type: e.kind === 'blocked' && n > 14 ? 'closed' : 'stay', source: e.kind === 'blocked' ? 'Blocked' : f.source };
    });
  }

  function isCampFloor(id) { return id === 'camp-up' || id === 'camp-down'; }
  function isBooking(s) { return s.type === 'stay' && s.source !== 'Blocked'; }

  function unitEvents(uid) {
    var out = [], seen = {};
    (data.feedCals || []).forEach(function (f) {
      if (f.unit !== uid || !f.active) return;
      feedStays(f).forEach(function (s) {
        var category = s.type === 'closed' ? 'closed' : s.source === 'Blocked' ? 'blocked' : 'booking';
        var k = [s.unit, s.start, s.end, category].join('|');
        if (!seen[k]) { seen[k] = true; out.push(s); }
      });
    });
    return out;
  }

  // Display-only: remove blocked mirrors when the actual reservation is on this calendar.
  function hideMirrors(list, displayed) {
    return list.filter(function (b) {
      if (b.source !== 'Blocked' || b.type === 'closed') return true;
      var rel = displayed.filter(function (r) {
        return isBooking(r) && units[b.unit] && units[r.unit] && related(units[b.unit], units[r.unit]) && r.start < b.end && r.end > b.start;
      });
      if (!rel.length) return true;
      var uncovered = [];
      for (var d = b.start; d < b.end; d = addDays(d, 1)) {
        if (!rel.some(function (r) { return r.start <= d && d < r.end; })) uncovered.push(d);
      }
      var n = Math.round((Date.parse(b.end) - Date.parse(b.start)) / 864e5);
      var covered = !uncovered.length || (uncovered.length === 1 && n > 1 && (uncovered[0] === b.start || uncovered[0] === addDays(b.end, -1)));
      return !covered;
    });
  }

  function calendarLegend(rows, showWhole, wholeName) {
    var h = '<span><i class="sw airbnb"></i>Airbnb</span><span><i class="sw vrbo"></i>VRBO</span>';
    if (showWhole) h += '<span><i class="sw whole-booking"></i>Whole House (' + esc(wholeName || 'Grand Gathering') + ')</span>';
    var other = rows.some(function (r) { return r.stays.some(function (s) { return isBooking(s) && platform(s.source) !== 'Airbnb' && platform(s.source) !== 'Vrbo'; }); });
    if (other) h += '<span><i class="sw other"></i>Other booking</span>';
    return h + '<span><i class="sw blocked"></i>blocked</span>';
  }

  function unitCalendar(uid) {
    var u = units[uid], own = unitEvents(uid);
    var wholeId = wholeForFloor(uid);
    var showWhole = wholeId !== null;
    var whole = showWhole && units[wholeId] ? unitEvents(wholeId).filter(isBooking) : [];
    var displayed = own.concat(whole);
    own = hideMirrors(own, displayed);
    var rows = [{ color: u.color, name: u.short, unit: uid, stays: own }];
    if (showWhole && units[wholeId]) rows.push({ color: units[wholeId].color, name: 'Whole House', unit: wholeId, stays: whole });
    var title = uid === 'camp-whole' ? 'Whole House' : u.prop === 'camp' ? u.short : u.name;
    if (u.prop === 'marblehead') title = marbleTabs().filter(function (x) { return x[0] === uid; })[0][1];
    var sub = uid === 'camp-whole' ? 'Camp Street – Grand Gathering Estate' : u.prop === 'camp' ? 'Camp Street' : u.propName;
    return monthHtml('u:' + uid, 'u:' + uid, esc(title), sub, '#0f766e', calendarLegend(rows, u.prop === 'camp' || u.prop === 'marblehead', u.prop === 'marblehead' ? 'Keepers' : 'Grand Gathering'), rows, function (s, d) {
      return rows.some(function (r) { return r.stays.some(function (o) {
        return o.type === 'stay' && o.start === d && units[o.unit] && units[s.unit] && related(units[s.unit], units[o.unit]);
      }); });
    }, false, showWhole);
  }

  function renderCals() {
    var html = '';
    data.properties.forEach(function (p) {
      if (p.id === 'camp') {
        ['camp-up', 'camp-down', 'camp-whole'].forEach(function (uid) {
          if (!units[uid] || (filter !== 'all' && filter !== 'unit:' + uid && filter !== 'camp')) return;
          var name = uid === 'camp-whole' ? 'Whole House' : units[uid].short;
          html += '<div class="prophead"><h3>' + esc(name) + '</h3></div>' + unitCalendar(uid);
        });
        return;
      }
      if (p.id === 'marblehead') {
        marbleTabs().forEach(function (x) {
          var uid = x[0];
          if (!units[uid] || (filter !== 'all' && filter !== 'unit:' + uid && filter !== 'marblehead')) return;
          html += '<div class="prophead"><h3>' + esc(x[1]) + '</h3></div>' + unitCalendar(uid);
        });
        return;
      }
      if (filter !== 'all' && filter !== p.id) return;
      var feeds = (data.feedCals || []).filter(function (f) { return f.property === p.id; });
      var act = feeds.filter(function (f) { return f.active; });
      var activeIds = p.units.filter(function (u) { return act.some(function (f) { return f.unit === u.id; }); }).map(function (u) { return u.id; });
      html += '<div class="prophead"><h3>' + esc(p.name) + '</h3></div>';
      if (!act.length) html += '<div class="cal placeholder"><b>Combined</b><div class="note">No calendar links added yet for ' + esc(p.name) + '.</div></div>';
      else if (activeIds.length > 1 && p.id !== 'jackson') {
        var displayed = [];
        activeIds.forEach(function (uid) { displayed = displayed.concat(unitEvents(uid)); });
        var crow = activeIds.map(function (uid) {
          return { color: units[uid].color, name: units[uid].short, unit: uid, stays: hideMirrors(unitEvents(uid), displayed) };
        });
        html += monthHtml('c:' + p.id, p.id, 'Combined', p.name + ' – all listings', '#0f766e', calendarLegend(crow, false), crow, function (s, d) {
          return crow.some(function (r) { return r.stays.some(function (o) { return o.type === 'stay' && o.start === d && units[o.unit] && units[s.unit] && related(units[s.unit], units[o.unit]); }); });
        }, true, false);
      }
      activeIds.forEach(function (uid) { html += unitCalendar(uid); });
      var missing = {};
      feeds.forEach(function (f) {
        if (activeIds.indexOf(f.unit) >= 0 || missing[f.unit]) return;
        missing[f.unit] = true;
        html += '<div class="cal placeholder"><b>' + esc(f.label.replace(/^(Airbnb|VRBO|Vrbo)\s*/i, '') || p.name) + '</b> <span class="note">· ' + esc(p.name) + '</span><div class="note">📎 Calendar link not added yet</div></div>';
      });
    });
    var c = el('cals');
    c.innerHTML = html;
    fitLabels();
    c.querySelectorAll('.cal[data-k]').forEach(function (cal) {
      var pid = cal.getAttribute('data-p'), key = cal.getAttribute('data-k'), x0 = null, y0 = null;
      cal.onclick = function (e) {
        var n = e.target.closest('[data-nav]');
        if (n) { shift(pid, Number(n.getAttribute('data-nav'))); return; }
        var d = e.target.closest('.day');
        if (d) { var v = d.getAttribute('data-d'); selected[key] = selected[key] === v ? null : v; renderCals(); }
      };
      cal.addEventListener('touchstart', function (e) { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
      cal.addEventListener('touchend', function (e) {
        if (x0 === null) return; var dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) shift(pid, dx < 0 ? 1 : -1);
      }, { passive: true });
    });
  }
  function feedProp(f) { return f.property; }
  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { if (data) renderCals(); }, 150);
  });
  function shift(pid, k) {
    if (k === 0) { months[pid] = todayNY().slice(0, 7); }
    else { var d = new Date((months[pid] || todayNY().slice(0, 7)) + '-15T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() + k); months[pid] = d.toISOString().slice(0, 7); }
    Object.keys(selected).forEach(function (k2) { selected[k2] = null; }); renderCals();
  }
  function render() { if (!data) return; index(); renderHeader(); renderFilters(); renderList(); renderCals(); if (window.Pay) Pay.render(); }
  window.App = { get data() { return data; }, get units() { return units; }, todayNY: todayNY, addDays: addDays, fmt: fmt, nice: nice, esc: esc, render: render, renderList: renderList, renderCals: renderCals };

  function refresh() {
    fetch('data.json?t=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (d && (!data || d.generatedAt >= data.generatedAt)) { data = d; render(); }
    }).catch(function () {}).then(renderHeader);
    if (window.Pay) Pay.load();
  }

  if (window.Pay) Pay.init();
  render();
  refresh();
  setInterval(refresh, 10 * 60 * 1000);
  setInterval(function () { if (data) { renderHeader(); } }, 60 * 1000);
  var lastDay = todayNY();
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { if (todayNY() !== lastDay) { lastDay = todayNY(); render(); } refresh(); } });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(function () {});
})();
