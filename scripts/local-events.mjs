/**
 * Upstate SC veteran events from public, machine-readable calendars.
 * Every row comes straight from the host's own calendar; nothing is made up.
 *
 *   - Vets Helping Vets Greenville  (vhvsc.org, The Events Calendar REST API)
 *   - NAMI Greenville veteran groups (namigreenvillesc.org, same API, veteran/military only)
 *   - Clemson University             (events.clemson.edu LiveWhale JSON, veteran/military search)
 *
 * Not machine-readable (checked 2026-11-29), so not included automatically:
 * Upstate Warrior Solution (its /events page is a newsletter sign-up; events are on Facebook),
 * American Legion Post 3, Brushy Mountain, Upstate Salute, county government calendars.
 */
import { decodeHtml } from './va-events.mjs';
import { zipPoint, distanceMiles } from './geo.mjs';

const UA = 'WarriorWayfinderFeed/1.0 (+https://github.com/brianpage1303/warrior-wayfinder-feed)';
export const LOCAL_HORIZON_DAYS = 90;
export const LOCAL_ID_PREFIXES = ['vhv-cal-', 'nami-cal-', 'clemson-cal-'];

const REGION_CENTER_ZIPS = {
  greenville: '29601',
  spartanburg: '29301',
  pickens: '29671',
  anderson: '29621',
  oconee: '29691',
};

/** Nearest Upstate area (county seat) within 30 miles, else 'statewide' for SC. */
export function regionFor(point) {
  if (!point) return 'statewide';
  let best = null;
  for (const [id, zip] of Object.entries(REGION_CENTER_ZIPS)) {
    const c = zipPoint(zip);
    const d = distanceMiles(point, c);
    if (!best || d < best.d) best = { id, d };
  }
  return best && best.d <= 30 ? best.id : 'statewide';
}

function addDays(iso, n) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function clock(hhmmss) {
  const m = /(\d{1,2}):(\d{2})/.exec(hhmmss ?? '');
  if (!m) return null;
  let h = Number(m[1]);
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${m[2]} ${ap}`;
}

function clip(text, max = 320) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,.;:–—-]+$/, '')}…`;
}

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

const r5 = (n) => Math.round(n * 1e5) / 1e5;

