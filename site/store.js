// Small things kept on this device only: the personal code, unsaved drafts and reviews saved a moment ago.
const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage is blocked or full */ } };
const CODE = 'food-map-code';
const DRAFTS = 'food-map-drafts';
const RECENT = 'food-map-recent';

export const code = {
  get() { try { return localStorage.getItem(CODE); } catch { return null; } },
  set(value) { localStorage.setItem(CODE, value); },
  forget() { try { localStorage.removeItem(CODE); } catch { /* storage is blocked */ } },
};

// A draft remembers the values it started from, so it can tell your changes from somebody else's.
export const drafts = {
  get: (key) => read(DRAFTS)?.[key] ?? null,
  set(key, draft) { write(DRAFTS, { ...read(DRAFTS), [key]: draft }); },
  dropAll() { write(DRAFTS, {}); },
  drop(key) { const { [key]: _, ...rest } = read(DRAFTS) ?? {}; write(DRAFTS, rest); },
};

/** Keeps what you typed, and takes over everything that changed in Notion since. */
export function mergeDraft(draft, fresh) {
  if (!draft) return { ...fresh };
  return Object.fromEntries(Object.keys(fresh).map((k) => [k, draft.values[k] === draft.base[k] ? fresh[k] : draft.values[k] ?? fresh[k]]));
}

const KEEP = 15 * 60_000;
export const recent = {
  add(kind, id, data, now = Date.now()) {
    write(RECENT, [...(read(RECENT) ?? []).filter((r) => r.id !== id && now - r.at < KEEP), { kind, id, data, at: now }]);
  },
  get: () => read(RECENT) ?? [],
};

/** Puts reviews from a moment ago on top of a public file that was made before them. */
export function withRecent(data, saved, now = Date.now()) {
  const places = [...data.places];
  const orders = [...(data.orders ?? [])];
  for (const { kind, id, data: change, at } of saved) {
    if (now - at > KEEP || Date.parse(data.updated) > at) continue;
    const list = kind === 'order' ? orders : places;
    const i = list.findIndex((x) => x.id === id);
    if (i > -1) list[i] = { ...list[i], ...change };
    else list.push(change); // new since the public file was made
  }
  return { ...data, places, orders };
}
