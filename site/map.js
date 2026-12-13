// Google map with our own HTML pins, so they look exactly like the design.
import { byPriority, chooseSides, shortName, visibleLabels, worldPixel } from './lib.js';

const CENTRE = { lat: 47.3745, lng: 8.5285 }; // Stauffacher area, only until the pins are fitted
const STYLES = [
  { elementType: 'geometry', stylers: [{ color: '#3A1820' }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#D9B8BC' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#2B0F16' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#58303A' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ visibility: 'off' }] },
  { featureType: 'road.local', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit.line', elementType: 'geometry', stylers: [{ color: '#4A222C' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#1F2F45' }] },
];

function loadGoogle(key) {
  return new Promise((resolve, reject) => {
    window.foodMapReady = resolve;
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({ key, v: 'quarterly', loading: 'async', callback: 'foodMapReady', language: 'en', region: 'CH' })}`;
    s.onerror = () => reject(new Error('Google Maps did not load'));
    document.head.append(s);
  });
}

const el = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text ?? '' });

/** A dot on the exact spot, with the name and rating beside it. Both open the place. */
function pinElement(p) {
  const score = p.score ? p.score.ours.toFixed(1) : p.visited ? '' : 'new';
  const a = el('a', `pin${p.score && !p.score.proposed ? ' ours' : ''}`);
  a.href = `#/place/${p.id}`;
  a.draggable = false;
  a.setAttribute('aria-label', `${p.name}, ${p.score ? `${p.score.proposed ? 'proposed score' : 'rated'} ${score}` : p.visited ? 'no score' : 'not tried yet'}`);
  const label = el('span', 'pin-label', shortName(p.name));
  if (score) label.append(el('span', p.score?.proposed ? 'pin-score proposed' : 'pin-score', score));
  a.append(el('span', 'pin-dot'), label);
  return { a, label };
}

export async function createMap(node, key, allPlaces) {
  await loadGoogle(key);
  const g = window.google.maps;
  node.replaceChildren();
  const map = new g.Map(node, {
    center: CENTRE, zoom: 14, styles: STYLES, backgroundColor: '#3A1820',
    disableDefaultUI: true, zoomControl: matchMedia('(pointer: fine)').matches, clickableIcons: false, gestureHandling: 'greedy',
  });

  let here = null;
  let shownIds = new Set();
  // Most important first. Every pin is made once and kept, so filters only hide and show.
  const pins = allPlaces.filter((p) => p.lat != null).sort(byPriority).map((p) => ({ place: p, ...pinElement(p) }));
  const layer = el('div');
  layer.style.visibility = 'hidden'; // until the labels are measured and placed
  const me = el('div', 'me');
  me.setAttribute('role', 'img');
  me.setAttribute('aria-label', 'You are here');

  const overlay = new g.OverlayView();
  overlay.onAdd = () => overlay.getPanes().floatPane.append(layer);
  overlay.onRemove = () => layer.remove();
  const put = (node, { x, y }) => { node.style.left = `${x}px`; node.style.top = `${y}px`; };
  layer.append(...pins.map((pin) => pin.a), me);
  pins.forEach((pin) => g.OverlayView.preventMapHitsFrom(pin.a));

  // Google calls draw() when the pixel grid changes: after a zoom, and sometimes after a long pan.
  overlay.draw = () => {
    const projection = overlay.getProjection();
    if (!projection) return;
    const px = (spot) => { const p = projection.fromLatLngToDivPixel(new g.LatLng(spot.lat, spot.lng)); return { x: p.x, y: p.y }; };
    pins.filter((pin) => pin.resized && pin.label.offsetWidth).forEach((pin) => { pin.w = pin.label.offsetWidth; pin.resized = false; });
    const active = pins.filter((pin) => shownIds.has(pin.place.id));
    const points = active.map((pin) => ({ ...px(pin.place), w: pin.w, h: pin.h, side: pin.side }));
    const room = visibleLabels(points);
    active.forEach((pin, i) => {
      put(pin.a, points[i]);
      pin.a.classList.toggle('quiet', !room[i]);
    });
    me.hidden = !here;
    if (here) put(me, px(here));
  };
  overlay.setMap(map);

  // Each label gets its side of the dot once, worked out at street zoom. It needs the web font to know the widths.
  await Promise.all([new Promise((resolve) => { g.event.addListenerOnce(map, 'idle', resolve); }), document.fonts?.ready]);
  pins.forEach((pin) => { pin.w = pin.label.offsetWidth; pin.h = pin.label.offsetHeight; });
  const sides = chooseSides(pins.map((pin) => ({ ...worldPixel(pin.place, 15), w: pin.w, h: pin.h })));
  pins.forEach((pin, i) => { pin.side = sides[i]; pin.a.classList.add(sides[i]); });

  return {
    show(places) {
      shownIds = new Set(places.map((p) => p.id));
      pins.forEach((pin) => { pin.a.hidden = !shownIds.has(pin.place.id); });
      overlay.draw();
      layer.style.visibility = '';
    },
    /** A new score shows on the label straight away. Its side of the dot stays the same. */
    update(place) {
      const pin = pins.find((x) => x.place.id === place.id);
      if (!pin) return;
      const fresh = pinElement(place);
      g.OverlayView.preventMapHitsFrom(fresh.a);
      fresh.a.classList.add(pin.side);
      fresh.a.hidden = pin.a.hidden;
      pin.a.replaceWith(fresh.a);
      Object.assign(pin, { place, ...fresh });
      pin.resized = true; // measured on the next draw, because a hidden map has no sizes
    },
    fit(places) {
      const bounds = new g.LatLngBounds();
      places.filter((p) => p.lat != null).forEach((p) => bounds.extend({ lat: p.lat, lng: p.lng }));
      if (!bounds.isEmpty()) map.fitBounds(bounds, { top: 40, bottom: 40, left: 40, right: 140 });
    },
    setHere(spot) { here = spot; overlay.draw(); },
    /** Frames you and the nearest places. Far from all of them, it only centres on you. */
    around(spot, nearest) {
      const close = nearest.filter((p) => p.walk && p.walk.metres < 6000).slice(0, 3);
      if (!close.length) { map.setCenter(spot); map.setZoom(15); return; }
      const bounds = new g.LatLngBounds();
      // The small margin around you stops the map zooming in too far.
      for (const d of [-0.002, 0.002]) bounds.extend({ lat: spot.lat + d, lng: spot.lng + d });
      close.forEach((p) => bounds.extend({ lat: p.lat, lng: p.lng }));
      map.fitBounds(bounds, { top: 40, bottom: 40, left: 40, right: 110 });
    },
  };
}
