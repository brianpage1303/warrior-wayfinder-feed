/**
 * Downloads VA outreach events from https://discover.va.gov/events/ (its public
 * WordPress REST list) and turns them into the feed's `vaEvents` rows.
 *
 * - Every page must load, and the row count must match VA's own total, or the
 *   whole download counts as failed (the caller then keeps the previous list).
 * - Keeps only events with a real start date whose last day is today or later
 *   (America/New_York).
 * - Merges duplicates: same day, start time, ZIP, and street (or same title).
 * - Trims each event to what the app shows. Nothing is made up; rows without a
 *   map point get their ZIP's Census center, or none.
 */

export const VA_EVENTS_API = 'https://discover.va.gov/events/wp-json/wp/v2/events';
const UA = 'WarriorWayfinderFeed/1.0 (+https://github.com/brianpage1303/warrior-wayfinder-feed)';
const FIELDS = 'id,link,title,excerpt,modified,meta_box';
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

export function decodeHtml(text) {
  return String(text ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

function realDate(value) {
  const m = DATE_RE.exec(String(value ?? '').trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  if (y < 2020 || y > 2100) return null;
  return m[0];
}

export function etToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function clock(hhmm) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm ?? '').trim());
  if (!m) return null;
  let h = Number(m[1]);
  if (h > 23 || Number(m[2]) > 59) return null;
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${m[2]} ${ampm}`;
}

const ZONES = new Set(['ET', 'CT', 'MT', 'PT', 'AKT', 'HT', 'HST', 'AST', 'ChT', 'SST']);

function timeText(meta) {
  const start = clock(meta.e_start_time);
  if (!start) return undefined;
  const end = clock(meta.e_end_time);
  const zone = String(meta.event_time_zone ?? '').trim();
  const span = end && end !== start ? `${start} – ${end}` : start;
  return ZONES.has(zone) ? `${span} ${zone}` : span;
}

function num(v) {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').trim());
  return String(v ?? '').trim() !== '' && Number.isFinite(n) ? n : null;
}

function clip(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,.;:–—-]+$/, '')}…`;
}

const squash = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** One raw REST row -> feed row, or null if it can't be shown honestly. */
export function normalizeVaEvent(raw, { today, zipPoint }) {
  const meta = raw?.meta_box ?? {};
  const date = realDate(meta.e_start_date);
  if (!date) return null;
  let endDate = realDate(meta.e_end_date) ?? date;
  if (endDate < date) endDate = date;
  if (endDate < today) return null;

  const title = decodeHtml(raw?.title?.rendered).replace(/\s*\(Discover\)\s*$/i, '').trim();
  const url = String(raw?.link ?? '');
  if (!title || !url.startsWith('https://discover.va.gov/')) return null;

  const state = String(meta.event_location_state ?? '').trim().toUpperCase();
  const city = decodeHtml(meta.event_location_city);
  const virtual = String(meta.is_virtual) === '1';
  if (!/^[A-Z]{2}$/.test(state)) return null;

  const zipMatch = /^\d{5}/.exec(String(meta.event_location_zip ?? '').trim());
  const zip = zipMatch ? zipMatch[0] : undefined;

  let lat = num(meta.event_location_map?.latitude) ?? num(meta.event_lat);
  let lng = num(meta.event_location_map?.longitude) ?? num(meta.event_long);
  if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) {
    const p = zip ? zipPoint(zip) : null;
    lat = p ? p.latitude : null;
    lng = p ? p.longitude : null;
  }

  const venue = [decodeHtml(meta.event_location_name), decodeHtml(meta.event_location_building)]
    .filter(Boolean)
    .join(', ');
  const street = decodeHtml(meta.event_location_street);

  const noTag = (t) => t.replace(/\s*\(Discover\)\s*/gi, ' ').trim();
  const lede = noTag(decodeHtml(meta.event_lede));
  const excerpt = noTag(decodeHtml(raw?.excerpt?.rendered));
  const summaryRaw = lede && squash(lede) !== squash(title) ? lede : excerpt;
  const summary = summaryRaw && squash(summaryRaw) !== squash(title) ? clip(summaryRaw, 280) : '';

  const sponsorName = decodeHtml(meta.sponsor_information?.sponsor_name);
  const sponsor = String(meta.va_sponsored_event) !== '1' && sponsorName ? sponsorName : '';

  const row = {
    id: `va-${raw.id}`,
    title,
    date,
    ...(endDate !== date ? { endDate } : {}),
    ...(timeText(meta) ? { time: timeText(meta) } : {}),
    ...(venue ? { venue } : {}),
    ...(street ? { street } : {}),
    city,
    state,
    ...(zip ? { zip } : {}),
    ...(lat != null && lng != null ? { lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5 } : {}),
    ...(summary ? { summary } : {}),
    ...(sponsor ? { sponsor } : {}),
    ...(virtual ? { virtual: true } : {}),
    url,
  };
  return { row, modified: String(raw.modified ?? ''), startTime: String(meta.e_start_time ?? '') };
}

