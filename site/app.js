import { arrange, arrangeOrders, chf, walk, walkText, whatToOrder } from './lib.js';
import { h } from './dom.js';
import { createMap } from './map.js';
import { canSignIn, isSignedIn, ordersToReview, renderOrderForm, renderPlaceForm, renderReview, renderSignIn, signOut } from './review.js';
import { recent, withRecent } from './store.js';

const WANT = 'Want to try';
// Kinds of food come from the data, most common first, so a new one shows up by itself.
const categories = () => {
  const count = new Map();
  state.places.flatMap((p) => p.categories).forEach((c) => count.set(c, (count.get(c) ?? 0) + 1));
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c]) => c);
};
const ORDER_TYPES = ['Uber Eats', 'Too Good To Go'];
const $ = (id) => document.getElementById(id);

// The location lives in this variable only. It is never saved, and never sent anywhere by this site.
const state = { places: [], orders: [], pending: [], again: false, updated: null, category: 'All', orderType: ORDER_TYPES[0], here: null, view: 'map', map: null, mapStarted: false, centreWanted: false };

const date = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

// ---------- Map and list ----------

function renderFilters() {
  const [options, key, redraw] = state.view === 'orders' ? [ORDER_TYPES, 'orderType', renderOrders] : [['All', WANT, ...categories()], 'category', renderPlaces];
  const again = state.view === 'orders' && h('button', { class: 'chip', type: 'button', 'aria-pressed': String(state.again),
    onclick: (e) => { state.again = !state.again; e.target.setAttribute('aria-pressed', String(state.again)); renderOrders(); } }, 'Order again');
  $('filters').replaceChildren(...options.map((c) => {
    const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(c === state[key]) }, c);
    b.onclick = () => {
      state[key] = c;
      [...$('filters').children].forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      redraw();
    };
    return b;
  }), ...(again ? [again] : []));
}

// "~" marks a price from a delivery app or guide. Screen readers get the word instead.
const spoken = (text) => h('span', { class: 'spoken' }, text);
const money = (price) => [price.unconfirmed && h('span', { 'aria-hidden': 'true' }, '~'), price.unconfirmed && spoken('about '), chf(price.chf)].filter(Boolean);

/** Solid pink is our own score, dashed is one Claude proposed. The same as on the map. */
const badge = (score) => h('span', { class: score.proposed ? 'badge proposed' : 'badge' },
  spoken(score.proposed ? 'proposed by Claude ' : 'rated '), score.ours.toFixed(1));

function row({ href, name, score, noScore, detail, price, small }) {
  return h('li', {}, h('a', { href },
    h('div', { class: 'what' }, h('div', { class: 'name' }, name),
      h('div', { class: 'meta' }, score ? badge(score) : h('span', {}, noScore), detail && h('span', { class: 'detail' }, detail))),
    (price || small) && h('div', { class: 'price' }, price, small && h('span', { class: 'small' }, small))));
}

function listRow(p) {
  const order = whatToOrder(p);
  return row({
    href: `#/place/${p.id}`, name: p.name, score: p.score, noScore: p.visited ? 'No score yet' : 'Not tried yet', detail: order && `Order: ${order}`,
    price: p.price && money(p.price), small: p.walk ? `${walkText(p.walk)} walk` : state.here && 'no exact address',
  });
}

const orderRow = (o) => row({
  href: `#/order/${o.id}`, name: o.name, score: o.score, noScore: 'No score yet', detail: o.from,
  price: o.chf !== null && chf(o.chf), small: o.worth !== null && `worth ${chf(o.worth)}`,
});

