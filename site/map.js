// Google map with our own HTML pins, so they look exactly like the design.
import { chf, layoutPins } from './lib.js';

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

function pinElement(p) {
  const a = el('a', `pin${p.score && !p.score.proposed ? ' ours' : ''}`);
  a.href = `#/place/${p.id}`;
  a.draggable = false;
  const price = el('strong');
  price.append(p.price?.unconfirmed ? '~' : '', el('span', 'unit', 'CHF '), p.price ? chf(p.price.chf).slice(4) : '?');
  const score = p.score ? p.score.ours.toFixed(1) : p.visited ? '–' : 'new';
  a.append(price, el('span', p.score?.proposed ? 'proposed' : '', score));
  a.setAttribute('aria-label', [p.name,
    p.price && `${chf(p.price.chf)}${p.price.unconfirmed ? ', unconfirmed' : ''}`,
    p.score ? `${p.score.proposed ? 'proposed score' : 'rated'} ${score}` : p.visited ? 'no score' : 'not tried yet'].filter(Boolean).join(', '));
  return a;
}

export async function createMap(node, key) {
  await loadGoogle(key);
  const g = window.google.maps;
  node.replaceChildren();
  const map = new g.Map(node, {
    center: CENTRE, zoom: 14, styles: STYLES, backgroundColor: '#3A1820',
    disableDefaultUI: true, zoomControl: matchMedia('(pointer: fine)').matches, clickableIcons: false, gestureHandling: 'greedy',
  });

  let pins = [];
  let here = null;
  let ready = false; // true once the first view has settled
  // Label offsets per zoom level. The same zoom always gives the same picture, wherever you pan.
  let layouts = new Map();
  let last = new Map(); // place id -> its latest offset, the starting point for the next zoom
  const layer = el('div');
  const lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  lines.setAttribute('class', 'pin-lines');
  const me = el('div', 'me');
  me.setAttribute('role', 'img');
  me.setAttribute('aria-label', 'You are here');

  const overlay = new g.OverlayView();
  overlay.onAdd = () => overlay.getPanes().floatPane.append(layer);
  overlay.onRemove = () => layer.remove();
  function layout(projection, points) {
    const zoom = map.getZoom();
    if (layouts.has(zoom)) return layouts.get(zoom);
    // Many pins on a small map: shorter labels without "CHF". Not tied to the zoom, so labels never change size while you move.
    layer.classList.toggle('compact', pins.length > 6 && node.clientWidth < 700);
    const h = pins[0]?.label.offsetHeight || 44;
    // The very first layout keeps every label inside the screen. Later ones only avoid overlaps.
    const corner = projection.fromLatLngToDivPixel(projection.fromContainerPixelToLatLng(new g.Point(0, 0)));
    const view = last.size ? null : { x: corner.x, y: corner.y, w: node.clientWidth, h: node.clientHeight };
    const offsets = layoutPins(points.map((p, i) => ({ ...p, w: pins[i].label.offsetWidth, keep: last.get(pins[i].place.id) })), { view, h });
    layouts.set(zoom, offsets);
    return offsets;
  }

  // Google calls draw() when the pixel grid changes: after a zoom, and sometimes after a long pan.
  overlay.draw = () => {
    const projection = overlay.getProjection();
    if (!projection || !ready) return;
    const px = (spot) => { const p = projection.fromLatLngToDivPixel(new g.LatLng(spot.lat, spot.lng)); return { x: p.x, y: p.y }; };
    const points = pins.map((pin) => px(pin.place));
    const offsets = layout(projection, points);
    lines.replaceChildren(...pins.map((pin, i) => {
      const { x, y } = points[i];
      const { dx, dy } = offsets[i];
      last.set(pin.place.id, offsets[i]);
      place(pin.dot, x, y);
      place(pin.label, x + dx, y + dy);
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      Object.entries({ x1: x, y1: y, x2: x + dx, y2: y + dy }).forEach(([k, v]) => line.setAttribute(k, v));
      return line;
    }));
    me.hidden = !here;
    if (here) { const p = px(here); place(me, p.x, p.y); }
  };
  overlay.setMap(map);
  // Labels appear once the first view has settled, so they are not seen jumping into place.
  const settled = new Promise((resolve) => { g.event.addListenerOnce(map, 'idle', resolve); });
  // They are measured for the layout, so the web font has to be in as well.
  Promise.all([settled, document.fonts?.ready]).then(() => { ready = true; overlay.draw(); });
  const place = (node, x, y) => { node.style.left = `${x}px`; node.style.top = `${y}px`; };

  return {
    show(places) {
      const shown = places.filter((p) => p.lat != null);
      const same = shown.length === pins.length && shown.every((p) => pins.some((pin) => pin.place.id === p.id));
      if (same) return; // re-sorting the list must not touch the map
      layouts = new Map();
      pins = places.filter((p) => p.lat != null).map((p) => {
        const label = pinElement(p);
        g.OverlayView.preventMapHitsFrom(label);
        return { place: p, label, dot: el('div', 'pin-dot') };
      });
      layer.replaceChildren(lines, ...pins.map((p) => p.dot), me, ...pins.map((p) => p.label));
      overlay.draw();
    },
    fit(places) {
      const bounds = new g.LatLngBounds();
      places.filter((p) => p.lat != null).forEach((p) => bounds.extend({ lat: p.lat, lng: p.lng }));
      if (!bounds.isEmpty()) map.fitBounds(bounds, { top: 110, bottom: 24, left: 56, right: 56 });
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
      map.fitBounds(bounds, { top: 80, bottom: 30, left: 56, right: 56 });
    },
  };
}
