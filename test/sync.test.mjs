import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { row } from './helpers.mjs';
import { checkColumns, dishName, mapsUrl, publicId, transform, transformOrders } from '../sync/transform.mjs';
import { geocode, landmark, lastSpot, pickExact } from '../sync/geocode.mjs';
import { compress } from '../sync/photos.mjs';

const raw = (place = {}, more = {}) => ({
  places: [row('places', 'p1', { Name: 'Testo Bā', Address: 'Teststrasse 1, 8004 Zürich', Category: ['Ramen', 'Sushi'], Status: 'Visited', ...place })],
  visits: [], dishes: [], ...more,
});
const one = (...a) => transform(raw(...a))[0].place;

test('our score is the average, or Sarah alone when Choco has none', () => {
  assert.equal(one({ 'Sarah score': 4.4, 'Choco score': 3.9 }).score.ours, 4.2);
  assert.equal(one({ 'Sarah score': 4.5 }).score.ours, 4.5);
  assert.equal(one().score, null);
});

test('only "Given by us" counts as ours', () => {
  assert.equal(one({ 'Sarah score': 4, 'Score status': 'Given by us' }).score.proposed, false);
  assert.equal(one({ 'Sarah score': 4, 'Score status': 'Proposed by Claude' }).score.proposed, true);
  assert.equal(one({ 'Sarah score': 4 }).score.proposed, true);
});

test('only the restaurant website confirms a price', () => {
  const price = (s) => one({ 'Typical main CHF': 20, 'Price source': s }).price.unconfirmed;
  assert.equal(price('Restaurant website'), false);
  for (const s of ['Delivery app', 'Third-party guide', undefined]) assert.equal(price(s), true);
});

test('text hinting at home is withheld', () => {
  const seen = [];
  const [{ place }] = transform(raw({ Pros: 'Great value, close by', Cons: 'Salty' }), (k) => seen.push(k));
  assert.equal(place.pros, null);
  assert.equal(place.cons, 'Salty');
  assert.ok(seen.includes('Text withheld, it may hint at your home'));
});

test('visit notes, visit dates and Notion IDs are never published', () => {
  const out = JSON.stringify(transform(raw({}, {
    visits: [row('visits', 'visit-id', { Name: 'SECRET NAME', Place: ['p1'], Food: 4, Notes: 'SECRET NOTE' })],
  })).map((r) => r.place));
  assert.doesNotMatch(out, /SECRET|visit-id|"p1"/);
  assert.match(out, /"label":"Food","score":4/);
});

test('a dish shared by two places appears on both, Order first', () => {
  const places = ['a', 'b'].map((id) => row('places', id, { Name: 'Twin', Address: 'x' }));
  const dishes = [row('dishes', 'd1', { Name: 'Steak', Place: ['a', 'b'], Verdict: 'Skip' }), row('dishes', 'd2', { Name: 'Veg', Place: ['a', 'b'], Verdict: 'Order' })];
  const out = transform({ places, visits: [], dishes }).map((r) => r.place);
  assert.deepEqual(out.map((p) => p.dishes.map((d) => d.name)), [['Veg', 'Steak'], ['Veg', 'Steak']]);
  assert.deepEqual(out.map((p) => p.id), ['twin', 'twin-2']);
});

test('links: place ID is used, unsafe links are dropped', () => {
  assert.match(mapsUrl('A', 'B 1', 'ChIJx'), /query_place_id=ChIJx/);
  assert.equal(one({ 'Uber Eats': 'javascript:alert(1)' }).uberEatsUrl, null);
  assert.equal(one({ 'Uber Eats': 'https://ubereats.com.evil.test/x' }).uberEatsUrl, null);
  assert.equal(one({ 'Uber Eats': 'https://www.ubereats.com/ch/x' }).uberEatsUrl, 'https://www.ubereats.com/ch/x');
});

test('dish names lose the restaurant suffix only', () => {
  assert.equal(dishName('Tantanmen (Riki)', 'Riki Ramen Bā'), 'Tantanmen');
  assert.equal(dishName('Tantanmen (spicy)', 'Riki Ramen Bā'), 'Tantanmen (spicy)');
});

test('a renamed or empty Notion database stops the sync', () => {
  const r = raw();
  delete r.places[0].properties.Pros;
  assert.throws(() => checkColumns(r), /Pros/);
  assert.throws(() => checkColumns({ places: [], visits: [], dishes: [] }), /no places/);
});

test('addresses need an exact house number', () => {
  const hit = (detail) => [{ attrs: { detail, lat: 47.1234567, lon: 8.1 } }];
  assert.deepEqual(pickExact('Bäckerstrasse 37, 8004 Zürich', hit('baeckerstrasse 37 8004 zuerich 261 zuerich ch zh')), { lat: 47.12346, lng: 8.1 });
  assert.equal(pickExact('Lutherstrasse 2, 8004 Zürich', hit('lutherstrasse 20 8004 zuerich 261 zuerich ch zh')), null);
  assert.equal(pickExact('Bahnhofplatz, 8001 Zürich', hit('bahnhofplatz 1 8001 zuerich 261 zuerich ch zh')), null);
});

test('ShopVille has no house number, so it uses a fixed spot', () => {
  assert.equal(landmark('ShopVille, Bahnhofplatz, 8001 Zürich').lat, 47.3778);
  assert.equal(landmark('Bahnhofplatz, 8001 Zürich'), null);
});

test('photos lose GPS and all other metadata, and are shrunk', async () => {
  const withGps = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#a33' } })
    .withExif({ IFD0: { Model: 'Phone' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '47/1 22/1 0/1' } }).jpeg().toBuffer();
  assert.ok((await sharp(withGps).metadata()).exif, 'the test photo must start with EXIF');
  const { data, width } = await compress(withGps);
  const meta = await sharp(data).metadata();
  assert.equal(width, 1280);
  assert.equal(meta.format, 'webp');
  for (const k of ['exif', 'xmp', 'iptc', 'icc']) assert.equal(meta[k], undefined);
});

test('orders: private notes, Notion ids and hints at home stay out', () => {
  const orders = [
    row('orders', 'order-id', { Name: 'Bread bag', Type: 'Too Good To Go', From: 'Bakery', 'Sarah score': 4, 'Choco score': 3, 'Price CHF': 6, 'Worth CHF': 18, Pros: 'Right around the corner', 'Private notes': 'SECRET' }),
    row('orders', 'o2', { Name: 'No type' }),
  ];
  const out = transformOrders(raw({}, { orders }));
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].score.ours, out[0].worth, out[0].pros, out[0].placeId], [3.5, 18, null, null]);
  assert.doesNotMatch(JSON.stringify(out), /SECRET|order-id/);
  assert.notEqual(publicId('436dba34-43a6-8181-9439-000bedd8a100'), publicId('436dba34-43a6-8181-9439-000bedd8a101'));
});

test('the address service gets three tries, then the last pin is used', async () => {
  const real = globalThis.fetch;
  let tries = 0;
  globalThis.fetch = async () => { tries += 1; throw new Error('down'); };
  try { await assert.rejects(geocode('Teststrasse 1, 8004 Zürich', 1)); } finally { globalThis.fetch = real; }
  assert.equal(tries, 3);
  const old = [{ id: 'a', address: 'x 1', lat: 1, lng: 2 }];
  assert.deepEqual(lastSpot({ id: 'a', address: 'x 1' }, old), { lat: 1, lng: 2 });
  assert.equal(lastSpot({ id: 'a', address: 'moved 2' }, old), null);
});
