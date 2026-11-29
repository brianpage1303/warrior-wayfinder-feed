/**
 * Distance and ZIP lookups for the Events tab. Everything here runs on the phone:
 * no network, no location permission, nothing saved.
 */
import {
  ZIP_ALPHABET,
  ZIP_DATA,
  ZIP_RECORD_LENGTH,
  ZIP_STATE_CODES,
} from './zip-centroids.mjs';

                                                             

                                 
                                                       
                    
                                                                                           
                 
  

const RECORDS = Math.floor(ZIP_DATA.length / ZIP_RECORD_LENGTH);

function dec3(at        )         {
  return (
    ZIP_ALPHABET.indexOf(ZIP_DATA[at]) * 4096 +
    ZIP_ALPHABET.indexOf(ZIP_DATA[at + 1]) * 64 +
    ZIP_ALPHABET.indexOf(ZIP_DATA[at + 2])
  );
}

function zipAt(i        )         {
  return dec3(i * ZIP_RECORD_LENGTH);
}

function pointAt(i        , exact         )           {
  const at = i * ZIP_RECORD_LENGTH;
  return {
    latitude: (dec3(at + 3) - 9000) / 100,
    longitude: (dec3(at + 6) - 18000) / 100,
    stateCode: ZIP_STATE_CODES[ZIP_ALPHABET.indexOf(ZIP_DATA[at + 9])] ?? '',
    exact,
  };
}

/**
 * Center of a 5-digit ZIP area. PO-box-only ZIPs aren't Census areas, so those
 * fall back to the closest-numbered ZIP that shares the first three digits
 * (same mail region). Null when nothing in that region is known.
 */
export function zipPoint(zip        )                  {
  if (!/^\d{5}$/.test(zip)) return null;
  const target = Number(zip);
  let lo = 0;
  let hi = RECORDS - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const z = zipAt(mid);
    if (z === target) return pointAt(mid, true);
    if (z < target) lo = mid + 1;
    else hi = mid - 1;
  }
  const prefix = Math.floor(target / 100);
  const candidates = [hi, lo].filter(
    (i) => i >= 0 && i < RECORDS && Math.floor(zipAt(i) / 100) === prefix
  );
  if (candidates.length === 0) return null;
  const nearest = candidates.reduce((a, b) =>
    Math.abs(zipAt(a) - target) <= Math.abs(zipAt(b) - target) ? a : b
  );
  return pointAt(nearest, false);
}

/** Straight-line miles between two points (haversine). */
export function distanceMiles(a        , b        )         {
  const R = 3958.8;
  const toRad = (d        ) => (d * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function isLatLng(lat         , lng         )          {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}