function renderOrders() {
  const shown = arrangeOrders(state.orders, state.orderType).filter((o) => !state.again || o.again === 'Yes');
  const waiting = state.pending.filter((o) => o.type === state.orderType);
  $('pending').replaceChildren(...(waiting.length ? [h('h2', {}, `To review (${waiting.length})`), h('ul', { class: 'list' }, waiting.map((o) => row({
    href: `#/order-edit/${o.id}`, name: o.from ?? 'Order', noScore: [o.date && date(o.date), 'Only you see this'].filter(Boolean).join('. '), price: o.chf !== null && chf(o.chf),
  })))] : []));
  const bags = state.orderType === 'Too Good To Go';
  $('title').textContent = bags ? 'Bags we saved' : 'What we ordered';
  $('list').replaceChildren(...(shown.length ? shown.map(orderRow) : [h('li', { class: 'empty' },
    h('p', { class: 'name' }, bags ? 'No bags yet' : 'No orders yet'),
    h('p', { class: 'meta' }, state.again ? 'Nothing marked “order again” yet.' : isSignedIn() ? 'Tap Add after your next one. It takes a minute.' : 'Our ratings will show up here.'))]));
  $('legend').textContent = bags
    ? 'Worth is what the food in the bag normally costs. Bags differ every time, so a score is for that one bag.'
    : 'Scores are for the food as it arrived, so they can differ from eating there.';
}

function renderPlaces() {
  const shown = state.category === WANT
    ? arrange(state.places, 'All', state.here).filter((p) => !p.visited)
    : arrange(state.places, state.category, state.here);
  $('title').textContent = state.here ? (state.view === 'map' ? 'Near you' : 'Nearest first') : (state.view === 'map' ? 'Zürich' : 'Best first');
  $('list').replaceChildren(...(shown.length ? shown.map(listRow) : [h('li', { class: 'meta' }, `${state.category === WANT ? 'Nothing on the to-try list.' : `No ${state.category.toLowerCase()} places yet.`}`)]));
  $('legend').textContent = 'Price is the typical main. ~ means it comes from a delivery app or guide, not the restaurant. '
    + 'Pink scores are ours. Dashed ones were proposed by Claude.'
    + (state.here ? ' Walking times are estimates.' : ' Tap Near me to sort by walking time.');
  state.map?.show(shown);
}

async function startMap() {
  if (state.mapStarted) return;
  state.mapStarted = true;
  const fail = (text) => { state.map = null; $('map').replaceChildren(h('p', { class: 'map-message' }, text)); };
  const key = window.FOOD_MAP?.mapsKey;
  if (key == null) return fail('The map is not set up yet. The list works.');
  window.gm_authFailure = () => fail('Google refused the map key. The list still works.');
  try {
    const map = await createMap($('map'), key, state.places);
    state.map = map;
    map.setHere(state.here);
    renderPlaces();
    if (state.centreWanted && state.here) showAroundMe();
    else map.fit(state.places);
  } catch {
    fail('The map could not load. The list still works.');
  }
}

// ---------- Location ----------

const showAroundMe = () => state.map?.around(state.here, arrange(state.places, state.category, state.here));

