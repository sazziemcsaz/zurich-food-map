import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.window ??= {}; // review.js reads its settings from the page
const { readScore } = await import('../site/review.js');
import { arrange, byPriority, chf, chooseSides, labelBox, shortName, visibleLabels, walk, walkText, whatToOrder, worldPixel } from '../site/lib.js';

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

const size = { w: 110, h: 24 };
const crowd = [[200, 200], [212, 206], [190, 214], [320, 200], [205, 330]].map(([x, y]) => ({ x, y, ...size }));

test('shown labels never cover each other or another dot', () => {
  const sides = chooseSides(crowd);
  for (const zoom of [0.5, 1, 2, 4, 8]) {
    const points = crowd.map((p, i) => ({ ...p, x: p.x * zoom, y: p.y * zoom, side: sides[i] }));
    const boxes = points.map((p) => labelBox(p, p.side)).filter((_, i) => visibleLabels(points)[i]);
    for (const a of boxes) for (const b of boxes) {
      if (a !== b) assert.ok(a.x >= b.x + b.w || b.x >= a.x + a.w || a.y >= b.y + b.h || b.y >= a.y + a.h);
    }
  }
});

test('every label appears once you zoom in far enough', () => {
  const sides = chooseSides(crowd);
  assert.ok(visibleLabels(crowd.map((p, i) => ({ ...p, x: p.x * 16, y: p.y * 16, side: sides[i] }))).every(Boolean));
});

test('our own scores get a label first, then the best score', () => {
  const p = (id, ours, proposed) => ({ id, name: id, score: ours && { ours, proposed } });
  assert.deepEqual([p('new', null), p('good', 4.7, true), p('mine', 4.2, false)].sort(byPriority).map((x) => x.id), ['mine', 'good', 'new']);
});

test('short names and map positions', () => {
  assert.equal(shortName('mit&ohne (Lochergut)'), 'mit&ohne');
  assert.equal(shortName('Riki Ramen Bā'), 'Riki Ramen Bā');
  assert.deepEqual(worldPixel({ lat: 0, lng: 0 }, 0), { x: 128, y: 128 });
});

test('scores can be typed with a comma or a point', () => {
  assert.deepEqual(['4,5', ' 4.5 ', '5', ''].map(readScore), [4.5, 4.5, 5, undefined]);
  for (const bad of ['0', '6', '5.1', 'good', '4.55', '-3']) assert.ok(Number.isNaN(readScore(bad)), bad);
});

test('the list names only the dishes marked Order', () => {
  const dishes = [{ name: 'Chicken', verdict: 'Order' }, { name: 'Steak', verdict: 'Skip' }, { name: 'Ayran', verdict: null }, { name: 'Falafel', verdict: 'Order' }];
  assert.equal(whatToOrder({ dishes }), 'Chicken, Falafel');
  assert.equal(whatToOrder({ dishes: [] }), '');
});
