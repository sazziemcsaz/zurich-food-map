// Sign-in and the forms. Everything goes to the review service, which saves it in Notion.
import { h } from './dom.js';
import { hintsAtHome } from './lib.js';
import { code, drafts, mergeDraft } from './store.js';

const API = window.FOOD_MAP?.reviewUrl;
export const canSignIn = Boolean(API);
export const isSignedIn = () => canSignIn && Boolean(code.get());
export const signOut = () => { code.forget(); drafts.dropAll(); };

class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }

async function api(path, body, as = code.get()) {
  let res;
  const isPhoto = body instanceof Blob;
  try {
    res = await fetch(`${API}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${as}`, ...(body && { 'Content-Type': isPhoto ? body.type : 'application/json' }) },
      body: body && (isPhoto ? body : JSON.stringify(body)),
      signal: AbortSignal.timeout(45_000),
    });
  } catch { throw new ApiError(0, 'No connection. Your text is still here. Please try again.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'Something went wrong. Please try again.');
  return data;
}

const page = (root, back, title, ...content) => {
  const heading = h('h1', { tabindex: '-1' }, title);
  root.replaceChildren(
    h('header', { class: 'card-top' }, h('a', { class: 'back', href: back.href }, back.text), heading),
    h('main', { class: 'card' }, content),
  );
  heading.focus();
};

export function renderSignIn(root, back, onDone) {
  const error = h('p', { class: 'error', role: 'alert' });
  // The fixed username lets the phone's password manager save the code.
  const input = h('input', { id: 'code', type: 'password', autocomplete: 'current-password', autocapitalize: 'off', spellcheck: 'false', required: true });
  const button = h('button', { class: 'button', type: 'submit' }, 'Sign in');
  const form = h('form', { class: 'form' },
    h('input', { type: 'text', autocomplete: 'username', value: 'food-map', hidden: true }),
    h('div', { class: 'field' }, h('label', { for: 'code' }, 'Your personal code'), input), error, button);
  form.onsubmit = async (e) => {
    e.preventDefault();
    button.disabled = true;
    error.textContent = '';
    try {
      await api('/me', null, input.value.trim());
      code.set(input.value.trim());
      onDone();
    } catch (err) {
      error.textContent = err.status === 401 ? 'That code is not right. Check it and try again.' : err.message;
      button.disabled = false;
    }
  };
  page(root, back, 'Sign in', h('p', { class: 'meta' }, 'For Sarah and Choco, to add and change reviews.'), form);
}

/** "4,5" and "4.5" both work. Returns undefined when empty and NaN when it makes no sense. */
export function readScore(text) {
  const t = text.trim().replace(',', '.');
  if (!t) return undefined;
  const n = /^\d(\.\d)?$/.test(t) ? Number(t) : NaN;
  return n >= 1 && n <= 5 ? n : NaN;
}

export function readMoney(text) {
  const t = text.trim().replace(/^chf\s*/i, '').replace(',', '.');
  if (!t) return undefined;
  return /^\d{1,3}(\.\d{1,2})?$/.test(t) ? Number(t) : NaN;
}

/**
 * Makes a phone photo small enough to send. Drawing it again on a canvas also drops everything
 * the camera stored with it, the location included. The sync strips it a second time.
 */
export async function shrinkPhoto(file, longest = 1600) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('photo'))), 'image/jpeg', 0.85));
}

/** Loads the orders from receipts that wait for a review. Only for people signed in. */
export const ordersToReview = () => api('/orders/to-review').then((r) => r.orders);

// ---------- One form for restaurants and orders ----------

const READ = { score: readScore, money: readMoney };
const isNumber = (field) => field.kind in READ;
const asTyped = (field, value) => String(value ?? '');

