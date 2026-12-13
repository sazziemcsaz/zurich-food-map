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
 * points: [{x, y, w}] in pixels. view: the visible map area {x, y, w, h}, if known.
 * Returns the top-left corner of each label.
 */
export function layoutPins(points, view = null, h = 44, gap = 4) {
  const hits = (a, b) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
  const onScreen = (p) => view && p.x >= view.x && p.y >= view.y && p.x <= view.x + view.w && p.y <= view.y + view.h;
  // Only pins whose point is visible need to stay inside the visible area.
  const inside = (b, p) => !onScreen(p) || (b.x >= view.x + gap && b.y >= view.y + gap && b.x + b.w <= view.x + view.w - gap && b.y + b.h <= view.y + view.h - gap);
  const cost = (b, p) => Math.hypot(b.x + b.w / 2 - p.x, b.y + h / 2 - p.y);
  const dots = points.map((p) => ({ x: p.x - 4, y: p.y - 4, w: 8, h: 8 }));
  const boxes = [];

  points.forEach((p, i) => {
    const spots = [];
    for (let ring = 0; ring < 6; ring++) {
      const up = 12 + ring * (h + gap);
      for (const dx of [0, -0.3, 0.3, -0.6, 0.6, -1.1, 1.1]) {
        const x = p.x - p.w / 2 + dx * p.w;
        spots.push({ x, y: p.y - up - h, w: p.w, h }, { x, y: p.y + up, w: p.w, h });
      }
    }
    spots.sort((a, b) => cost(a, p) - cost(b, p));
    const free = spots.filter((b) => !boxes.some((o) => hits(b, o)));
    const clear = (b) => !dots.some((d, j) => j !== i && hits(b, d));
    // Best: fully visible and covering no other pin's point. Then relax one wish at a time.
    boxes.push(free.find((b) => inside(b, p) && clear(b)) ?? free.find((b) => inside(b, p)) ?? free.find(clear) ?? free[0] ?? spots[0]);
  });

  // Two labels trade places when that shortens their lines. Shorter lines stop crossing.
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (let i = 0; i < boxes.length; i++) for (let j = 0; j < i; j++) {
      const at = (from, w) => ({ x: from.x + from.w / 2 - w / 2, y: from.y, w, h });
      const [a, b] = [at(boxes[j], points[i].w), at(boxes[i], points[j].w)];
      const shorter = cost(a, points[i]) + cost(b, points[j]) < cost(boxes[i], points[i]) + cost(boxes[j], points[j]) - 1;
      const fits = !hits(a, b) && inside(a, points[i]) && inside(b, points[j]) && boxes.every((o, k) => k === i || k === j || (!hits(a, o) && !hits(b, o)));
      if (shorter && fits) { boxes[i] = a; boxes[j] = b; changed = true; }
    }
    if (!changed) break;
  }
  return boxes.map(({ x, y }) => ({ x, y }));
}