/** Same day + start time + place = same event. Keeps the most recently edited copy. */
export function mergeDuplicates(items) {
  const byKey = new Map();
  for (const item of items) {
    const r = item.row;
    const where = squash(r.street) ? `${r.zip ?? ''}|${squash(r.street)}` : `${squash(r.city)}|${squash(r.title)}`;
    const key = `${r.date}|${item.startTime}|${r.state}|${where}`;
    const prev = byKey.get(key);
    if (!prev || item.modified > prev.modified) byKey.set(key, item);
  }
  return [...byKey.values()].map((i) => i.row);
}

async function getJson(url, attempts = 3) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': UA },
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return { data: await res.json(), headers: res.headers };
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastError;
}

/** Downloads and cleans VA's whole list. Throws if anything is off. */
export async function fetchVaEvents({ zipPoint, now = new Date() }) {
  const raw = [];
  let totalPages = 1;
  let total = 0;
  for (let page = 1; page <= totalPages; page++) {
    const url = `${VA_EVENTS_API}?per_page=100&page=${page}&orderby=id&order=desc&_fields=${FIELDS}`;
    const { data, headers } = await getJson(url);
    if (!Array.isArray(data)) throw new Error(`Page ${page} was not a list`);
    if (page === 1) {
      totalPages = Number(headers.get('x-wp-totalpages'));
      total = Number(headers.get('x-wp-total'));
      if (!Number.isInteger(totalPages) || totalPages < 1 || totalPages > 200) {
        throw new Error(`Unexpected page count: ${headers.get('x-wp-totalpages')}`);
      }
    }
    raw.push(...data);
  }
  if (total < 100 || raw.length < total * 0.98) {
    throw new Error(`Only got ${raw.length} of ${total} VA events`);
  }
  const seen = new Set();
  const unique = raw.filter((r) => r && !seen.has(r.id) && seen.add(r.id));
  const today = etToday(now);
  const items = unique.map((r) => normalizeVaEvent(r, { today, zipPoint })).filter(Boolean);
  const rows = mergeDuplicates(items).sort(
    (a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title)
  );
  return {
    rows,
    stats: { downloaded: unique.length, upcoming: items.length, published: rows.length },
  };
}

/** The previous list minus anything that has ended. */
export function pruneEnded(rows, now = new Date()) {
  const today = etToday(now);
  return (Array.isArray(rows) ? rows : []).filter(
    (r) => r && typeof r.date === 'string' && (r.endDate ?? r.date) >= today
  );
}

