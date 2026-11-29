/**
 * Rebuilds feed.json for the Warrior Wayfinder™ app and the Semper Ready Studios website.
 * Runs nightly in GitHub Actions (free; no secrets, no paid services). Node 20+, no npm packages.
 *
 *   events        Upstate SC events: live calendars (scripts/local-events.mjs) plus any
 *                 hand-curated events already in feed.json that haven't happened yet.
 *   organizations kept exactly as they are in feed.json (edited by hand).
 *   vaEvents      VA events nationwide: discover.va.gov + www.va.gov health care calendars
 *                 (scripts/va-events.mjs, same code the app repo used).
 *
 * Every source is read on its own. If one fails, its previous rows are kept (minus anything
 * that has passed) and the rest still refresh. Passed events are always dropped.
 *
 * Run: node scripts/build-feed.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  dropDiscoverDuplicates,
  etToday,
  fetchVaEvents,
  fetchVaGovEvents,
  pruneEnded,
  VA_EVENTS_API,
  VA_GOV_ID_PREFIX,
  VA_GOV_SITEMAP,
} from './va-events.mjs';
import { zipPoint } from './geo.mjs';
import { LOCAL_ID_PREFIXES, LOCAL_SOURCES } from './local-events.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'feed.json');
const prev = JSON.parse(readFileSync(out, 'utf8'));
const today = etToday();
const failures = [];

if (!Array.isArray(prev.organizations) || prev.organizations.length === 0) {
  throw new Error('feed.json has no organizations — refusing to overwrite');
}

// ---------- Upstate events ----------
const isAuto = (e) => LOCAL_ID_PREFIXES.some((p) => String(e.id).startsWith(p));
const prevEvents = Array.isArray(prev.events) ? prev.events : [];
const autoRows = [];
for (const src of LOCAL_SOURCES) {
  try {
    const rows = await src.run(today);
    console.log(`${src.name}: ${rows.length} upcoming`);
    autoRows.push(...rows);
  } catch (err) {
    const kept = prevEvents.filter((e) => String(e.id).startsWith(src.prefix) && e.date >= today);
    console.warn(`Could not read ${src.name} (${err?.message ?? err}). Keeping ${kept.length} previous rows.`);
    failures.push(src.name);
    autoRows.push(...kept);
  }
}
// Hand-curated events: keep only future ones, and skip any the live calendars now cover.
const autoKeys = new Set(autoRows.map((e) => `${e.orgId}|${e.date}`));
const curated = prevEvents.filter(
  (e) => !isAuto(e) && typeof e.date === 'string' && e.date >= today && !autoKeys.has(`${e.orgId}|${e.date}`)
);
const events = [...curated, ...autoRows].sort(
  (a, b) => a.date.localeCompare(b.date) || String(a.time).localeCompare(String(b.time)) || a.id.localeCompare(b.id)
);

// ---------- VA events ----------
const prevVa = Array.isArray(prev.vaEvents) ? prev.vaEvents : [];
const isVaGov = (r) => typeof r?.id === 'string' && r.id.startsWith(VA_GOV_ID_PREFIX);
let refreshedAny = false;

let discoverRows;
try {
  const { rows, stats } = await fetchVaEvents({ zipPoint });
  discoverRows = rows;
  refreshedAny = true;
  console.log(`discover.va.gov: ${stats.downloaded} downloaded, ${stats.published} upcoming after merging duplicates`);
} catch (err) {
  discoverRows = pruneEnded(prevVa.filter((r) => !isVaGov(r)));
  failures.push('discover.va.gov');
  console.warn(`Could not read discover.va.gov (${err?.message ?? err}). Keeping ${discoverRows.length} previous rows.`);
}

let vaGovRows;
try {
  const { rows, stats } = await fetchVaGovEvents({ zipPoint });
  const { kept } = dropDiscoverDuplicates(rows, discoverRows);
  // A sudden collapse usually means VA changed its pages; keep the previous rows instead.
  const prevUpcoming = pruneEnded(prevVa.filter(isVaGov));
  if (prevUpcoming.length >= 20 && kept.length < prevUpcoming.length * 0.5 && process.env.FEED_ALLOW_DROP !== '1') {
    console.warn(`va.gov calendars returned only ${kept.length} rows vs ${prevUpcoming.length} before — keeping previous rows.`);
    vaGovRows = prevUpcoming;
    failures.push('www.va.gov calendars (drop guard)');
  } else {
    vaGovRows = kept;
    refreshedAny = true;
  }
  console.log(`va.gov calendars: ${stats.pages} pages (${stats.failedPages} failed), ${kept.length} rows kept`);
} catch (err) {
  vaGovRows = pruneEnded(prevVa.filter(isVaGov));
  failures.push('www.va.gov calendars');
  console.warn(`Could not read va.gov calendars (${err?.message ?? err}). Keeping ${vaGovRows.length} previous rows.`);
}

const vaEvents = [...discoverRows, ...vaGovRows].sort(
  (a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id)
);
const now = new Date().toISOString();

const feed = {
  version: 1,
  generatedAt: now,
  events,
  organizations: prev.organizations,
  vaEvents,
  vaEventsUpdatedAt: refreshedAny ? now : prev.vaEventsUpdatedAt ?? null,
  vaEventsSource: VA_EVENTS_API,
  vaEventsSources: [VA_EVENTS_API, VA_GOV_SITEMAP],
  localEventsSources: LOCAL_SOURCES.map((s) => s.url),
};

// Only rewrite when content (not just the timestamps) changed, so quiet nights make no commit.
const strip = (f) => JSON.stringify({ ...f, generatedAt: null, vaEventsUpdatedAt: null });
if (strip(feed) === strip(prev)) {
  console.log('No changes in events — feed.json left as is.');
} else {
  writeFileSync(out, `${JSON.stringify(feed, null, 2)}\n`);
  console.log(`Wrote feed.json: ${events.length} Upstate events, ${feed.organizations.length} organizations, ${vaEvents.length} VA events`);
}
if (failures.length) console.warn(`Sources that failed this run: ${failures.join(', ')}`);
