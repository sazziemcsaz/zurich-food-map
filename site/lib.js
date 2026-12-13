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
 * points: [{x, y, w, keep}] in pixels. keep: the label's last offset from its point, {dx, dy}.
 * view: the visible map area {x, y, w, h}. Only used for the first layout.
 * Returns each label's centre as an offset from its point, so panning never changes it.
 */
export function layoutPins(points, { view = null, h = 44, gap = 4, far = 110 } = {}) {
  const box = (p, { dx, dy }, w = p.w) => ({ x: p.x + dx - w / 2, y: p.y + dy - h / 2, w, h });
  const offset = (p, b) => ({ dx: b.x + b.w / 2 - p.x, dy: b.y + h / 2 - p.y });
  const hits = (a, b) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
  const inside = (b) => !view || (b.x >= view.x + gap && b.y >= view.y + gap && b.x + b.w <= view.x + view.w - gap && b.y + b.h <= view.y + view.h - gap);
  const cost = (b, p) => Math.hypot(b.x + b.w / 2 - p.x, b.y + h / 2 - p.y);
  const dots = points.map((p) => ({ x: p.x - 4, y: p.y - 4, w: 8, h: 8 }));
  const clear = (b, i) => !dots.some((d, j) => j !== i && hits(b, d));
  const boxes = points.map(() => null);
  const free = (b) => !boxes.some((o) => o && hits(b, o));

  // First, every label that can stay where it was stays. Only very long lines are given up.
  points.forEach((p, i) => {
    if (!p.keep || Math.hypot(p.keep.dx, p.keep.dy) > far) return;
    const b = box(p, p.keep);
    if (free(b) && clear(b, i)) boxes[i] = b;
  });
  const kept = boxes.map(Boolean);

  // Then the others take the nearest free spot.
  points.forEach((p, i) => {
    if (boxes[i]) return;
    const spots = [];
    for (let ring = 0; ring < 6; ring++) {
      const dy = 12 + ring * (h + gap) + h / 2;
      for (const dx of [0, -0.3, 0.3, -0.6, 0.6, -1.1, 1.1]) {
        spots.push(box(p, { dx: dx * p.w, dy: -dy }), box(p, { dx: dx * p.w, dy }));
      }
    }
    // A label that has to move prefers a spot near its old one, so it does not flip to the other side.
    const jump = (b) => { const o = offset(p, b); return p.keep ? Math.hypot(o.dx - p.keep.dx, o.dy - p.keep.dy) : 0; };
    const flips = (b) => (p.keep && offset(p, b).dy * p.keep.dy < 0 ? 80 : 0);
    const rating = new Map(spots.map((b) => [b, cost(b, p) + 0.5 * jump(b) + flips(b)]));
    spots.sort((a, b) => rating.get(a) - rating.get(b));
    const open = spots.filter(free);
    // Best: fully visible and covering no other pin's point. Then relax one wish at a time.
    boxes[i] = open.find((b) => inside(b) && clear(b, i)) ?? open.find(inside) ?? open.find((b) => clear(b, i)) ?? open[0] ?? spots[0];
  });

  // Newly placed labels trade places when that shortens their lines. Shorter lines stop crossing.
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (let i = 0; i < boxes.length; i++) for (let j = 0; j < i; j++) {
      if (kept[i] || kept[j]) continue;
      const at = (from, w) => ({ x: from.x + from.w / 2 - w / 2, y: from.y, w, h });
      const [a, b] = [at(boxes[j], points[i].w), at(boxes[i], points[j].w)];
      const shorter = cost(a, points[i]) + cost(b, points[j]) < cost(boxes[i], points[i]) + cost(boxes[j], points[j]) - 1;
      const fits = !hits(a, b) && inside(a) && inside(b) && boxes.every((o, k) => k === i || k === j || (!hits(a, o) && !hits(b, o)));
      if (shorter && fits) { boxes[i] = a; boxes[j] = b; changed = true; }
    }
    if (!changed) break;
  }
  return points.map((p, i) => offset(p, boxes[i]));
}