/** What differs from Notion. Emptied numbers and choices are left as they were. Invalid numbers come back as NaN. */
export function changes(fields, now, values) {
  const out = {};
  for (const f of fields) {
    if (f.only && !f.only(values)) continue;
    if (isNumber(f)) {
      const n = READ[f.kind](values[f.key]);
      if (n !== undefined && (n !== now[f.key] || f.confirm)) out[f.key] = n;
    } else if (f.kind === 'photos') {
      continue; // sent on their own after saving
    } else if (f.kind === 'tags') {
      if (values[f.key] !== (now[f.key] ?? []).join(', ') && values[f.key].trim()) out[f.key] = values[f.key].split(',').map((t) => t.trim()).filter(Boolean);
    } else if (f.kind === 'choice') {
      if (values[f.key] && values[f.key] !== now[f.key]) out[f.key] = values[f.key];
    } else if (values[f.key].trim() !== (now[f.key] ?? '').trim()) out[f.key] = values[f.key].trim();
  }
  return out;
}

const show = (field, v) => (v === '' ? 'Removed' : field.kind === 'score' ? v.toFixed(1) : field.kind === 'money' ? `CHF ${v.toFixed(2)}` : Array.isArray(v) ? v.join(', ') : v);

/**
 * form: { key, back, title, about, fields, now, send(changes), saved(result) }
 * fields: { key, label, kind: score|money|line|text|choice, half, hint, placeholder, options, suggest, required, only(values), confirm }
 */
