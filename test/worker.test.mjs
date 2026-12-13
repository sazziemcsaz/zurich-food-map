import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { checkReview, sha256, toNotion } from '../worker/index.mjs';
import { transform } from '../sync/transform.mjs';
import { fakeNotion, row } from './helpers.mjs';

const ORIGIN = 'https://site.test';
const SARAH = 'sarah-code-for-tests-only-1';
const CHOCO = 'choco-code-for-tests-only-2';
const env = {
  ALLOWED_ORIGINS: ORIGIN, NOTION_WRITE_TOKEN: 'fake',
  CODE_HASH_SARAH: await sha256(SARAH), CODE_HASH_CHOCO: await sha256(CHOCO),
};
const places = () => [
  row('places', 'p1', { Name: 'Testo Bā', Address: 'x', Status: 'Want to try', 'Sarah score': 4.5, 'Score status': 'Proposed by Claude', Pros: 'Old' }),
  row('places', 'p2', { Name: 'Other', Address: 'x', Pros: 'Untouched' }),
];

async function call(path, { code = SARAH, body, method = body ? 'POST' : 'GET', origin = ORIGIN, pages = places() } = {}) {
  const real = globalThis.fetch;
  const api = fakeNotion(pages);
  globalThis.fetch = api.fetch;
  try {
    const headers = { Origin: origin, ...(code && { Authorization: `Bearer ${code}` }) };
    const res = await worker.fetch(new Request(`https://review.test${path}`, { method, headers, body: body && JSON.stringify(body) }), env);
    return { status: res.status, json: await res.json(), cors: res.headers.get('Access-Control-Allow-Origin'), pages, calls: api.calls };
  } finally { globalThis.fetch = real; }
}
const edited = places()[0].last_edited_time;

test('no code, a wrong code or a foreign website gets nothing and never reaches Notion', async () => {
  for (const [opts, status] of [[{ code: '' }, 401], [{ code: 'wrong-code-wrong-code-wrong' }, 401], [{ origin: 'https://evil.test' }, 403]]) {
    const r = await call('/places/testo-ba', { ...opts, body: { edited, pros: 'x' } });
    assert.equal(r.status, status);
    assert.equal(r.calls.length, 0);
  }
  assert.equal((await call('/me', { origin: 'https://evil.test' })).cors, null);
});

test('a code tells who is signed in', async () => {
  assert.deepEqual((await call('/me')).json, { who: 'Sarah' });
  assert.deepEqual((await call('/me', { code: CHOCO })).json, { who: 'Choco' });
});

test('saving changes only the sent fields of that one place', async () => {
  const r = await call('/places/testo-ba', { body: { edited, sarah: 4.2, pros: ' Great noodles ' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.place.score, { ours: 4.2, sarah: 4.2, choco: null, proposed: false });
  assert.equal(r.json.place.pros, 'Great noodles');
  assert.equal(r.json.place.visited, true);
  const writes = r.calls.filter((c) => c.method === 'PATCH');
  assert.deepEqual(writes.map((c) => c.path), ['pages/p1']);
  assert.deepEqual(Object.keys(writes[0].body.properties).sort(), ['Pros', 'Sarah score', 'Score status', 'Status']);
});

test("Choco's score does not confirm a score Claude proposed for Sarah", async () => {
  const r = await call('/places/testo-ba', { code: CHOCO, body: { edited, choco: 3.5 } });
  assert.equal(r.json.place.score.proposed, true);
  assert.equal(r.json.place.score.sarah, 4.5);
});

test('a review based on an old version is refused, not overwritten', async () => {
  const r = await call('/places/testo-ba', { body: { edited: '2020-01-01T00:00:00.000Z', pros: 'x' } });
  assert.equal(r.status, 409);
  assert.ok(!r.calls.some((c) => c.method === 'PATCH'));
});

test('unknown places and odd values are refused', async () => {
  assert.equal((await call('/places/nope', { body: { edited, pros: 'x' } })).status, 404);
  for (const bad of [{ sarah: 6 }, { sarah: '5' }, { sarah: NaN }, { pros: 'x'.repeat(1001) }, { pros: 5 }, { wouldReturn: 'Sure' }, { Address: 'x' }, {}, [], null]) {
    assert.throws(() => checkReview(bad), undefined, JSON.stringify(bad));
  }
});

test('other Notion columns cannot be written', () => {
  const review = checkReview({ pros: 'ok', Address: 'hack', 'Google Maps': 'https://evil.test', Status: 'x' });
  assert.deepEqual(Object.keys(toNotion(review)), ['Pros']);
});

test('the service and the daily sync agree on place ids', async () => {
  const twins = ['a', 'b'].map((id) => row('places', id, { Name: 'Twin', Address: 'x' }));
  assert.deepEqual(transform({ places: twins, visits: [], dishes: [] }).map((r) => r.place.id), ['twin', 'twin-2']);
  const r = await call('/places/twin-2', { pages: twins, body: { edited, pros: 'second' } });
  assert.deepEqual(r.calls.filter((c) => c.method === 'PATCH').map((c) => c.path), ['pages/b']);
});
