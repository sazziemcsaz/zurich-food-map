// Turns Notion pages into the public JSON. Only fields named here are ever published.

const plain = (rich) => (rich ?? []).map((t) => t.plain_text).join('').trim();

/** Reads one property, whatever its Notion type. */
export function prop(page, name) {
  const p = page.properties?.[name];
  if (!p) return null;
  switch (p.type) {
    case 'title': return plain(p.title) || null;
    case 'rich_text': return plain(p.rich_text) || null;
    case 'number': return p.number;
    case 'select': return p.select?.name ?? null;
    case 'multi_select': return p.multi_select.map((o) => o.name);
    case 'url': return p.url || null;
    case 'date': return p.date?.start?.slice(0, 10) ?? null;
    case 'relation': return p.relation.map((r) => r.id);
    case 'files': return p.files;
    default: return null;
  }
}

// Phrases that could hint at where we live. A matching text is left out of the site.
const HOME_HINTS = /\b(close by|nearby|near us|near home|close to (us|home)|(from|near|around|opposite|next to) (our|my|the) (home|flat|house|place|apartment)|from home|our (street|flat|neighbourhood|neighborhood)|round the corner|around the corner|walk from (home|us)|downstairs from)\b/i;

const REQUIRED = {
  places: ['Name', 'Address', 'Category', 'Status', 'Sarah score', 'Choco score', 'Score status', 'Typical main CHF',
    'Price source', 'Price checked', 'Price note', 'Pros', 'Cons', 'Google place ID', 'Google Maps', 'Uber Eats'],
  visits: ['Place', 'Food', 'Service', 'Ambience', 'Getting a table', 'Price value', 'Photos'],
  dishes: ['Name', 'Place', 'Verdict', 'Price CHF', 'Notes'],
};

/** A renamed Notion column should stop the sync, not quietly empty the site. */
export function checkColumns(raw) {
  if (!raw.places.length) throw new Error('Notion returned no places. Is the integration connected to Places?');
  for (const [db, names] of Object.entries(REQUIRED)) {
    const first = raw[db][0];
    if (!first) continue;
    const missing = names.filter((n) => !(n in first.properties));
    if (missing.length) throw new Error(`Columns missing in ${db}: ${missing.join(', ')}`);
  }
}

const CRITERIA = [['Food', 'Food'], ['Service', 'Service'], ['Ambience', 'Ambience'],
  ['Getting a table', 'Getting a table'], ['Value', 'Price value']];

const mean = (xs) => {
  const ns = xs.filter((x) => typeof x === 'number');
  return ns.length ? ns.reduce((a, b) => a + b, 0) / ns.length : null;
};
// The tiny extra stops 4.15 turning into 4.1 through binary rounding.
export const round1 = (x) => (x === null ? null : Math.round((x + 1e-9) * 10) / 10);

const bare = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export const slug = (name) => bare(name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'place';

/** "Tantanmen (Riki)" becomes "Tantanmen" on Riki's own page. */
export function dishName(name, placeName) {
  const m = name.match(/^(.+?)\s*\(([^()]+)\)$/);
  return m && bare(placeName).includes(bare(m[2])) ? m[1] : name;
}

function safeUrl(value, hosts) {
  if (!value) return null;
  try {
    const u = new URL(value);
    const ok = u.protocol === 'https:' && hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
    return ok ? u.href : null;
  } catch { return null; }
}

export function mapsUrl(name, address, placeId, stored) {
  if (placeId) {
    const q = new URLSearchParams({ api: '1', query: `${name} ${address ?? ''}`.trim(), query_place_id: placeId });
    return `https://www.google.com/maps/search/?${q}`;
  }
  return safeUrl(stored, ['google.com', 'google.ch', 'maps.app.goo.gl'])
    ?? `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query: `${name} ${address ?? 'Zürich'}` })}`;
}

/** Returns the places plus the Notion photo files still to be downloaded. */
export function transform(raw, warn = () => {}) {
  const usedIds = new Set();
  const linkedTo = (rows, placeId) => rows.filter((r) => prop(r, 'Place')?.includes(placeId));

  return raw.places.filter((p) => prop(p, 'Name')).map((page) => {
    const name = prop(page, 'Name');
    const text = (row, field) => {
      const value = prop(row, field);
      if (value && HOME_HINTS.test(value)) {
        warn('Text withheld, it may hint at your home', `${name}: ${field}: "${value}"`);
        return null;
      }
      return value;
    };

    let id = slug(name);
    for (let n = 2; usedIds.has(id); n++) id = `${slug(name)}-${n}`;
    usedIds.add(id);

    const visits = linkedTo(raw.visits, page.id);
    const dishes = linkedTo(raw.dishes, page.id);
    const sarah = prop(page, 'Sarah score');
    const choco = prop(page, 'Choco score');
    const ours = round1(mean([sarah, choco]));
    const chf = prop(page, 'Typical main CHF');
    const source = prop(page, 'Price source');
    // Anything not from the restaurant itself counts as unconfirmed, a missing source included.
    const unconfirmed = source !== 'Restaurant website';
    const address = prop(page, 'Address');
    const placeId = prop(page, 'Google place ID');
    if (!placeId) warn('No Google place ID', name);

    return {
      place: {
        id, name, address,
        categories: prop(page, 'Category') ?? [],
        visited: prop(page, 'Status') === 'Visited',
        occasion: text(page, 'Occasion'),
        lat: null, lng: null,
        price: chf === null ? null : { chf, unconfirmed, source, checked: prop(page, 'Price checked'), note: text(page, 'Price note') },
        // Anything not marked "Given by us" is shown as proposed.
        score: ours === null ? null : { ours, sarah, choco, proposed: prop(page, 'Score status') !== 'Given by us' },
        criteria: CRITERIA
          .map(([label, field]) => ({ label, score: round1(mean(visits.map((v) => prop(v, field)))) }))
          .filter((c) => c.score !== null),
        pros: text(page, 'Pros'),
        cons: text(page, 'Cons'),
        dishes: dishes.map((d) => ({
          name: dishName(prop(d, 'Name') ?? 'Dish', name),
          verdict: prop(d, 'Verdict'),
          chf: prop(d, 'Price CHF'),
          note: text(d, 'Notes'),
        })).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)),
        mapsUrl: mapsUrl(name, address, placeId, prop(page, 'Google Maps')),
        uberEatsUrl: safeUrl(prop(page, 'Uber Eats'), ['ubereats.com']),
        photos: [],
      },
      // Only files uploaded to Notion. Links to other sites are ignored.
      files: visits.flatMap((v) => prop(v, 'Photos') ?? []).filter((f) => f.type === 'file').map((f) => f.file.url),
    };
  });
}

const rank = (d) => ({ Order: 0, Skip: 2 })[d.verdict] ?? 1;
