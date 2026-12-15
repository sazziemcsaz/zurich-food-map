// The review service (a Cloudflare Worker). It checks who is asking, then writes to Notion.
// Every 10 minutes it also looks for changes made in Notion itself, and publishes them.
// Secrets: NOTION_WRITE_TOKEN, CODE_HASH_SARAH, CODE_HASH_CHOCO, and optionally GITHUB_TOKEN.
import { SOURCES, lastEdit, notion, queryAll } from '../sync/notion.mjs';
import { ORDER_TYPES, prop, publicId, slug, transform, transformOrders, withIds } from '../sync/transform.mjs';

const MAX_TEXT = 1000;
const MAX_BODY = 8000;
const RETURN = ['Yes', 'Maybe', 'No'];

class Refusal extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function sha256(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Whose code is this? Codes are long and random, so a plain hash is enough and guessing is hopeless. */
async function whoIs(request, env) {
  const code = (request.headers.get('Authorization') ?? '').replace(/^Bearer /, '').trim();
  if (code.length >= 20) {
    const hash = await sha256(code);
    if (env.CODE_HASH_SARAH && hash === env.CODE_HASH_SARAH) return 'Sarah';
    if (env.CODE_HASH_CHOCO && hash === env.CODE_HASH_CHOCO) return 'Choco';
  }
  throw new Refusal(401, 'This code is not valid.');
}

const MAX_NAME = 100;
const read = {
  score(n) {
    if (typeof n !== 'number' || !(n >= 1 && n <= 5)) throw new Refusal(400, 'Scores go from 1 to 5.');
    return Math.round(n * 10) / 10;
  },
  money(n) {
    if (typeof n !== 'number' || !(n >= 0 && n <= 1000)) throw new Refusal(400, 'Prices go from 0 to 1000.');
    return Math.round(n * 100) / 100;
  },
  text(value, max = MAX_TEXT) {
    if (typeof value !== 'string') throw new Refusal(400, 'That text could not be read.');
    const text = value.trim();
    if (text.length > max) throw new Refusal(400, `Please keep each text under ${max} characters.`);
    return text;
  },
  name(value) {
    const text = read.text(value, MAX_NAME);
    if (!text) throw new Refusal(400, 'Please fill in what it was and where it is from.');
    return text;
  },
  oneOf: (options) => (value) => {
    if (!options.includes(value)) throw new Refusal(400, `Choose one of these: ${options.join(', ')}.`);
    return value;
  },
};
const REVIEW = { sarah: read.score, choco: read.score, pros: read.text, cons: read.text, wouldReturn: read.oneOf(RETURN) };
const ORDER = { type: read.oneOf(ORDER_TYPES), name: read.name, from: read.name, sarah: read.score, choco: read.score,
  chf: read.money, worth: read.money, pros: read.text, cons: read.text, again: read.oneOf(RETURN) };

/** Only the listed fields can be changed, and only with sensible values. */
function check(body, fields) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Refusal(400, 'Nothing to save.');
  const out = {};
  for (const [key, readValue] of Object.entries(fields)) if (body[key] !== undefined) out[key] = readValue(body[key]);
  if (!Object.keys(out).length) throw new Refusal(400, 'Nothing to save.');
  return out;
}
export const checkReview = (body) => check(body, REVIEW);
export function checkOrder(body, isNew) {
  const order = check(body, ORDER);
  if (isNew && !(order.type && order.name && order.from)) throw new Refusal(400, 'Please fill in what it was and where it is from.');
  return order;
}

const asText = (s) => ({ rich_text: s ? [{ text: { content: s } }] : [] });
const asChoice = (name) => ({ select: { name } });
const asNumber = (number) => ({ number });
const given = (values, columns) => Object.fromEntries(Object.entries(columns)
  .filter(([key]) => values[key] !== undefined).map(([key, [column, as]]) => [column, as(values[key])]));
const SHARED = { sarah: ['Sarah score', asNumber], choco: ['Choco score', asNumber], pros: ['Pros', asText], cons: ['Cons', asText] };