/** The Events Calendar (tribe) REST API -> feed rows. */
async function fetchTribe({ base, prefix, orgId, orgName, titlePrefix, filter, today }) {
  const end = addDays(today, LOCAL_HORIZON_DAYS);
  let url = `${base}/wp-json/tribe/events/v1/events?per_page=50&start_date=${today}&end_date=${end}`;
  const rows = [];
  for (let page = 0; url && page < 20; page++) {
    const data = await getJson(url);
    for (const e of data.events ?? []) {
      const title = decodeHtml(e.title);
      const body = decodeHtml(String(e.description ?? '').replace(/<div[^>]*tribe-events-schedule[\s\S]*?<\/div>/i, ''));
      if (filter && !filter(`${title} ${body}`)) continue;
      const date = String(e.start_date ?? '').slice(0, 10);
      const endDate = String(e.end_date ?? '').slice(0, 10) || date;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || endDate < today) continue;
      const v = e.venue && !Array.isArray(e.venue) ? e.venue : null;
      const venueName = v ? decodeHtml(v.venue) : '';
      const addr = v ? [v.address, v.city, [v.stateprovince || v.state, v.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '';
      const location = [venueName, addr].filter(Boolean).join(', ') || 'See event page';
      let point = null;
      if (v && Number.isFinite(Number(v.geo_lat)) && Number.isFinite(Number(v.geo_lng)) && v.geo_lat) {
        point = { latitude: Number(v.geo_lat), longitude: Number(v.geo_lng) };
      } else if (v?.zip) {
        point = zipPoint(String(v.zip).slice(0, 5));
      }
      if (v && (v.stateprovince || v.state) && String(v.stateprovince || v.state).toUpperCase() !== 'SC') continue;
      const start = e.all_day ? null : clock(String(e.start_date).slice(11));
      const fin = e.all_day ? null : clock(String(e.end_date).slice(11));
      const time = e.all_day ? 'All day' : start ? (fin && fin !== start ? `${start} – ${fin}` : start) : '';
      const recurring = /\/\d{4}-\d{2}-\d{2}\/?$/.test(e.url ?? '');
      rows.push({
        id: `${prefix}${e.id}-${date}`,
        title: titlePrefix ? `${titlePrefix} — ${title}` : title,
        orgId,
        orgName,
        date,
        time,
        location,
        description: clip(body || `${title} — hosted by ${orgName}. See the host's page for details.`),
        url: e.url,
        region: regionFor(point),
        ...(point ? { lat: r5(point.latitude), lng: r5(point.longitude) } : {}),
        ...(recurring ? { isRecurring: true } : {}),
      });
    }
    url = data.next_rest_url || null;
  }
  return rows;
}

/** Clemson LiveWhale public JSON search. */
async function fetchClemson({ today }) {
  const end = addDays(today, LOCAL_HORIZON_DAYS);
  const seen = new Map();
  for (const term of ['veteran', 'veterans', 'military']) {
    const list = await getJson(`https://events.clemson.edu/live/json/events/search/${term}/max/100/response_fields/location,summary`);
    for (const e of Array.isArray(list) ? list : list.data ?? []) {
      const date = String(e.date_iso ?? '').slice(0, 10);
      const endDate = String(e.date2_iso ?? '').slice(0, 10) || date;
      if (!date || endDate < today || date > end) continue;
      const t1 = /T(\d{2}:\d{2})/.exec(e.date_iso ?? '')?.[1];
      const t2 = /T(\d{2}:\d{2})/.exec(e.date2_iso ?? '')?.[1];
      const start = e.is_all_day ? null : clock(t1);
      const fin = e.is_all_day ? null : clock(t2);
      const point = zipPoint('29634'); // Clemson University campus ZIP (Census center)
      seen.set(e.id, {
        id: `clemson-cal-${e.id}-${date}`,
        title: decodeHtml(e.title),
        orgId: 'clemson-university',
        orgName: 'Clemson University',
        date,
        time: e.is_all_day ? 'All day' : start ? (fin && fin !== start ? `${start} – ${fin}` : start) : '',
        location: `${decodeHtml(e.location || '')}${e.location ? ', ' : ''}Clemson University, Clemson, SC 29634`,
        description: clip(decodeHtml(e.summary || '') || `${decodeHtml(e.title)} at Clemson University. See the event page for details.`),
        url: e.url,
        region: 'pickens',
        lat: r5(point.latitude),
        lng: r5(point.longitude),
      });
    }
  }
  return [...seen.values()];
}

const VET_RE = /\b(veteran|veterans|veteran's|military|service ?members?|warriors?)\b/i;

export const LOCAL_SOURCES = [
  {
    name: 'Vets Helping Vets Greenville (vhvsc.org)',
    url: 'https://vhvsc.org/wp-json/tribe/events/v1/events',
    prefix: 'vhv-cal-',
    run: (today) => fetchTribe({ base: 'https://vhvsc.org', prefix: 'vhv-cal-', orgId: 'vets-helping-vets', orgName: 'Vets Helping Vets Greenville', titlePrefix: 'Vets Helping Vets', today }),
  },
  {
    name: 'NAMI Greenville veteran groups (namigreenvillesc.org)',
    url: 'https://namigreenvillesc.org/wp-json/tribe/events/v1/events',
    prefix: 'nami-cal-',
    run: (today) => fetchTribe({ base: 'https://namigreenvillesc.org', prefix: 'nami-cal-', orgId: 'nami-greenville', orgName: 'NAMI Greenville', filter: (t) => VET_RE.test(t), today }),
  },
  {
    name: 'Clemson University events (events.clemson.edu)',
    url: 'https://events.clemson.edu/live/json/events/search/veteran',
    prefix: 'clemson-cal-',
    run: (today) => fetchClemson({ today }),
  },
];
