// Turns Notion pages into the public JSON. Only fields named here are ever published.
import { hintsAtHome } from '../site/lib.js';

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

const REQUIRED = {
  places: ['Name', 'Address', 'Category', 'Status', 'Sarah score', 'Choco score', 'Score status', 'Typical main CHF',
    'Price source', 'Price checked', 'Price note', 'Pros', 'Cons', 'Would return', 'Google place ID', 'Google Maps', 'Uber Eats'],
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

/** The public id of every place, in Notion's order: [{id, page}]. The review service uses the same ids. */
export function withIds(pages) {
  const used = new Set();
  return pages.filter((p) => prop(p, 'Name')).map((page) => {
    const base = slug(prop(page, 'Name'));
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return { id, page };
  });
}

/** Returns the places plus the Notion photo files still to be downloaded. */
export function transform(raw, warn = () => {}) {
  const linkedTo = (rows, placeId) => rows.filter((r) => prop(r, 'Place')?.includes(placeId));

  return withIds(raw.places).map(({ id, page }) => {
    const name = prop(page, 'Name');
    const text = (row, field) => {
      const value = prop(row, field);
      if (hintsAtHome(value)) {
        warn('Text withheld, it may hint at your home', `${name}: ${field}: "${value}"`);
        return null;
      }
      return value;
    };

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
        // Only Sarah's score is ever proposed by Claude. Anything not marked "Given by us" counts as proposed.
        score: ours === null ? null : { ours, sarah, choco, proposed: sarah !== null && prop(page, 'Score status') !== 'Given by us' },
        criteria: CRITERIA
          .map(([label, field]) => ({ label, score: round1(mean(visits.map((v) => prop(v, field)))) }))
          .filter((c) => c.score !== null),
        wouldReturn: prop(page, 'Would return'),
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