/** The review as Notion properties. */
export function toNotion(review) {
  const properties = given(review, { ...SHARED, wouldReturn: ['Would return', asChoice] });
  // Claude only ever proposes Sarah's score, so only her own score confirms it.
  if (review.sarah !== undefined) properties['Score status'] = asChoice('Given by us');
  if (review.sarah !== undefined || review.choco !== undefined) properties.Status = asChoice('Visited');
  return properties;
}

/** The order as Notion properties. A restaurant that is on the map gets linked. */
export function orderToNotion(order, places) {
  const properties = given(order, { ...SHARED, name: ['Name', (s) => ({ title: [{ text: { content: s } }] })], type: ['Type', asChoice],
    from: ['From', asText], chf: ['Price CHF', asNumber], worth: ['Worth CHF', asNumber], again: ['Order again', asChoice] });
  if (order.from !== undefined) {
    const match = places.find((page) => slug(prop(page, 'Name') ?? '') === slug(order.from));
    properties.Place = { relation: match ? [{ id: match.id }] : [] };
  }
  return properties;
}

async function findPlace(id, env) {
  const hit = withIds(await queryAll(SOURCES.places, env.NOTION_WRITE_TOKEN)).find((p) => p.id === id);
  if (!hit) throw new Refusal(404, 'This place is not in Notion any more.');
  return hit.page;
}

/** What the form needs to start from. */
const current = (page) => ({
  edited: page.last_edited_time,
  sarah: prop(page, 'Sarah score'),
  choco: prop(page, 'Choco score'),
  sarahProposed: prop(page, 'Sarah score') !== null && prop(page, 'Score status') !== 'Given by us',
  pros: prop(page, 'Pros') ?? '',
  cons: prop(page, 'Cons') ?? '',
  wouldReturn: prop(page, 'Would return'),
});

/** What the public page will show, through the same rules as the daily sync. */
function publicPart(page) {
  const { place } = transform({ places: [page], visits: [], dishes: [] })[0];
  return { score: place.score, pros: place.pros, cons: place.cons, wouldReturn: place.wouldReturn, visited: place.visited };
}

async function findOrder(id, env) {
  const page = (await queryAll(SOURCES.orders, env.NOTION_WRITE_TOKEN)).find((p) => publicId(p.id) === id);
  if (!page) throw new Refusal(404, 'This order is not in Notion any more.');
  return page;
}

const currentOrder = (page) => ({
  edited: page.last_edited_time,
  type: prop(page, 'Type'), name: prop(page, 'Name') ?? '', from: prop(page, 'From') ?? '',
  sarah: prop(page, 'Sarah score'), choco: prop(page, 'Choco score'), chf: prop(page, 'Price CHF'), worth: prop(page, 'Worth CHF'),
  pros: prop(page, 'Pros') ?? '', cons: prop(page, 'Cons') ?? '', again: prop(page, 'Order again'),
});

const JUST_NOW = 10 * 60_000;
/** The same order from a moment ago means the first try did arrive, but its answer got lost. */
const isRepeat = (page, order) => Date.now() - Date.parse(page.created_time) < JUST_NOW
  && prop(page, 'Type') === order.type && prop(page, 'Name') === order.name && prop(page, 'From') === order.from;

async function addOrder(order, env) {
  const token = env.NOTION_WRITE_TOKEN;
  const [places, orders] = await Promise.all([queryAll(SOURCES.places, token), queryAll(SOURCES.orders, token)]);
  const properties = orderToNotion(order, places);
  const twin = orders.find((page) => isRepeat(page, order));
  const saved = twin
    ? await notion('PATCH', `pages/${twin.id}`, JSON.stringify({ properties }), token)
    : await notion('POST', 'pages', JSON.stringify({ parent: { type: 'data_source_id', data_source_id: SOURCES.orders }, properties }), token, false)
      .catch((e) => {
        if (e.notionStatus !== 403) throw e;
        throw new Refusal(502, 'Notion does not allow new entries yet. Turn on "Insert content" for the Resti Map Reviews connection.');
      });
  return transformOrders({ places, orders: [saved] })[0];
}