async function renderForm(root, { key, back, title, about, load, fieldsFor, send, saved, photosTo }) {
  const here = location.hash;
  const stillHere = () => location.hash === here;
  const refuse = (err, node) => {
    if (err.status !== 401) { node.textContent = err.message; return; }
    // The code is no longer valid. Ask for it here and continue with the same draft.
    code.forget();
    dispatchEvent(new Event('hashchange'));
  };

  let now = {};
  if (load) {
    page(root, back, title, h('p', { class: 'meta', role: 'status' }, 'Getting the latest version'));
    try { now = await api(load); } catch (err) {
      if (!stillHere()) return;
      const error = h('p', { class: 'error', role: 'alert' });
      page(root, back, title, error);
      refuse(err, error);
      return;
    }
    if (!stillHere()) return;
  }

  const fields = fieldsFor(now);
  const base = Object.fromEntries(fields.filter((f) => f.kind !== 'photos').map((f) => [f.key, f.confirm ? '' : f.kind === 'tags' ? (now[f.key] ?? []).join(', ') : asTyped(f, now[f.key] ?? f.initial)]));
  let photos = []; // files are not kept in drafts, only while the page is open
  const values = mergeDraft(drafts.get(key), base);
  const remember = () => drafts.set(key, { base, values });

  function control(f, refresh) {
    const set = (v) => { values[f.key] = v; remember(); refresh(); };
    const shared = { id: f.key, placeholder: f.placeholder, autocomplete: 'off', 'aria-describedby': f.hint ? `${f.key}-hint` : null, oninput: (e) => set(e.target.value) };
    if (f.kind === 'photos') {
      const count = h('p', { class: 'small' }, photos.length ? `${photos.length} chosen` : 'Optional.');
      const input = h('input', { id: f.key, type: 'file', accept: 'image/*', multiple: true, onchange: (e) => {
        photos = [...e.target.files].slice(0, 6);
        count.textContent = photos.length ? `${photos.length} chosen${e.target.files.length > 6 ? ', the first 6 are used' : ''}` : 'Optional.';
      } });
      return [h('label', { for: f.key }, f.label), input, count];
    }
    if (f.kind === 'tags') {
      return [h('p', { class: 'label', id: `${f.key}-label` }, f.label), h('div', { class: 'choices wrap', role: 'group', 'aria-labelledby': `${f.key}-label` }, f.options.map((v) => {
        const picked = () => values[f.key].split(',').map((t) => t.trim()).filter(Boolean);
        return h('label', { class: 'choice' }, h('input', { type: 'checkbox', value: v, checked: picked().includes(v), onchange: (e) => {
          const next = e.target.checked ? [...picked(), v] : picked().filter((t) => t !== v);
          set(next.join(', '));
        } }), h('span', {}, v));
      })), f.hint && h('p', { class: 'small' }, f.hint)];
    }
    if (f.kind === 'choice') {
      return h('fieldset', {}, h('legend', {}, f.label), h('div', { class: 'choices' }, f.options.map((v) => h('label', { class: 'choice' },
        h('input', { type: 'radio', name: f.key, value: v, checked: values[f.key] === v, onchange: () => set(v) }), h('span', {}, v)))));
    }
    const input = f.kind === 'text'
      ? h('textarea', { ...shared, rows: '3', maxlength: '1000' })
      : h('input', { ...shared, inputmode: isNumber(f) ? 'decimal' : null, maxlength: '100', list: f.suggest ? `${f.key}-list` : null });
    input.value = values[f.key];
    return [h('label', { for: f.key }, f.label), input,
      f.suggest && h('datalist', { id: `${f.key}-list` }, f.suggest.map((value) => h('option', { value }))),
      f.hint && h('p', { class: 'small', id: `${f.key}-hint` }, f.hint)];
  }

  function showForm() {
    const error = h('p', { class: 'error', role: 'alert' });
    const boxes = [];
    const refresh = () => boxes.forEach(({ f, box }) => { box.hidden = Boolean(f.only && !f.only(values)); });
    for (const f of fields) boxes.push({ f, box: h('div', { class: f.half ? 'field half' : 'field' }, control(f, refresh)) });
    refresh();
    const form = h('form', { class: 'form', novalidate: true }, boxes.map((b) => b.box), error, h('button', { class: 'button', type: 'submit' }, 'Preview'));
    form.onsubmit = (e) => {
      e.preventDefault();
      const found = changes(fields, now, values);
      const visible = fields.filter((f) => !f.only || f.only(values));
      const empty = visible.find((f) => f.required && !values[f.key].trim());
      const wrong = visible.find((f) => Number.isNaN(found[f.key]));
      const odd = visible.find((f) => f.check && values[f.key].trim() && f.check(values[f.key].trim()));
      const problem = empty ? `Please fill in “${empty.label}”.`
        : wrong ? (wrong.kind === 'score' ? 'Scores go from 1 to 5, for example 4.5.' : `“${wrong.label}” needs a price, for example 12.50.`)
          : odd ? odd.check(values[odd.key].trim())
            : !Object.keys(found).length && !photos.length && 'Nothing has changed yet.';
      if (problem) { error.textContent = problem; document.getElementById((empty ?? wrong ?? odd)?.key)?.focus(); return; }
      showPreview(found);
    };
    page(root, back, title, about && h('p', { class: 'meta' }, about), form);
  }

  function showPreview(found) {
    const error = h('p', { class: 'error', role: 'alert' });
    const shown = fields.filter((f) => f.key in found);
    const hidden = shown.filter((f) => typeof found[f.key] === 'string' && hintsAtHome(found[f.key]));
    const button = h('button', { class: 'button', type: 'button' }, 'Save');
    const edit = h('button', { class: 'button second', type: 'button', onclick: showForm }, 'Keep editing');
    let result = null; // kept, so a failed photo does not save the text twice
    button.onclick = async () => {
      button.disabled = edit.disabled = true;
      button.textContent = 'Saving';
      try {
        if (!result) {
          result = Object.keys(found).length ? await send({ ...found, ...(load && { edited: now.edited }) }) : { publishing: true };
          drafts.drop(key);
        }
        const target = photosTo(result);
        while (photos.length) {
          button.textContent = `Saving photo ${photos.length === 1 ? '' : `(${photos.length} left)`}`.trim();
          const { publishing } = await api(target, await shrinkPhoto(photos[0]));
          photos.shift();
          result.publishing &&= publishing;
          result.photos = true;
        }
        const next = saved(result);
        if (stillHere()) showSaved(result, next);
      } catch (err) {
        if (!stillHere()) return;
        button.disabled = edit.disabled = false;
        button.textContent = 'Save';
        refuse(err, error);
      }
    };
    page(root, back, 'Preview',
      h('p', { class: 'meta' }, 'Anyone with the link can read this.'),
      h('dl', { class: 'preview' }, shown.map((f) => h('div', {}, h('dt', {}, f.label), h('dd', {}, show(f, found[f.key])))),
        photos.length > 0 && h('div', {}, h('dt', {}, 'Photos'), h('dd', {}, `${photos.length} new`))),
      photos.length > 0 && h('p', { class: 'warning' }, 'Photos are public. Check that none of them shows where you live, such as a window view or a door.'),
      hidden.length > 0 && h('p', { class: 'warning' }, `“${hidden.map((f) => f.label).join('” and “')}” may hint at where you live. It will be saved in Notion, but left off the site.`),
      error, h('div', { class: 'buttons' }, button, edit));
  }

  function showSaved({ publishing, photos: withPhotos }, links) {
    page(root, back, 'Saved',
      h('p', {}, withPhotos ? 'It is in Notion. The text shows here already, the photos in about a minute.' : 'It is in Notion, and you already see it here.'),
      publishing
        ? h('p', { class: 'meta' }, 'Everyone else sees it in about a minute.')
        : h('p', { class: 'warning' }, 'The public site did not update by itself. Your review is safe, but the GitHub key may have expired. Please tell Sarah.'),
      h('div', { class: 'buttons' }, links.map(([text, href], i) => h('a', { class: i ? 'button second' : 'button', href }, text))));
  }

  showForm();
}

