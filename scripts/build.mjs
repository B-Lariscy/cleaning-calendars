// Builds the cleaner sites. No dependencies (Node 20+).
// Secrets: each feed's URL is read from env var <feed.secret> (mapped from GitHub Actions secrets in the workflow).
// Previous deploy: env PREV_BASE_URL (e.g. https://user.github.io/repo/) used to keep last-good data when a feed fails.
// Local testing: env LOCAL_FEEDS_DIR=/tmp/feeds with files <feed-id>.ics instead of fetching.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/units.json'), 'utf8'));
const OUT = path.join(ROOT, 'dist');
const SITE = path.join(ROOT, 'site');
const LONG_BLOCK_NIGHTS = 14;   // blocked ranges longer than this = "closed", not a guest stay
const KEEP_PAST_DAYS = 45, KEEP_FUTURE_DAYS = 400;

// Feed URLs come from environment variables named after each feed's secret (set in the workflow from GitHub secrets).
const secrets = process.env;
const nowIso = new Date().toISOString();
const todayNY = new Intl.DateTimeFormat('en-CA', { timeZone: cfg.timezone }).format(new Date());

const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const nights = (s, e) => Math.round((Date.parse(e) - Date.parse(s)) / 864e5);
const unitById = Object.fromEntries(cfg.units.map(u => [u.id, u]));
// Marblehead standing rule (Branson): a short Airbnb "blocked" range on the Beacons and/or Limestones feeds is a real
// (Hostaway/direct) turnover and is billable. Both floors blocked with the same checkout date = ONE whole-house Keepers clean;
// only one floor blocked = that unit's clean. Keepers' own block mirrors the floors, so it is ignored for this.
const HW_BLOCK = 'Hostaway-block';
const MARBLE_FLOORS = ['marble-beacons', 'marble-limestones'], MARBLE_WHOLE = 'marble-keepers';

function loadOffPlatform() {
  const p = path.join(ROOT, 'config/off-platform-stays.json');
  if (!fs.existsSync(p)) return [];
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  const out = [];
  for (const s of j.stays || []) {
    if (!s || !s.unit || !s.start || !s.end) continue;
    if (!unitById[s.unit]) { console.log(`[skip] off-platform stay: unknown unit ${s.unit}`); continue; }
    const end = s.end > s.start ? s.end : addDays(s.start, 1);
    out.push({ unit: s.unit, start: s.start, end, kind: 'reserved', source: s.source || 'Hostaway' });
  }
  return out;
}


function parseIcs(text) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const evs = []; let cur = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') cur = {};
    else if (line === 'END:VEVENT') { if (cur) evs.push(cur); cur = null; }
    else if (cur) {
      const i = line.indexOf(':'); if (i < 0) continue;
      const key = line.slice(0, i).split(';')[0].toUpperCase(); const val = line.slice(i + 1);
      if (key === 'DTSTART' || key === 'DTEND') { const m = val.match(/^(\d{4})(\d{2})(\d{2})/); if (m) cur[key] = `${m[1]}-${m[2]}-${m[3]}`; }
      else if (key === 'SUMMARY') cur.SUMMARY = val.trim();
      else if (key === 'STATUS') cur.STATUS = val.trim();
    }
  }
  return evs;
}

// Sanitize: ONLY dates + kind survive. Descriptions, UIDs, names, URLs, phone digits are dropped here.
function sanitize(evs, feed) {
  const out = [];
  for (const e of evs) {
    if (!e.DTSTART) continue;
    if ((e.STATUS || '').toUpperCase() === 'CANCELLED') continue;
    const start = e.DTSTART, end = e.DTEND && e.DTEND > start ? e.DTEND : addDays(start, 1);
    if (end < addDays(todayNY, -KEEP_PAST_DAYS) || start > addDays(todayNY, KEEP_FUTURE_DAYS)) continue;
    const s = (e.SUMMARY || '').toLowerCase();
    const blocked = s.includes('not available') || s.startsWith('blocked') || s.includes('unavailable');
    out.push({ start, end, kind: blocked ? 'blocked' : 'reserved', source: feed.source });
  }
  return out;
}

