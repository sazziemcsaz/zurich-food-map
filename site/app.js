import { arrange, chf, walk, walkText } from './lib.js';
import { createMap } from './map.js';

const CATEGORIES = ['All', 'Ramen', 'Kebab', 'Pizza', 'Sushi'];
const $ = (id) => document.getElementById(id);

// The location lives in this variable only. It is never saved, and never sent anywhere by this site.
const state = { places: [], category: 'All', here: null, view: 'map', map: null, mapStarted: false, centreWanted: false };

/** Builds an element. Text always goes in as text, never as HTML. */
function h(tag, props = {}, ...children) {
  const { class: className, ...rest } = props;
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [k, v] of Object.entries(rest)) if (v != null) node.setAttribute(k, v);
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

const date = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

// ---------- Map and list ----------

function renderFilters() {
  $('filters').replaceChildren(...CATEGORIES.map((c) => {
    const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(c === state.category) }, c);
    b.onclick = () => {
      state.category = c;
      [...$('filters').children].forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      renderPlaces();
    };
    return b;
  }));
}

function listRow(p) {
  const bits = [];
  if (p.walk) bits.push(`${walkText(p.walk)} walk, `);
  else if (state.here) bits.push('exact address missing, ');
  if (!p.score) bits.push(p.visited ? 'no score yet' : 'not tried yet');
  else if (p.score.proposed) bits.push(h('span', { class: 'proposed' }, `${p.score.ours.toFixed(1)} proposed`));
  else bits.push(`rated ${p.score.ours.toFixed(1)}`);
  return h('li', {}, h('a', { href: `#/place/${p.id}` },
    h('div', {}, h('div', { class: 'name' }, p.name), h('div', { class: 'meta' }, bits)),
    p.price && h('div', { class: 'price' }, chf(p.price.chf), p.price.unconfirmed && h('span', { class: 'small' }, 'unconfirmed'))));
}

function renderPlaces() {
  const shown = arrange(state.places, state.category, state.here);
  $('title').textContent = state.here ? (state.view === 'map' ? 'Near you' : 'Nearest first') : (state.view === 'map' ? 'Zürich' : 'Best first');
  $('list').replaceChildren(...(shown.length ? shown.map(listRow) : [h('li', { class: 'meta' }, `No ${state.category.toLowerCase()} places yet.`)]));
  $('legend').textContent = 'Price is the typical main. Unconfirmed: from a delivery app or guide, not the restaurant. '
    + 'Dashed score: proposed by Claude. Solid score: given by us.'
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

function renderPlace(p) {
  const w = walk(state.here, p);
  const s = p.score;
  const who = (name, n) => stat(n == null ? '–' : n.toFixed(1), n != null && s.proposed ? `${name}, proposed` : name, n != null && s.proposed ? 'proposed' : null);
  const dishMark = p.price?.unconfirmed ? '~' : '';

  const photos = p.photos.length && h('div', { class: 'photos' }, p.photos.map((f, i) =>
    h('a', { href: f.src, target: '_blank', rel: 'noopener' },
      h('img', { src: f.src, width: f.width, height: f.height, loading: 'lazy', alt: `Photo ${i + 1} from ${p.name}` }))));

  const scores = p.criteria.length && [h('h2', {}, 'Our scores'),
    p.criteria.map((c) => h('div', { class: 'row' }, h('span', {}, c.label), h('strong', {}, String(c.score))))];

  const dishes = p.dishes.length && [h('h2', {}, 'What we ate'), p.dishes.map((d) => h('div', { class: 'row dish' },
    h('div', {}, h('strong', {}, d.name), d.note && h('div', { class: 'meta' }, d.note)),
    h('div', { class: 'right' }, d.chf != null && `${dishMark}${chf(d.chf)}`, d.verdict && h('span', { class: `tag ${d.verdict.toLowerCase()}` }, d.verdict))))];

  const opinion = (p.pros || p.cons) && [h('h2', {}, 'Good and less good'),
    p.pros && h('p', {}, h('strong', {}, 'Good: '), p.pros), p.cons && h('p', {}, h('strong', {}, 'Less good: '), p.cons)];

  const price = p.price && [h('h2', {}, 'Price'),
    h('p', {}, `Typical main ${chf(p.price.chf)}. `, p.price.unconfirmed ? h('strong', {}, 'Unconfirmed.') : 'From the restaurant.'),
    p.price.note && h('p', {}, p.price.note),
    h('p', { class: 'small' }, [`Source: ${p.price.source ?? 'not recorded'}`, p.price.checked && `checked ${date(p.price.checked)}`].filter(Boolean).join(', '))];

  const title = h('h1', { tabindex: '-1' }, p.name);
  $('place').replaceChildren(
    h('header', { class: 'card-top' },
      h('a', { class: 'back', href: `#/${state.view}` }, `Back to ${state.view}`),
      title,
      h('div', { class: 'meta' }, [p.address, p.categories.join(', '), p.occasion].filter(Boolean).join(' · ')),
      h('dl', { class: 'stats' },
        p.price && stat(chf(p.price.chf), p.price.unconfirmed ? 'main, unconfirmed' : 'typical main'),
        w && stat(walkText(w), 'estimated walk'),
        s && [who('Sarah', s.sarah), who('Choco', s.choco)])),
    h('main', { class: 'card' },
      !s && h('p', { class: 'meta' }, p.visited ? 'No score yet.' : 'We have not been here yet.'),
      s?.proposed && h('p', { class: 'meta' }, 'Dashed score: proposed by Claude from our notes, not given by us.'),
      ...[photos, scores, dishes, opinion, price].flat(2).filter(Boolean)),
    h('div', { class: 'actions' },
      h('a', { class: 'button', href: p.mapsUrl, target: '_blank', rel: 'noopener' }, 'Google Maps'),
      p.uberEatsUrl && h('a', { class: 'button second', href: p.uberEatsUrl, target: '_blank', rel: 'noopener' }, 'Uber Eats')));
  return title;
}

// ---------- Pages: #/map, #/list, #/place/<id> ----------

function route() {
  const [, page, id] = location.hash.split('/');
  const p = page === 'place' && state.places.find((x) => x.id === id);
  const wasOpen = !$('place').hidden;
  $('browse').hidden = Boolean(p);
  $('place').hidden = !p;
  if (p) {
    document.title = `${p.name} · Zürich food map`;
    const title = renderPlace(p);
    if (!wasOpen) title.focus();
    return;
  }
  state.view = page === 'list' ? 'list' : 'map';
  document.title = 'Zürich food map';
  $('browse').dataset.view = state.view;
  for (const v of ['map', 'list']) {
    if (v === state.view) $(`tab-${v}`).setAttribute('aria-current', 'page');
    else $(`tab-${v}`).removeAttribute('aria-current');
  }
  renderPlaces();
  if ($('map').offsetParent !== null) startMap();
}

async function start() {
  renderFilters();
  $('locate').onclick = () => locate({ centre: true });
  try {
    const res = await fetch('places.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error();
    state.places = (await res.json()).places;
  } catch {
    $('status').textContent = 'The places could not be loaded. Please reload the page.';
    return;
  }
  addEventListener('hashchange', route);
  matchMedia('(min-width: 900px)').addEventListener('change', route);
  route();
  // Allowed on an earlier visit: show walking times straight away, without moving the map.
  const permission = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
  if (permission?.state === 'granted') locate({ centre: false });
}

start();