const PHOTOS = { key: 'photos', label: 'Photos', kind: 'photos' };
const scores = (sarahHint) => [
  { key: 'sarah', label: 'Sarah', kind: 'score', half: true, placeholder: '1 to 5', hint: sarahHint, confirm: Boolean(sarahHint) },
  { key: 'choco', label: 'Choco', kind: 'score', half: true, placeholder: '1 to 5' },
];

export function renderReview(root, place, onSaved) {
  const back = { href: `#/place/${place.id}`, text: `Back to ${place.name}` };
  return renderForm(root, {
    key: `place/${place.id}`, back, title: 'Your review', about: place.name, load: `/places/${place.id}`,
    fieldsFor: (now) => [
      // A score Claude proposed is never filled in, so nobody confirms it by accident.
      ...scores(now.sarahProposed && `Claude proposed ${now.sarah}`),
      { key: 'pros', label: 'Good', kind: 'text', placeholder: 'Really nice, great noodles' },
      { key: 'cons', label: 'Less good', kind: 'text', placeholder: 'Long wait on Fridays' },
      { key: 'wouldReturn', label: 'Would you go back?', kind: 'choice', options: ['Yes', 'Maybe', 'No'] },
      PHOTOS,
    ],
    send: (body) => api(`/places/${place.id}`, body),
    photosTo: () => `/places/${place.id}/photos`,
    saved: ({ place: data }) => { if (data) onSaved('place', place.id, data); return [['Back to list', '#/list'], [`See ${place.name}`, back.href]]; },
  });
}

/** Adds an order, or changes one. shops: names to suggest for "Where from". */
export function renderOrderForm(root, order, { type, shops }, onSaved) {
  const back = order?.name ? { href: `#/order/${order.id}`, text: `Back to ${order.name}` } : { href: '#/orders', text: 'Back to orders' };
  const isBag = (values) => values.type === 'Too Good To Go';
  return renderForm(root, {
    key: order ? `order/${order.id}` : 'order/new', back, title: !order ? 'Add an order' : order.name ? 'Edit order' : 'Review this order', load: order && `/orders/${order.id}`,
    about: order && !order.name && `${order.from}${order.chf ? `, CHF ${order.chf.toFixed(2)}` : ''}. From your receipt.`,
    fieldsFor: () => [
      { key: 'type', label: 'What kind?', kind: 'choice', options: ['Uber Eats', 'Too Good To Go'], required: true, initial: type },
      { key: 'name', label: 'What was it?', kind: 'line', required: true, placeholder: 'Steak kebab, or bread bag' },
      { key: 'from', label: 'Where from?', kind: 'line', required: true, placeholder: 'Restaurant or shop', suggest: shops },
      ...scores(),
      { key: 'chf', label: 'You paid (CHF)', kind: 'money', half: true, placeholder: '12.50' },
      { key: 'worth', label: 'Worth (CHF)', kind: 'money', half: true, placeholder: '25', only: isBag },
      { key: 'pros', label: 'Good', kind: 'text', placeholder: 'Still hot, big portion' },
      { key: 'cons', label: 'Less good', kind: 'text', placeholder: 'Fries went soft' },
      { key: 'again', label: 'Would you order it again?', kind: 'choice', options: ['Yes', 'Maybe', 'No'] },
      PHOTOS,
    ],
    send: (body) => api(order ? `/orders/${order.id}` : '/orders', body),
    photosTo: (result) => `/orders/${result.order?.id ?? order.id}/photos`,
    saved: (result) => {
      const data = result.order ?? order;
      if (result.order) onSaved('order', data.id, data);
      return [['Back to orders', '#/orders'], [`See ${data.name}`, `#/order/${data.id}`], ...(order ? [] : [['Add another', '#/order-new/again']])];
    },
  });
}

