// Address to coordinates with the Swiss federal address search (swisstopo). Free, no key.
const API = 'https://api3.geo.admin.ch/rest/services/api/SearchServer';

// Places without a house number, matched by a word in the address.
const LANDMARKS = [
  { word: /\bshopville\b/i, lat: 47.3778, lng: 8.539 }, // Zürich main station, approximate
];

export const landmark = (address) => {
  const hit = LANDMARKS.find((l) => l.word.test(address));
  return hit ? { lat: hit.lat, lng: hit.lng } : null;
};

export const normalise = (s) => s.toLowerCase()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[,.]/g, ' ').replace(/\s+/g, ' ').trim();

/** Accepts an exact house-number match only: no pin is better than a wrong pin. */
export function pickExact(address, results) {
  const wanted = normalise(address);
  if (!/ \d+[a-z]? \d{4} /.test(`${wanted} `)) return null; // needs street, number and postcode
  const hit = results.find((r) => `${normalise(r.attrs.detail)} `.startsWith(`${wanted} `));
  return hit ? { lat: +hit.attrs.lat.toFixed(5), lng: +hit.attrs.lon.toFixed(5) } : null;
}

export async function geocode(address) {
  if (!address) return null;
  const known = landmark(address);
  if (known) return known;
  const q = new URLSearchParams({ searchText: address, type: 'locations', origins: 'address', sr: '4326', limit: '10' });
  const res = await fetch(`${API}?${q}`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Address search answered ${res.status}`);
  return pickExact(address, (await res.json()).results ?? []);
}
