import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { checkOrder, checkPlace, checkReview, isDue, sha256, toNotion } from '../worker/index.mjs';
import { publicId, transform } from '../sync/transform.mjs';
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

async function call(path, { code = SARAH, body, raw, type, method = body || raw ? 'POST' : 'GET', origin = ORIGIN, pages = places(), orders = [], options } = {}) {
  const real = globalThis.fetch;
  const api = fakeNotion(pages, orders, options);
  globalThis.fetch = api.fetch;
  try {
    const headers = { Origin: origin, ...(code && { Authorization: `Bearer ${code}` }), ...(type && { 'Content-Type': type }) };
    const res = await worker.fetch(new Request(`https://review.test${path}`, { method, headers, body: raw ?? (body && JSON.stringify(body)) }), env);
    return { status: res.status, json: await res.json(), cors: res.headers.get('Access-Control-Allow-Origin'), pages, orders, calls: api.calls };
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

const kebab = { type: 'Uber Eats', name: 'Steak kebab', from: 'testo ba', sarah: 4, chf: 22.4 };

test('a new order is saved, linked to its restaurant and shown', async () => {
  const r = await call('/orders', { body: kebab });
  assert.equal(r.status, 200);
  assert.equal(r.json.order.placeId, 'testo-ba');
  assert.deepEqual([r.json.order.name, r.json.order.score.ours, r.json.order.chf], ['Steak kebab', 4, 22.4]);
  assert.equal(r.orders.length, 1);
  assert.ok(!r.calls.some((c) => c.method === 'PATCH'), 'the restaurant itself is not touched');
});

test('sending the same order twice does not add it twice', async () => {
  const orders = [];
  await call('/orders', { body: kebab, orders });
  await call('/orders', { body: { ...kebab, sarah: 4.5 }, orders });
  assert.equal(orders.length, 1);
  await call('/orders', { body: { ...kebab, name: 'Ayran' }, orders });
  assert.equal(orders.length, 2);
});

test('an order can be changed, but not from an old version', async () => {
  const orders = [row('orders', 'o-1', { Name: 'Bread bag', Type: 'Too Good To Go', From: 'Bakery', 'Sarah score': 3 })];
  const path = `/orders/${publicId('o-1')}`;
  const { edited: now, worth } = (await call(path, { orders })).json;
  assert.equal(worth, null);
  assert.equal((await call(path, { orders, body: { edited: 'old', choco: 4 } })).status, 409);
  const r = await call(path, { orders, body: { edited: now, choco: 4, worth: 18 } });
  assert.deepEqual([r.json.order.score.ours, r.json.order.worth], [3.5, 18]);
  assert.equal((await call('/orders/nope', { orders })).status, 404);
});

test('orders need a name, a shop and a known type', () => {
  for (const bad of [{ ...kebab, type: 'Wolt' }, { ...kebab, name: ' ' }, { ...kebab, from: undefined }, { ...kebab, chf: -1 }, { ...kebab, worth: '5' }]) {
    assert.throws(() => checkOrder(bad, true), undefined, JSON.stringify(bad));
  }
  assert.deepEqual(checkOrder({ pros: 'ok', Place: 'x', 'Private notes': 'x' }), { pros: 'ok' });
});

test('a connection that may not insert gets a clear message', async () => {
  const r = await call('/orders', { body: kebab, options: { mayInsert: false } });
  assert.equal(r.status, 502);
  assert.match(r.json.error, /Insert content/);
});

test('the timer publishes changes once, waits while somebody types, and runs daily', async () => {
  const at = (time) => Date.parse(`2026-12-14T${time}:00Z`);
  const now = at('12:00');
  assert.equal(isDue({ now, edit: at('11:50'), run: at('11:40') }), true, 'changed since the last run');
  assert.equal(isDue({ now, edit: at('11:40'), run: at('11:50') }), false, 'already published');
  assert.equal(isDue({ now, edit: at('11:59'), run: at('11:40') }), false, 'still typing');
  assert.equal(isDue({ now, edit: at('11:40'), run: at('11:40') }), true, 'same minute, so it may have been missed');
  assert.equal(isDue({ now, edit: at('00:00'), run: now - 24 * 3_600_000 }), true, 'a day old');

  const real = globalThis.fetch;
  for (const [lastRun, starts] of [[new Date().toISOString(), 0], ['2026-12-01T00:00:00Z', 1]]) {
    const api = fakeNotion(places(), [], { lastRun });
    globalThis.fetch = api.fetch;
    try { await worker.scheduled({}, { ...env, GITHUB_TOKEN: 'fake', GITHUB_REPO: 'a/b' }); } finally { globalThis.fetch = real; }
    assert.equal(api.calls.filter((c) => c.path.endsWith('/dispatches')).length, starts);
  }
});

const newPlace = { name: 'Neu Bā', address: 'Teststrasse 5, 8004 Zürich', categories: ['Ramen', 'Momo'], status: 'Want to try', maps: 'https://maps.app.goo.gl/abc' };

test('a new place is added once, with only safe links', async () => {
  const r = await call('/places', { body: newPlace });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.place.id, r.json.place.visited, r.json.place.categories], ['neu-ba', false, ['Ramen', 'Momo']]);
  assert.equal((await call('/places', { body: { ...newPlace, name: 'testo ba' } })).status, 409);
  for (const bad of [{ ...newPlace, maps: 'https://evil.test/x' }, { ...newPlace, uberEats: 'javascript:x' }, { ...newPlace, categories: [] }, { ...newPlace, address: '' }]) {
    assert.throws(() => checkPlace(bad), undefined, JSON.stringify(bad));
  }
});

test('photos go into the page in Notion, and only real photos are taken', async () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const r = await call('/places/testo-ba/photos', { raw: jpeg, type: 'image/jpeg' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.calls.map((c) => `${c.method} ${c.path.split('?')[0]}`).slice(-3), ['POST file_uploads', 'POST file_uploads/upload-1/send', 'PATCH blocks/p1/children']);
  assert.equal((await call('/places/testo-ba/photos', { raw: 'hello', type: 'text/html' })).status, 415);
  assert.equal((await call('/places/testo-ba/photos', { raw: new Uint8Array(5 * 1024 * 1024), type: 'image/jpeg' })).status, 413);
  assert.equal((await call('/places/testo-ba/photos', { raw: jpeg, type: 'image/jpeg', options: { mayInsert: false } })).status, 502);
});

test('orders from receipts wait in a private list until they are reviewed', async () => {
  const orders = [row('orders', 'r1', { Type: 'Uber Eats', From: 'Pretty Patty', 'Price CHF': 34.63, Date: '2026-12-03', 'Review status': 'To review' })];
  assert.deepEqual(transform({ places: [], visits: [], dishes: [] }).length, 0);
  const { transformOrders } = await import('../sync/transform.mjs');
  assert.equal(transformOrders({ places: [], orders }).length, 0, 'not public');
  const list = (await call('/orders/to-review', { orders })).json.orders;
  assert.deepEqual(list.map((o) => [o.from, o.chf, o.date]), [['Pretty Patty', 34.63, '2026-12-03']]);
  const path = `/orders/${list[0].id}`;
  const { edited } = (await call(path, { orders })).json;
  assert.equal((await call(path, { orders, body: { edited, sarah: 4 } })).status, 400, 'needs a name first');
  const r = await call(path, { orders, body: { edited, name: 'Double patty', sarah: 4 } });
  assert.equal(r.json.order.name, 'Double patty');
  assert.equal(transformOrders({ places: [], orders }).length, 1, 'public once reviewed');
  assert.equal((await call('/orders/to-review', { code: '' })).status, 401);
});