/* ------------------------------------------------------------------------- *
 * VA health care system calendars on www.va.gov (added for the 1.0.4 feed).
 *
 * www.va.gov/sitemap-nb.xml lists every "<system>/events/" page (about 140).
 * Each page embeds that system's full event list as JSON (Next.js
 * __NEXT_DATA__ -> serializedResource.data.events), with start/end times,
 * time zone, and address. We turn each dated occurrence inside the horizon
 * into its own `vaEvents` row, in the same shape 1.0.4 already reads.
 *
 * - Online events are left out: 1.0.4 lists by distance and can't show them
 *   honestly yet.
 * - Long-running notices are left out: anything one occurrence of which spans
 *   more than MAX_SPAN_HOURS, or titled like a relocation/closure/notice.
 * - One row per event per day (some flu clinics list several slots a day).
 * - If too many pages fail, the whole download counts as failed and the
 *   caller keeps the previous va.gov rows.
 * ------------------------------------------------------------------------- */

export const VA_GOV_SITEMAP = 'https://www.va.gov/sitemap-nb.xml';
export const VA_GOV_ID_PREFIX = 'va-gov-';
export const HORIZON_DAYS = 60;
const MAX_SPAN_HOURS = 72;
const NOTICE_RE = /\b(relocat\w*|closures?|closed|closing|notices?|construction|outages?)\b|\bcalendar\s*:/i;
const LISTING_RE = /^https:\/\/www\.va\.gov\/[a-z0-9-]+\/events\/$/;
const ZONE_ABBR = {
  'America/New_York': 'ET', 'America/Detroit': 'ET', 'America/Indiana/Indianapolis': 'ET',
  'America/Chicago': 'CT', 'America/Denver': 'MT', 'America/Boise': 'MT', 'America/Phoenix': 'MT',
  'America/Los_Angeles': 'PT', 'America/Anchorage': 'AKT', 'Pacific/Honolulu': 'HT',
  'America/Puerto_Rico': 'AST', 'Pacific/Guam': 'ChT', 'Pacific/Pago_Pago': 'SST',
};

async function getText(url, attempts = 3) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(45000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return await res.text();
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastError;
}

function localParts(epochSec, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit', hour12: true,
  }).formatToParts(new Date(epochSec * 1000));
  const get = (t) => parts.find((p) => p.type === t)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    clock: `${get('hour')}:${get('minute')} ${get('dayPeriod').toUpperCase()}`,
  };
}

function addDays(iso, n) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const clean = (v) => decodeHtml(v ?? '');

/**
 * Dated occurrences as { value, endValue, timezone } (epoch seconds).
 * New format (Oct 2026): ev.occurrences = [[start, end], ...] with one ev.timezone.
 * Also accepts occurrence objects ({ value/start, endValue/end, timezone }).
 * Old format: ev.datetimes = [{ value, endValue, timezone }].
 */
export function eventTimes(ev) {
  const out = [];
  const asNum = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  if (Array.isArray(ev?.occurrences)) {
    for (const o of ev.occurrences) {
      let value;
      let endValue;
      let timezone = ev.timezone;
      if (Array.isArray(o)) [value, endValue] = [asNum(o[0]), asNum(o[1])];
      else if (o && typeof o === 'object') {
        value = asNum(o.value ?? o.start ?? o.startValue);
        endValue = asNum(o.endValue ?? o.end ?? o.value ?? o.start);
        timezone = o.timezone ?? ev.timezone;
      }
      if (!Number.isFinite(value)) continue;
      if (!Number.isFinite(endValue) || endValue < value) endValue = value;
      out.push({ value, endValue, timezone });
    }
  }
  if (!out.length && Array.isArray(ev?.datetimes)) {
    for (const d of ev.datetimes) {
      if (Number.isFinite(d?.value) && Number.isFinite(d?.endValue ?? d?.value)) {
        out.push({ value: d.value, endValue: d.endValue ?? d.value, timezone: d.timezone ?? ev.timezone });
      }
    }
  }
  return out;
}

/**
 * The event's VA facility ({ title, address }) or null.
 * New format: ev.facility is an index into the page's data.facilities (resolved
 * by fetchVaGovEvents into ev.facility as an object); old: ev.facilityLocation.entity.
 */
