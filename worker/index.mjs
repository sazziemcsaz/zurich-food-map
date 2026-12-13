// The review service (a Cloudflare Worker). It checks who is asking, then writes to Notion.
// Secrets: NOTION_WRITE_TOKEN, CODE_HASH_SARAH, CODE_HASH_CHOCO, and optionally GITHUB_TOKEN.
import { SOURCES, notion, queryAll } from '../sync/notion.mjs';
import { prop, transform, withIds } from '../sync/transform.mjs';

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

/** Only these fields can be changed, and only with sensible values. */
export function checkReview(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Refusal(400, 'Nothing to save.');
  const review = {};
  for (const key of ['sarah', 'choco']) {
    if (body[key] === undefined) continue;
    const n = body[key];
    if (typeof n !== 'number' || !(n >= 1 && n <= 5)) throw new Refusal(400, 'Scores go from 1 to 5.');
    review[key] = Math.round(n * 10) / 10;
  }
  for (const key of ['pros', 'cons']) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'string') throw new Refusal(400, 'That text could not be read.');
    const text = body[key].trim();
    if (text.length > MAX_TEXT) throw new Refusal(400, `Please keep each text under ${MAX_TEXT} characters.`);
    review[key] = text;
  }
  if (body.wouldReturn !== undefined) {
    if (!RETURN.includes(body.wouldReturn)) throw new Refusal(400, 'Choose Yes, Maybe or No.');
    review.wouldReturn = body.wouldReturn;
  }
  if (!Object.keys(review).length) throw new Refusal(400, 'Nothing to save.');
  return review;
}

/** The review as Notion properties. */
export function toNotion(review) {
  const text = (s) => ({ rich_text: s ? [{ text: { content: s } }] : [] });
  const properties = {};
  if (review.sarah !== undefined) {
    properties['Sarah score'] = { number: review.sarah };
    // Claude only ever proposes Sarah's score, so only her own score confirms it.
    properties['Score status'] = { select: { name: 'Given by us' } };
  }
  if (review.choco !== undefined) properties['Choco score'] = { number: review.choco };
  if (review.pros !== undefined) properties.Pros = text(review.pros);
  if (review.cons !== undefined) properties.Cons = text(review.cons);
  if (review.wouldReturn !== undefined) properties['Would return'] = { select: { name: review.wouldReturn } };
  if (review.sarah !== undefined || review.choco !== undefined) properties.Status = { select: { name: 'Visited' } };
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

/** Starts the publish run, so the site updates in minutes instead of the next morning. */
async function republish(env) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) return false;
  try {
    const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/publish.yml/dispatches`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'food-map-review' },
      body: JSON.stringify({ ref: 'main' }),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch { return false; }
}

async function handle(request, env) {
  const who = await whoIs(request, env); // before anything else
  const { pathname } = new URL(request.url);
  if (pathname === '/me' && request.method === 'GET') return { who };

  const id = pathname.match(/^\/places\/([a-z0-9-]{1,80})$/)?.[1];
  if (!id) throw new Refusal(404, 'Not found.');
  if (request.method === 'GET') return current(await findPlace(id, env));
  if (request.method !== 'POST') throw new Refusal(405, 'Not allowed.');

  const raw = await request.text();
  if (raw.length > MAX_BODY) throw new Refusal(413, 'That review is too long.');
  let body;
  try { body = JSON.parse(raw); } catch { throw new Refusal(400, 'Nothing to save.'); }
  const review = checkReview(body);
  const page = await findPlace(id, env);
  if (body.edited !== page.last_edited_time) {
    throw new Refusal(409, 'Someone changed this place in the meantime. Your text is still here. Go back and open the review again to save it.');
  }
  const saved = await notion('PATCH', `pages/${page.id}`, JSON.stringify({ properties: toNotion(review) }), env.NOTION_WRITE_TOKEN);
  return { place: publicPart(saved), publishing: await republish(env) };
}

export default {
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