async function fetchFeed(url) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 30000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36', 'Accept': 'text/calendar,*/*' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const txt = await r.text();
    if (!txt.includes('BEGIN:VCALENDAR')) throw new Error('not an iCal file');
    return txt;
  } finally { clearTimeout(t); }
}

// Previous deploy's cache (last-good feed data + completed-cleanings log). 404 = first deploy.
// Any other failure aborts the build so the completed-cleanings log (used for the pay bill) is never lost.
async function loadPrev(cleanerId) {
  const base = process.env.PREV_BASE_URL;
  if (!base) return null;
  const url = new URL(`${cleanerId}/cache.json?t=${Date.now()}`, base.endsWith('/') ? base : base + '/');
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(url, { headers: { 'Cache-Control': 'no-cache' } });
      if (r.status === 404) return null;
      if (r.ok) return await r.json();
    } catch {}
    await new Promise(res => setTimeout(res, 5000));
  }
  throw new Error(`Could not load previous cache for ${cleanerId}; not deploying to avoid losing history`);
}

const related = (a, b) => a.id === b.id || (a.property === b.property && !a.separate && !b.separate && (a.whole || b.whole));

function billingOut(b) {
  if (!b) return null;
  const out = {};
  if (b.rate != null) out.rate = b.rate;
  if (b.rates && typeof b.rates === 'object') out.rates = b.rates;
  if (b.labels && typeof b.labels === 'object') out.labels = b.labels;
  return Object.keys(out).length ? out : null;
}


function merge(events) {
  // events: {unit, start, end, kind, source}
  const res = events.filter(e => e.kind === 'reserved');
  // drop exact duplicate reservations (same unit+dates from two feeds), prefer Vrbo/Airbnb order as given
  const seen = new Set(); const reserved = [];
  for (const e of res) { const k = `${e.unit}|${e.start}|${e.end}`; if (!seen.has(k)) { seen.add(k); reserved.push(e); } }
  const out = reserved.map(e => ({ ...e, type: 'stay' }));
  const blockedSeen = new Set(); const uncovered = [];
  for (const b of events.filter(e => e.kind === 'blocked')) {
    const bu = unitById[b.unit];
    const n = nights(b.start, b.end);
    if (n > LONG_BLOCK_NIGHTS) { out.push({ unit: b.unit, start: b.start, end: b.end, source: 'Blocked', type: 'closed' }); continue; }
    // Hide if this block just mirrors real reservations on this unit or a linked unit (whole house <-> floors, imported Vrbo).
    const rel = reserved.filter(r => related(bu, unitById[r.unit]) && r.start < b.end && r.end > b.start);
    let covered = false;
    if (rel.length) {
      // nights of the block not covered by related reservations
      let unc = [];
      for (let d = b.start; d < b.end; d = addDays(d, 1)) if (!rel.some(r => r.start <= d && d < r.end)) unc.push(d);
      // tolerate a single prep/buffer night at either edge
      covered = unc.length === 0 || (unc.length === 1 && (unc[0] === b.start || unc[0] === addDays(b.end, -1)) && n > 1);
    }
    if (covered) continue;
    const k = `${b.unit}|${b.start}|${b.end}`; if (blockedSeen.has(k)) continue; blockedSeen.add(k);
    uncovered.push(b);
  }
  // Marblehead: turn uncovered floor blocks into billable turnovers (grouped by checkout date).
  const derived = [];
  const floorBlocks = uncovered.filter(b => MARBLE_FLOORS.includes(b.unit));
  for (const end of [...new Set(floorBlocks.map(b => b.end))]) {
    const at = floorBlocks.filter(b => b.end === end);
    const hasB = at.some(b => b.unit === 'marble-beacons'), hasL = at.some(b => b.unit === 'marble-limestones');
    const start = at.map(b => b.start).sort()[0];
    if (hasB && hasL) derived.push({ unit: MARBLE_WHOLE, start, end, source: HW_BLOCK, type: 'stay' });
    else derived.push({ unit: at[0].unit, start, end, source: HW_BLOCK, type: 'stay' });
  }
  for (const b of uncovered) {
    if (MARBLE_FLOORS.includes(b.unit)) continue;
    // a Keepers block that only mirrors floor blocks already turned into billable stays is replaced by them
    if (b.unit === MARBLE_WHOLE && derived.some(d => d.start < b.end && d.end > b.start)) continue;
    out.push({ unit: b.unit, start: b.start, end: b.end, source: 'Blocked', type: 'stay' });
  }
  out.push(...derived);
  // A floor "Blocked" range identical to a block on the whole house (or vice versa) for an unknown booking: keep only the whole-house one
  const final = out.filter(e => {
    if (e.source !== 'Blocked' || e.type !== 'stay') return true;
    const u = unitById[e.unit]; if (u.whole) return true;
    return !out.some(o => o !== e && o.source === 'Blocked' && o.type === 'stay' && o.start === e.start && o.end === e.end && unitById[o.unit].whole && related(u, unitById[o.unit]));
  });
  return final.sort((a, b) => a.start.localeCompare(b.start) || a.unit.localeCompare(b.unit));
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const f of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, f.name), d = path.join(dst, f.name);
    if (f.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
  }
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  fs.copyFileSync(path.join(SITE, 'root.html'), path.join(OUT, 'index.html'));
  fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
  fs.writeFileSync(path.join(OUT, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
  let problems = 0;
  for (const cl of cfg.cleaners) {
    const prev = await loadPrev(cl.id);
    const props = cfg.properties.filter(p => cl.properties.includes(p.id));
    const feeds = cfg.feeds.filter(f => cl.properties.includes(unitById[f.unit].property));
    const cache = { generatedAt: nowIso, feeds: {} };
    const status = [];
    for (const f of feeds) {
      const url = (secrets[f.secret] || '').trim();
      const local = process.env.LOCAL_FEEDS_DIR && path.join(process.env.LOCAL_FEEDS_DIR, f.id + '.ics');
      if (!url && !(local && fs.existsSync(local))) continue; // not configured yet -> skip silently
      try {
        const txt = local && fs.existsSync(local) ? fs.readFileSync(local, 'utf8') : await fetchFeed(url);
        cache.feeds[f.id] = { unit: f.unit, lastOk: nowIso, events: sanitize(parseIcs(txt), f) };
        status.push({ id: f.id, ok: true, lastOk: nowIso });
        console.log(`[ok]   ${cl.id}/${f.id}: ${cache.feeds[f.id].events.length} events`);
      } catch (err) {
        problems++;
        const p = prev && prev.feeds && prev.feeds[f.id];
        if (p) cache.feeds[f.id] = p;
        status.push({ id: f.id, ok: false, lastOk: p ? p.lastOk : null });
        console.log(`[FAIL] ${cl.id}/${f.id}: ${String(err.message).replace(/https?:\S+/g, '<url>')} — ${p ? 'kept previous data' : 'no previous data'}`);
      }
    }
    // Completed-cleanings log: append-only (kept ~400 days) so pay can be computed even after feeds drop old stays.
    // Do not bill "Blocked" ranges (owner blocks or Hostaway/direct leftovers that only appear as Airbnb blocks).
    // Confirmed off-platform stays are listed in config/off-platform-stays.json and billed with their source (e.g. Hostaway).
    const events = Object.values(cache.feeds).flatMap(c => c.events.map(e => ({ ...e, unit: c.unit })))
      .concat(loadOffPlatform().filter(s => cl.properties.includes(unitById[s.unit].property)));
    const merged = merge(events);
    const completed = ((prev && prev.completed) || []).filter(c => c.end >= addDays(todayNY, -400) && c.source !== 'Blocked');
    // Off-platform stays are config-driven: if one is removed or moved to another unit in config/off-platform-stays.json,
    // drop its logged completed cleaning so a corrected entry is not double-counted. Feed-sourced cleanings are untouched.
    const offNow = loadOffPlatform();
    for (let i = completed.length - 1; i >= 0; i--) {
      const c = completed[i];
      if (c.source !== 'Hostaway') continue; // only config-origin entries; Hostaway-block entries are feed-derived and kept
      if (!offNow.some(o => o.unit === c.unit && o.start === c.start && o.end === c.end)) completed.splice(i, 1);
    }
    for (const s of merged) {
      if (s.type !== 'stay' || s.end > todayNY || s.source === 'Blocked') continue;
      if (completed.some(c => c.unit === s.unit && c.end === s.end)) continue;
      const u = unitById[s.unit];
      // don't double count when a "Blocked" mirror later becomes a labeled booking on a linked unit (or vice versa)
      if (completed.some(c => c.end === s.end && (c.source === 'Blocked' || s.source === 'Blocked') && related(u, unitById[c.unit]))) continue;
      if (s.source === HW_BLOCK) {
        // same checkout already logged for a related unit (e.g. an off-platform Keepers entry, or a floor logged before the other floor appeared)
        const rel = completed.filter(c => c.end === s.end && related(u, unitById[c.unit]));
        if (rel.some(c => c.source !== HW_BLOCK)) continue;           // real/config entry wins: never double-bill
        if (rel.some(c => c.unit === MARBLE_WHOLE)) continue;         // whole-house clean already logged
        for (const c of rel) completed.splice(completed.indexOf(c), 1); // floor-only entry upgraded to whole house
      }
      completed.push({ unit: s.unit, start: s.start, end: s.end, source: s.source });
    }
    completed.sort((a, b) => a.end.localeCompare(b.end));
    cache.completed = completed;
    const activeUnits = new Set(Object.values(cache.feeds).map(c => c.unit));
    const data = {
      generatedAt: nowIso,
      title: cl.title, cleaner: cl.short, timezone: cfg.timezone,
      properties: props.map(p => ({ id: p.id, name: p.name, units: cfg.units.filter(u => u.property === p.id && activeUnits.has(u.id)).map(u => ({ id: u.id, name: u.name, short: u.short, color: u.color, whole: !!u.whole, separate: !!u.separate })) })),
      feedCals: feeds.map(f => ({ id: f.id, label: f.label, unit: f.unit, property: unitById[f.unit].property, color: f.color || unitById[f.unit].color, source: f.source, active: !!cache.feeds[f.id], events: cache.feeds[f.id] ? cache.feeds[f.id].events.map(e => ({ start: e.start, end: e.end, kind: e.kind })) : [] })),
      completed: completed.map(c => ({ unit: c.unit, start: c.start, end: c.end, source: c.source })),
      billing: billingOut(cl.billing),
      gh: { owner: cfg.github.owner, repo: cfg.github.repo, stateBranch: cfg.github.stateBranch, privateRepo: cfg.github.privateRepo },
      page: cl.id,
      allUnits: cfg.units.filter(u => cl.properties.includes(u.property)).map(u => ({ id: u.id, name: `${cfg.properties.find(p => p.id === u.property).name} · ${u.short}` })),
      feeds: status.map(s => ({ ok: s.ok, lastOk: s.lastOk })),
      stays: merge(events).map(e => ({ unit: e.unit, start: e.start, end: e.end, source: e.source, type: e.type }))
    };
    const dir = path.join(OUT, cl.id);
    copyDir(path.join(SITE, 'app'), dir);
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8').replaceAll('__TITLE__', cl.title).replaceAll('__SHORT__', cl.short).replaceAll('__VERSION__', nowIso)
      .replace('/*__DATA__*/null', JSON.stringify(data).replace(/</g, '\\u003c'));
    fs.writeFileSync(path.join(dir, 'index.html'), html);
    const mf = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.webmanifest'), 'utf8'));
    mf.name = cl.title; mf.short_name = `${cl.short}'s Cleanings`;
    fs.writeFileSync(path.join(dir, 'manifest.webmanifest'), JSON.stringify(mf, null, 1));
    fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(data));
    fs.writeFileSync(path.join(dir, 'cache.json'), JSON.stringify(cache));
    fs.writeFileSync(path.join(dir, 'sw.js'), fs.readFileSync(path.join(dir, 'sw.js'), 'utf8').replaceAll('__VERSION__', nowIso));
  }
  console.log(problems ? `Done with ${problems} feed problem(s).` : 'Done, all feeds OK.');
}
main().catch(e => { console.error(String(e && e.message || e).replace(/https?:\S+/g, '<url>')); process.exit(1); });