function eventFacility(ev) {
  const f = ev?.facility;
  if (f && typeof f === 'object') return f.entity ?? f;
  return ev?.facilityLocation?.entity ?? null;
}

/** One va.gov event -> its rows inside [today, today + HORIZON_DAYS]. Also tallies what was skipped. */
export function vaGovEventRows(ev, { today, zipPoint, skipped }) {
  const path = String(ev?.entityUrl?.path ?? '');
  const m = /^\/[a-z0-9-]+\/events\/(\d+)$/.exec(path);
  const title = clean(ev?.title);
  if (!m || !title) return (skipped.malformed++, []);
  const last = addDays(today, HORIZON_DAYS);
  const times = eventTimes(ev);
  const inWindow = times.filter((d) => {
    const tz = ZONE_ABBR[d.timezone] ? d.timezone : 'America/New_York';
    const end = localParts(d.endValue ?? d.value, tz).date;
    const start = localParts(d.value, tz).date;
    return end >= today && start <= last;
  });
  if (!inWindow.length) return [];

  if (ev.locationType === 'online') return (skipped.online++, []);
  if (NOTICE_RE.test(title)) return (skipped.notice.add(title), []);
  if (inWindow.some((d) => ((d.endValue ?? d.value) - d.value) / 3600 > MAX_SPAN_HOURS)) {
    return (skipped.longRunning.add(title), []);
  }

  const fac = eventFacility(ev);
  const own = ev.address ?? {};
  const addr = own.locality || own.addressLine1 ? own : fac?.address ?? {};
  const state = String(addr.administrativeArea ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(state)) return (skipped.noAddress++, []);
  const city = clean(addr.locality);
  const zipMatch = /^\d{5}/.exec(String(addr.postalCode ?? '').trim());
  const zip = zipMatch ? zipMatch[0] : undefined;
  const street = [clean(addr.addressLine1), clean(addr.addressLine2)].filter(Boolean).join(', ');
  const room = clean(ev.locationHumanReadable);
  const venue = [ev.locationType === 'facility' ? clean(fac?.title) : '', room]
    .filter(Boolean)
    .filter((v, i, a) => a.indexOf(v) === i)
    .join(', ');
  const p = zip ? zipPoint(zip) : null;
  const descr = clean(ev.description);
  const summary = descr && squash(descr) !== squash(title) ? clip(descr, 280) : '';
  const url = `https://www.va.gov${path}`;

  const byDay = new Map();
  for (const d of inWindow.sort((a, b) => a.value - b.value)) {
    const tz = ZONE_ABBR[d.timezone] ? d.timezone : null;
    const s = localParts(d.value, tz ?? 'America/New_York');
    const e = localParts(d.endValue ?? d.value, tz ?? 'America/New_York');
    if (s.date < today && e.date < today) continue;
    if (byDay.has(s.date)) continue; // several slots that day: keep the first
    const span = e.clock && e.clock !== s.clock ? `${s.clock} – ${e.clock}` : s.clock;
    byDay.set(s.date, {
      id: `${VA_GOV_ID_PREFIX}${m[1]}-${s.date}`,
      title,
      date: s.date,
      ...(e.date > s.date ? { endDate: e.date } : {}),
      ...(tz ? { time: `${span} ${ZONE_ABBR[tz]}` } : {}),
      ...(venue ? { venue } : {}),
      ...(street ? { street } : {}),
      city,
      state,
      ...(zip ? { zip } : {}),
      ...(p ? { lat: Math.round(p.latitude * 1e5) / 1e5, lng: Math.round(p.longitude * 1e5) / 1e5 } : {}),
      ...(summary ? { summary } : {}),
      url,
    });
  }
  return [...byDay.values()];
}