// ---------- Publishing ----------

async function github(path, env, body) {
  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/publish.yml/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'food-map-review' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}. Has GITHUB_TOKEN expired?`);
  return res;
}

/** Starts the publish run, so the site updates in a minute. */
async function republish(env) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return false;
  try { await github('dispatches', env, { ref: 'main' }); return true; } catch (e) { console.error(e.message); return false; }
}

const MINUTE = 60_000;
/** Should the timer publish? Yes after a change in Notion that no run has seen, and once a day in any case. */
export function isDue({ now, edit, run }) {
  if (now - run > 23 * 60 * MINUTE) return true;
  if (now - edit < 3 * MINUTE) return false; // somebody is still typing
  return edit + MINUTE > run; // Notion rounds down to the minute
}

async function keepFresh(env) {
  const [edit, runs] = await Promise.all([lastEdit(env.NOTION_WRITE_TOKEN), github('runs?per_page=1', env).then((r) => r.json())]);
  const run = Date.parse(runs.workflow_runs[0]?.created_at ?? 0);
  if (isDue({ now: Date.now(), edit, run })) await github('dispatches', env, { ref: 'main' });
}

// ---------- Requests ----------

async function readBody(request) {
  const raw = await request.text();
  if (raw.length > MAX_BODY) throw new Refusal(413, 'That review is too long.');
  try { return JSON.parse(raw); } catch { throw new Refusal(400, 'Nothing to save.'); }
}

const save = (page, properties, env) => notion('PATCH', `pages/${page.id}`, JSON.stringify({ properties }), env.NOTION_WRITE_TOKEN);

function refuseOld(body, page) {
  if (body.edited === page.last_edited_time) return;
  throw new Refusal(409, 'Someone changed this in the meantime. Your text is still here. Go back and open it again to save it.');
}

async function handle(request, env) {
  const who = await whoIs(request, env); // before anything else
  const { pathname } = new URL(request.url);
  const { method } = request;
  if (pathname === '/me' && method === 'GET') return { who };

  const [, kind, id] = pathname.match(/^\/(places|orders)(?:\/([a-z0-9-]{1,80}))?$/) ?? [];
  if (!kind || (kind === 'places' && !id)) throw new Refusal(404, 'Not found.');
  if (method !== 'POST' && !(method === 'GET' && id)) throw new Refusal(405, 'Not allowed.');

  if (kind === 'places') {
    if (method === 'GET') return current(await findPlace(id, env));
    const body = await readBody(request);
    const review = checkReview(body);
    const page = await findPlace(id, env);
    refuseOld(body, page);
    const saved = await save(page, toNotion(review), env);
    return { place: publicPart(saved), publishing: await republish(env) };
  }

  if (method === 'GET') return currentOrder(await findOrder(id, env));
  const body = await readBody(request);
  const order = checkOrder(body, !id);
  if (!id) return { order: await addOrder(order, env), publishing: await republish(env) };
  const page = await findOrder(id, env);
  refuseOld(body, page);
  const places = await queryAll(SOURCES.places, env.NOTION_WRITE_TOKEN);
  const saved = await save(page, orderToNotion(order, places), env);
  return { order: transformOrders({ places, orders: [saved] })[0], publishing: await republish(env) };
}

export default {
  async scheduled(event, env) { await keepFresh(env); },
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const headers = {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin', 'X-Content-Type-Options': 'nosniff',
      ...(allowed.includes(origin) && {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Allow-Methods': 'GET, POST',
        'Access-Control-Max-Age': '86400',
      }),
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    try {
      if (!allowed.includes(origin)) throw new Refusal(403, 'Not allowed from here.');
      return new Response(JSON.stringify(await handle(request, env)), { headers });
    } catch (e) {
      // Details of unexpected errors stay in the service's own log.
      if (!(e instanceof Refusal)) console.error(e.message);
      const message = e instanceof Refusal ? e.message : 'Notion did not answer as expected. Nothing was saved. Please try again.';
      return new Response(JSON.stringify({ error: message }), { status: e.status ?? 502, headers });
    }
  },
};
