import test from 'node:test';
import assert from 'node:assert/strict';
import { arrange, chf, layoutPins, walk, walkText } from '../site/lib.js';

const here = { lat: 47.37, lng: 8.53 };
const at = (name, north, score, categories = ['Ramen']) => ({ name, categories, lat: north === null ? null : 47.37 + north, lng: 8.53, score: score && { ours: score } });

test('walking time: 1 km as the crow flies is about 16 minutes', () => {
  assert.equal(walk(here, { lat: 47.37 + 1000 / 111195, lng: 8.53 }).minutes, 16);
  assert.equal(walk(null, here), null);
  assert.equal(walk(here, { lat: null }), null);
  assert.equal(walkText({ minutes: 200, metres: 16000 }), '16 km');
});

test('nearest first with a location, places without a pin last', () => {
  const list = [at('none', null, 5), at('far', 0.02, 5), at('close', 0.001, 1)];
  assert.deepEqual(arrange(list, 'All', here).map((p) => p.name), ['close', 'far', 'none']);
});

test('best score first without a location, unscored last', () => {
  const list = [at('new', 0.001, null), at('ok', 0.001, 3), at('best', null, 4.7)];
  assert.deepEqual(arrange(list, 'All', null).map((p) => p.name), ['best', 'ok', 'new']);
});

test('a place with two categories shows under both', () => {
  const list = [at('both', 0, 4, ['Sushi', 'Ramen'])];
  for (const c of ['Sushi', 'Ramen', 'All']) assert.equal(arrange(list, c, null).length, 1);
  assert.equal(arrange(list, 'Pizza', null).length, 0);
});

test('prices', () => { assert.equal(chf(28), 'CHF 28'); assert.equal(chf(14.5), 'CHF 14.50'); });

const boxOf = (p, o, h = 44) => ({ x: p.x + o.dx - p.w / 2, y: p.y + o.dy - h / 2 });

test('ten pins on almost the same spot do not cover each other', () => {
  const points = Array.from({ length: 10 }, (_, i) => ({ x: 200 + i * 6, y: 200 + (i % 3) * 5, w: 120 }));
  const boxes = layoutPins(points).map((o, i) => boxOf(points[i], o));
  for (let i = 0; i < 10; i++) for (let j = 0; j < i; j++) {
    const [a, b] = [boxes[i], boxes[j]];
    assert.ok(Math.abs(a.x - b.x) >= 120 || Math.abs(a.y - b.y) >= 44, `pins ${i} and ${j} overlap`);
  }
});

test('the first layout stays inside the visible map when there is room', () => {
  const view = { x: 0, y: 0, w: 390, h: 340 };
  const points = [[5, 170], [385, 170], [195, 5], [195, 335], [190, 170], [200, 172]].map(([x, y]) => ({ x, y, w: 120 }));
  layoutPins(points, { view }).forEach((o, i) => {
    const b = boxOf(points[i], o);
    assert.ok(b.x >= 0 && b.x + 120 <= 390 && b.y >= 0 && b.y + 44 <= 340, JSON.stringify(b));
  });
});

test('labels that still fit stay exactly where they were', () => {
  const points = [[100, 100], [400, 120], [250, 400]].map(([x, y]) => ({ x, y, w: 120 }));
  const first = layoutPins(points);
  const zoomedIn = points.map((p, i) => ({ ...p, x: p.x * 2, y: p.y * 2, keep: first[i] }));
  assert.deepEqual(layoutPins(zoomedIn), first);
});

test('a label that has to move stays on the same side of its point', () => {
  const points = [{ x: 300, y: 300, w: 120, keep: { dx: 0, dy: -190 } }, { x: 380, y: 310, w: 120, keep: { dx: 0, dy: -34 } }];
  const [moved, still] = layoutPins(points);
  assert.ok(moved.dy < 0 && moved.dy > -190, JSON.stringify(moved));
  assert.deepEqual(still, { dx: 0, dy: -34 });
});
