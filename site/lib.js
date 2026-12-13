// Pure calculations, no page or map code, so they can be tested with Node.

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

/** Filter, then nearest first. Without a location: best score first. Unknown values go last. */
export function arrange(places, category, here) {
  return places
    .filter((p) => category === 'All' || p.categories.includes(category))
    .map((p) => ({ ...p, walk: walk(here, p) }))
    .sort((a, b) => (a.walk?.metres ?? Infinity) - (b.walk?.metres ?? Infinity) || (b.score?.ours ?? -1) - (a.score?.ours ?? -1) || a.name.localeCompare(b.name));
}

/**
 * Finds a free spot for each pin label close to its point, so neighbours stay readable.
 * points: [{x, y, w}] in pixels. Returns the top-left corner of each label.
 */
export function layoutPins(points, h = 44, gap = 4) {
  const placed = [];
  const hits = (a, b) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
  const dots = points.map((p) => ({ x: p.x - 4, y: p.y - 4, w: 8, h: 8 }));
  return points.map((p, i) => {
    const spots = [];
    for (let ring = 0; ring < 6; ring++) {
      const up = 12 + ring * (h + gap);
      for (const dx of [0, -0.55, 0.55, -1.1, 1.1]) {
        spots.push({ x: p.x - p.w / 2 + dx * p.w, y: p.y - up - h }, { x: p.x - p.w / 2 + dx * p.w, y: p.y + up });
      }
    }
    const cost = (s) => Math.hypot(s.x + p.w / 2 - p.x, s.y + h / 2 - p.y);
    const boxes = spots.sort((a, b) => cost(a) - cost(b)).map((s) => ({ ...s, w: p.w, h }));
    const free = boxes.filter((b) => !placed.some((o) => hits(b, o)));
    // Best: covers no other pin's point either. Otherwise any free spot, otherwise the nearest one.
    const box = free.find((b) => !dots.some((d, j) => j !== i && hits(b, d))) ?? free[0] ?? boxes[0];
    placed.push(box);
    return { x: box.x, y: box.y };
  });
}