/** Crawls every va.gov health care system events page. Throws if the crawl looks broken. */
export async function fetchVaGovEvents({ zipPoint, now = new Date(), concurrency = 3 }) {
  const sitemap = await getText(VA_GOV_SITEMAP);
  const pages = [...new Set([...sitemap.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((x) => x[1]))].filter((u) =>
    LISTING_RE.test(u)
  );
  if (pages.length < 100) throw new Error(`Only ${pages.length} va.gov events pages in the sitemap`);

  const events = [];
  const failed = [];
  let next = 0;
  async function worker() {
    while (next < pages.length) {
      const url = pages[next++];
      try {
        const html = await getText(url);
        const start = html.indexOf('{"props":{"pageProps"');
        const end = html.indexOf('</script>', start);
        if (start < 0 || end < 0) throw new Error('no page data');
        const data = JSON.parse(html.slice(start, end))?.props?.pageProps?.serializedResource?.data;
        if (!data) throw new Error('no page data');
        const facilities = Array.isArray(data.facilities) ? data.facilities : [];
        if (Array.isArray(data.events)) {
          for (const ev of data.events) {
            // New format: `facility` is an index into this page's facility list.
            const f = Number.isInteger(ev?.facility) ? facilities[ev.facility] ?? null : ev?.facility;
            events.push(ev && Number.isInteger(ev.facility) ? { ...ev, facility: f } : ev);
          }
        }
      } catch (err) {
        failed.push(`${url} (${err?.message ?? err})`);
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (failed.length > pages.length * 0.05) {
    throw new Error(`${failed.length} of ${pages.length} va.gov events pages failed, e.g. ${failed[0]}`);
  }
  if (events.length < 100) throw new Error(`Only ${events.length} va.gov events found`);

  const today = etToday(now);
  const skipped = { online: 0, noAddress: 0, malformed: 0, notice: new Set(), longRunning: new Set() };
  const seen = new Set();
  const rows = [];
  for (const ev of events) {
    const key = ev?.entityUrl?.path;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    rows.push(...vaGovEventRows(ev, { today, zipPoint, skipped }));
  }
  return {
    rows,
    stats: {
      pages: pages.length,
      failedPages: failed.length,
      events: seen.size,
      rows: rows.length,
      skippedOnline: skipped.online,
      skippedNoAddress: skipped.noAddress,
      skippedNotices: [...skipped.notice],
      skippedLongRunning: [...skipped.longRunning],
    },
  };
}

const words = (s) => new Set(String(s ?? '').toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
function similar(a, b) {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return false;
  let hit = 0;
  for (const w of A) if (B.has(w)) hit++;
  return hit / Math.min(A.size, B.size) >= 0.6;
}

/**
 * Drops va.gov rows that are the same event as a discover.va.gov row: same day,
 * same place (ZIP, or city + state), and a matching title (or same street and start time).
 * The discover.va.gov copy is kept (its id is what 1.0.4 phones already know).
 */
export function dropDiscoverDuplicates(vaGovRows, discoverRows) {
  const byDay = new Map();
  for (const d of discoverRows) {
    const list = byDay.get(d.date) ?? [];
    list.push(d);
    byDay.set(d.date, list);
  }
  const startOf = (t) => (/^\d{1,2}:\d{2} [AP]M/.exec(t ?? '') ?? [''])[0];
  const kept = [];
  const dropped = [];
  for (const r of vaGovRows) {
    const twin = (byDay.get(r.date) ?? []).find((d) => {
      const samePlace =
        d.state === r.state && ((d.zip && r.zip && d.zip === r.zip) || squash(d.city) === squash(r.city));
      if (!samePlace) return false;
      if (similar(d.title, r.title)) return true;
      const sameStreet = squash(d.street) && squash(d.street) === squash(r.street);
      return Boolean(sameStreet && startOf(d.time) && startOf(d.time) === startOf(r.time));
    });
    if (twin) dropped.push({ vaGov: r.title, discover: twin.title, date: r.date });
    else kept.push(r);
  }
  return { kept, dropped };
}