/** Adds a restaurant: something to try, or somewhere we have been. */
export function renderPlaceForm(root, { categories }, onSaved) {
  const visited = (values) => values.status === 'Visited';
  return renderForm(root, {
    key: 'place/new', back: { href: '#/list', text: 'Back to list' }, title: 'Add a place',
    fieldsFor: () => [
      { key: 'status', label: 'Have you been?', kind: 'choice', options: ['Want to try', 'Visited'], required: true, initial: 'Want to try' },
      { key: 'name', label: 'Name', kind: 'line', required: true, placeholder: 'Ramen Bar Example (Wiedikon)' },
      { key: 'address', label: 'Address', kind: 'line', required: true, placeholder: 'Teststrasse 12, 8004 Zürich',
        hint: 'Street, number and postcode, as Google Maps shows it. Without them there is no pin.',
        check: (v) => (/\d+[a-z]?\s*,?\s*\d{4}\b/i.test(v) || /shopville/i.test(v) ? null : 'The address needs a house number and a postcode, for example Teststrasse 12, 8004 Zürich.') },
      { key: 'categories', label: 'Kind of food', kind: 'tags', options: categories, hint: 'Choose up to three.' },
      { key: 'other', label: 'Another kind (optional)', kind: 'line', placeholder: 'Burger', check: (v) => (v.length > 20 ? 'Please keep the kind of food short.' : null) },
      { key: 'maps', label: 'Google Maps link (optional)', kind: 'line', placeholder: 'Share > Copy link in Google Maps',
        check: (v) => (/^https:\/\/(maps\.app\.goo\.gl|goo\.gl|(www\.)?google\.(com|ch))\//.test(v) ? null : 'That does not look like a Google Maps link.') },
      { key: 'uberEats', label: 'Uber Eats link (optional)', kind: 'line', placeholder: 'https://www.ubereats.com/…',
        check: (v) => (/^https:\/\/(www\.)?ubereats\.com\//.test(v) ? null : 'That does not look like an Uber Eats link.') },
      ...scores().map((f) => ({ ...f, only: visited })),
      { key: 'pros', label: 'Good', kind: 'text', only: visited },
      { key: 'cons', label: 'Less good', kind: 'text', only: visited },
      { key: 'wouldReturn', label: 'Would you go back?', kind: 'choice', options: ['Yes', 'Maybe', 'No'], only: visited },
      { ...PHOTOS, only: visited },
    ],
    send: (body) => {
      const { other, ...rest } = body;
      body = { ...rest, categories: [...(body.categories ?? []), ...(other ? [other] : [])].slice(0, 3) };
      if (!body.categories.length) return Promise.reject(Object.assign(new Error('Please choose the kind of food.'), { status: 400 }));
      return api('/places', body);
    },
    photosTo: (result) => `/places/${result.place.id}/photos`,
    saved: ({ place }) => { onSaved('place', place.id, place); return [[`See ${place.name}`, `#/place/${place.id}`], ['Back to list', '#/list']]; },
  });
}
