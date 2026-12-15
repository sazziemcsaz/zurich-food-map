// Pure calculations, no page or map code, so they can be tested with Node.

// Phrases that could hint at where we live. The sync leaves such a text out, and the review form warns first.
const HOME_HINTS = /\b(close by|nearby|near us|near home|close to (us|home)|(from|near|around|opposite|next to) (our|my|the) (home|flat|house|place|apartment)|from home|our (street|flat|neighbourhood|neighborhood)|round the corner|around the corner|walk from (home|us)|downstairs from)\b/i;
export const hintsAtHome = (text) => HOME_HINTS.test(text ?? '');

/** Walking estimate: straight line, plus 30% for real streets, at 80 m a minute. */
export function walk(from, to) {
  if (!from || to.lat == null) return null;
  const rad = Math.PI / 180;
  const dLat = (to.lat - from.lat) * rad;
  const dLng = (to.lng - from.lng) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(from.lat * rad) * Math.cos(to.lat * rad) * Math.sin(dLng / 2) ** 2;
  const metres = 2 * 6371000 * Math.asin(Math.sqrt(a)) * 1.3;
  return { metres, minutes: Math.max(1, Math.round(metres / 80)) };
}

export const walkText = (w) => (w.minutes > 90 ? `${Math.round(w.metres / 1000)} km` : `${w.minutes} min`);

export const chf = (n) => `CHF ${Number.isInteger(n) ? n : n.toFixed(2)}`;

/** The dishes we say to order, for the list. */
export const whatToOrder = (p) => p.dishes.filter((d) => d.verdict === 'Order').map((d) => d.name).join(', ');

/** Orders of one kind, best first, unscored last. */
export const arrangeOrders = (orders, type) => orders.filter((o) => o.type === type)
  .sort((a, b) => (b.score?.ours ?? -1) - (a.score?.ours ?? -1) || a.name.localeCompare(b.name));

/** Filter, then nearest first. Without a location: best score first. Unknown values go last. */
export function arrange(places, category, here) {
  return places
    .filter((p) => category === 'All' || p.categories.includes(category))
    .map((p) => ({ ...p, walk: walk(here, p) }))
    .sort((a, b) => (a.walk?.metres ?? Infinity) - (b.walk?.metres ?? Infinity) || (b.score?.ours ?? -1) - (a.score?.ours ?? -1) || a.name.localeCompare(b.name));
}

/** "mit&ohne (Lochergut)" becomes "mit&ohne" on the map, where the place itself shows the branch. */
export const shortName = (name) => name.replace(/\s*\([^()]*\)$/, '');

/** Who gets a label first when space is tight: our own scores, then the best score, then the name. */
export const byPriority = (a, b) => (b.score ? !b.score.proposed : 0) - (a.score ? !a.score.proposed : 0)
  || (b.score?.ours ?? -1) - (a.score?.ours ?? -1) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** Position in pixels on Google's world map at a zoom level. */
export function worldPixel({ lat, lng }, zoom) {
  const size = 256 * 2 ** zoom;
  const sin = Math.sin(lat * Math.PI / 180);
  return { x: (lng + 180) / 360 * size, y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size };
}

const DOT = 7; // half the size of a dot, with a little air
const GAP = 3;
const overlap = (a, b) => a.x < b.x + b.w + GAP && b.x < a.x + a.w + GAP && a.y < b.y + b.h + GAP && b.y < a.y + a.h + GAP;
const dotBox = (p) => ({ x: p.x - DOT, y: p.y - DOT, w: 2 * DOT, h: 2 * DOT });

/** The label's box on one side of its dot. p: {x, y, w, h}. Must match .pin-label in styles.css. */
export function labelBox(p, side) {
  const { x, y, w, h } = p;
  return {
    right: { x: x + DOT + 2, y: y - h / 2, w, h },
    left: { x: x - DOT - 2 - w, y: y - h / 2, w, h },
    above: { x: x - w / 2, y: y - DOT - 2 - h, w, h },
    below: { x: x - w / 2, y: y + DOT + 2, w, h },
  }[side];
}

/** Picks one side per place, once. It never changes afterwards, so labels cannot move. */
export function chooseSides(points) {
  const taken = points.map(dotBox);
  return points.map((p, i) => {
    const clashes = (side) => taken.filter((b, j) => j !== i && overlap(labelBox(p, side), b)).length;
    const side = ['right', 'left', 'above', 'below'].reduce((best, s) => (clashes(s) < clashes(best) ? s : best));
    taken.push(labelBox(p, side));
    return side;
  });
}

/** Which labels have room right now. points: [{x, y, w, h, side}], most important first. */
export function visibleLabels(points) {
  const shown = [];
  return points.map((p, i) => {
    const box = labelBox(p, p.side);
    const room = !shown.some((b) => overlap(box, b)) && !points.some((o, j) => j !== i && overlap(box, dotBox(o)));
    if (room) shown.push(box);
    return room;
  });
}