function locate({ centre }) {
  const button = $('locate');
  if (!navigator.geolocation) { $('status').textContent = 'This browser cannot share your location.'; return; }
  button.disabled = true;
  if (centre) $('status').textContent = 'Finding you';
  navigator.geolocation.getCurrentPosition((pos) => {
    state.here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
    button.disabled = false;
    $('status').textContent = '';
    state.map?.setHere(state.here);
    // Centring shows Google the area you are in, so it only happens after a tap.
    // If the map is still loading, startMap() centres it once it is ready.
    if (centre) { state.centreWanted = true; showAroundMe(); }
    route();
  }, (err) => {
    button.disabled = false;
    if (!centre) return;
    $('status').textContent = err.code === err.PERMISSION_DENIED
      ? 'Location is off for this site. Allow it in your browser settings to sort by walking time.'
      : 'Your location was not found. Please try again.';
  }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
}

// ---------- Place card ----------

const stat = (value, label, className) => h('div', {}, h('dt', {}, label), h('dd', {}, className ? h('span', { class: className }, value) : value));

const gallery = (item) => item.photos?.length > 0 && h('div', { class: 'photos' }, item.photos.map((f, i) =>
  h('a', { href: f.src, target: '_blank', rel: 'noopener' },
    h('img', { src: f.src, width: f.width, height: f.height, loading: 'lazy', alt: `Photo ${i + 1} of ${item.name}` }))));

const reviewLink = (href, text) => (isSignedIn() ? h('a', { class: 'chip', href }, text) : canSignIn && h('a', { class: 'back', href }, 'Sign in to review'));

function renderPlace(p) {
  const w = walk(state.here, p);
  const s = p.score;
  // Claude only ever proposes Sarah's score, so Choco's is always Choco's own.
  const who = (name, n, proposed = false) => n != null && stat(n.toFixed(1), name, proposed ? 'proposed' : null);
  const dishMark = p.price?.unconfirmed ? '~' : '';

  const photos = gallery(p);

  const scores = p.criteria.length && [h('h2', {}, 'Our scores'),
    p.criteria.map((c) => h('div', { class: 'row' }, h('span', {}, c.label), h('strong', {}, String(c.score))))];

  const dishes = p.dishes.length && [h('h2', {}, 'What we ate'), p.dishes.map((d) => h('div', { class: 'row dish' },
    h('div', {}, h('strong', {}, d.name), d.note && h('div', { class: 'meta' }, d.note)),
    h('div', { class: 'right' }, d.chf != null && `${dishMark}${chf(d.chf)}`, d.verdict && h('span', { class: `tag ${d.verdict.toLowerCase()}` }, d.verdict))))];

  const orders = arrangeOrders(state.orders.filter((o) => o.placeId === p.id), 'Uber Eats');
  const delivered = orders.length > 0 && [h('h2', {}, 'Delivered to us'), h('ul', { class: 'list' }, orders.map((o) => orderRow({ ...o, from: o.again && `Again: ${o.again}` })))];

  const opinion = (p.pros || p.cons || p.wouldReturn) && [h('h2', {}, 'Good and less good'),
    p.pros && h('p', {}, h('strong', {}, 'Good: '), p.pros), p.cons && h('p', {}, h('strong', {}, 'Less good: '), p.cons),
    p.wouldReturn && h('p', {}, h('strong', {}, 'Would go back: '), p.wouldReturn)];

  const price = p.price && [h('h2', {}, 'Price'),
    h('p', {}, 'Typical main ', money(p.price), p.price.unconfirmed ? '. Not confirmed by the restaurant.' : '. From the restaurant.'),
    p.price.note && h('p', {}, p.price.note),
    h('p', { class: 'small' }, [`Source: ${p.price.source ?? 'not recorded'}`, p.price.checked && `checked ${date(p.price.checked)}`].filter(Boolean).join(', '))];

  const title = h('h1', { tabindex: '-1' }, p.name);
  $('place').replaceChildren(
    h('header', { class: 'card-top' },
      h('div', { class: 'card-nav' }, h('a', { class: 'back', href: `#/${state.view}` }, `Back to ${state.view}`),
        reviewLink(`#/review/${p.id}`, s && !s.proposed ? 'Edit review' : 'Add review')),
      title,
      h('div', { class: 'meta' }, [p.address, p.categories.join(', '), p.occasion].filter(Boolean).join(' · ')),
      h('dl', { class: 'stats' },
        p.price && stat(money(p.price), 'typical main'),
        w && stat(walkText(w), 'estimated walk'),
        s && [who('Sarah', s.sarah, s.proposed), who('Choco', s.choco)])),
    h('main', { class: 'card' },
      !s && h('p', { class: 'meta' }, p.visited ? 'No score yet.' : 'We have not been here yet.'),
      s?.proposed && h('p', { class: 'meta' }, 'The dashed score was proposed by Claude from our notes. We have not confirmed it yet.'),
      ...[photos, scores, dishes, opinion, delivered, price].flat(2).filter(Boolean)),
    h('div', { class: 'actions' },
      h('a', { class: 'button', href: p.mapsUrl, target: '_blank', rel: 'noopener' }, 'Google Maps'),
      p.uberEatsUrl && h('a', { class: 'button second', href: p.uberEatsUrl, target: '_blank', rel: 'noopener' }, 'Uber Eats')));
  return title;
}

// ---------- Order card ----------

function renderOrder(o) {
  const place = state.places.find((p) => p.id === o.placeId);
  const title = h('h1', { tabindex: '-1' }, o.name);
  const opinion = [o.pros && h('p', {}, h('strong', {}, 'Good: '), o.pros), o.cons && h('p', {}, h('strong', {}, 'Less good: '), o.cons),
    o.again && h('p', {}, h('strong', {}, 'Would order again: '), o.again)].filter(Boolean);
  $('place').replaceChildren(
    h('header', { class: 'card-top' },
      h('div', { class: 'card-nav' }, h('a', { class: 'back', href: '#/orders' }, 'Back to orders'), reviewLink(`#/order-edit/${o.id}`, 'Edit')),
      title,
      h('div', { class: 'meta' }, [o.type, o.from].filter(Boolean).join(' from ')),
      h('dl', { class: 'stats' },
        o.chf !== null && stat(chf(o.chf), 'paid'), o.worth !== null && stat(chf(o.worth), 'worth'),
        o.score?.sarah != null && stat(o.score.sarah.toFixed(1), 'Sarah'), o.score?.choco != null && stat(o.score.choco.toFixed(1), 'Choco'))),
    h('main', { class: 'card' }, gallery(o), opinion.length ? [h('h2', {}, 'Good and less good'), opinion] : h('p', { class: 'meta' }, 'No notes yet.')),
    h('div', { class: 'actions', hidden: !place }, place && [h('a', { class: 'button', href: `#/place/${place.id}` }, `See ${place.name}`),
      o.type === 'Uber Eats' && place.uberEatsUrl && h('a', { class: 'button second', href: place.uberEatsUrl, target: '_blank', rel: 'noopener' }, 'Order on Uber Eats')]));
  return title;
}

// ---------- Sign-in link at the end of the list ----------

function renderAccount() {
  if (!canSignIn) return;
  $('account').replaceChildren(isSignedIn()
    ? h('button', { class: 'link', type: 'button', onclick: () => { signOut(); state.pending = []; asked = 0; route(); } }, 'Sign out')
    : h('a', { class: 'link', href: '#/signin', hidden: state.view === 'orders' }, 'Sign in to add reviews')); // Orders has its own link at the top
}

/** Shows a saved review straight away, and after a reload too, until the public site has it. */
function onSaved(kind, id, change) {
  recent.add(kind, id, change);
  take({ places: state.places, orders: state.orders, updated: null });
  if (kind === 'order') { state.orderType = change.type; state.pending = state.pending.filter((o) => o.id !== id); }
}

/** Uses a version of the public file, with what was saved here a moment ago on top. */
function take(data) {
  const { places, orders } = withRecent(data, recent.get());
  const before = new Map(state.places.map((p) => [p.id, JSON.stringify(p)]));
  Object.assign(state, { places, orders, updated: data.updated });
  places.filter((p) => before.get(p.id) !== JSON.stringify(p)).forEach((p) => state.map?.update(p));
}

async function load() {
  const res = await fetch('places.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error();
  return res.json();
}

/** Coming back to the page shows what the other one added in the meantime. Forms are left alone. */
async function refresh() {
  const [, page] = location.hash.split('/');
  if (document.hidden || ['review', 'order-new', 'order-edit', 'signin'].includes(page)) return;
  const data = await load().catch(() => null);
  if (!data || data.updated === state.updated) return;
  // The map makes its pins once, so a new restaurant needs a fresh page.
  if (data.places.map((p) => p.id).join() !== state.places.map((p) => p.id).join()) { location.reload(); return; }
  take(data);
  route();
}

// ---------- Pages: #/map, #/list, #/orders, #/place/<id>, #/order/<id>, and the forms ----------

const FORMS = {
  review: (id) => { const p = state.places.find((x) => x.id === id); return p && [() => renderReview($('place'), p, onSaved), { href: `#/place/${id}`, text: `Back to ${p.name}` }]; },
  'place-new': () => [() => renderPlaceForm($('place'), { categories: categories() }, onSaved), { href: '#/list', text: 'Back to list' }],
  'order-edit': (id) => { const o = [...state.orders, ...state.pending].find((x) => x.id === id); return o && [() => renderOrderForm($('place'), o, { shops: shops() }, onSaved), { href: o.name ? `#/order/${id}` : '#/orders', text: o.name ? `Back to ${o.name}` : 'Back to orders' }]; },
  'order-new': () => [() => renderOrderForm($('place'), null, { type: state.orderType, shops: shops() }, onSaved), { href: '#/orders', text: 'Back to orders' }],
  signin: () => [() => { location.hash = '#/list'; }, { href: '#/list', text: 'Back to list' }],
};
const shops = () => [...new Set([...state.places.map((p) => p.name), ...state.orders.map((o) => o.from)])].filter(Boolean).sort((a, b) => a.localeCompare(b));

function route() {
  const [, page, id] = location.hash.split('/');
  const form = canSignIn && FORMS[page]?.(id);
  if (form) {
    const [open, back] = form;
    $('browse').hidden = true;
    $('place').hidden = false;
    document.title = 'Reviews · Zürich food map';
    // Signing in continues to the form that was asked for.
    if (isSignedIn()) open(); else renderSignIn($('place'), back, route);
    return;
  }
  const item = page === 'place' ? state.places.find((x) => x.id === id) : page === 'order' && state.orders.find((x) => x.id === id);
  const wasOpen = !$('place').hidden;
  $('browse').hidden = Boolean(item);
  $('place').hidden = !item;
  if (item) {
    document.title = `${item.name} · Zürich food map`;
    const title = page === 'order' ? renderOrder(item) : renderPlace(item);
    if (!wasOpen) title.focus();
    return;
  }
  state.view = ['list', 'orders'].includes(page) ? page : 'map';
  document.title = 'Zürich food map';
  $('browse').dataset.view = state.view;
  for (const v of ['map', 'list', 'orders']) {
    if (v === state.view) $(`tab-${v}`).setAttribute('aria-current', 'page');
    else $(`tab-${v}`).removeAttribute('aria-current');
  }
  $('locate').hidden = state.view === 'orders';
  $('add').hidden = !isSignedIn() && state.view !== 'orders';
  $('add').hidden ||= !canSignIn;
  $('add').href = state.view === 'orders' ? '#/order-new' : '#/place-new';
  $('add').textContent = isSignedIn() ? 'Add' : 'Sign in to add';
  if (state.view === 'orders' && isSignedIn()) loadPending();
  else $('pending').replaceChildren();
  renderFilters();
  if (state.view === 'orders') renderOrders(); else renderPlaces();
  renderAccount();
  if ($('map').offsetParent !== null) startMap();
}

let asked = 0;
/** Orders from receipts, fetched at most once a minute. */
async function loadPending() {
  if (Date.now() - asked < 60_000) return;
  asked = Date.now();
  const list = await ordersToReview().catch(() => null);
  if (!list) return;
  state.pending = list;
  if (state.view === 'orders') renderOrders();
}

async function start() {
  $('locate').onclick = () => locate({ centre: true });
  try { take(await load()); } catch {
    $('status').textContent = 'The places could not be loaded. Please reload the page.';
    return;
  }
  addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', refresh);
  matchMedia('(min-width: 900px)').addEventListener('change', route);
  route();
  // Allowed on an earlier visit: show walking times straight away, without moving the map.
  const permission = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
  if (permission?.state === 'granted') locate({ centre: false });
}

start();
