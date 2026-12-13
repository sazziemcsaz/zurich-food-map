// Sign-in and the review form. Reviews go to the review service, which saves them in Notion.
import { h } from './dom.js';
import { hintsAtHome } from './lib.js';

const API = window.FOOD_MAP?.reviewUrl;
const KEY = 'food-map-code';
const drafts = new Map(); // unsaved forms, so going back by accident loses nothing

const readCode = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
export const canSignIn = Boolean(API);
export const isSignedIn = () => canSignIn && Boolean(readCode());
export function signOut() { try { localStorage.removeItem(KEY); } catch { /* storage is blocked */ } drafts.clear(); }

class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }

async function api(path, body, code = readCode()) {
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${code}`, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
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

export function renderSignIn(root, place, onDone) {
  const error = h('p', { class: 'error', role: 'alert' });
  // The fixed username lets the phone's password manager save the code.
  const code = h('input', { id: 'code', type: 'password', autocomplete: 'current-password', autocapitalize: 'off', spellcheck: 'false', required: true });
  const button = h('button', { class: 'button', type: 'submit' }, 'Sign in');
  const form = h('form', { class: 'form' },
    h('input', { type: 'text', autocomplete: 'username', value: 'food-map', hidden: true }),
    h('label', { for: 'code' }, 'Your personal code'), code, error, button);
  form.onsubmit = async (e) => {
    e.preventDefault();
    button.disabled = true;
    error.textContent = '';
    try {
      await api('/me', null, code.value.trim());
      localStorage.setItem(KEY, code.value.trim());
      onDone();
    } catch (err) {
      error.textContent = err.status === 401 ? 'That code is not right. Check it and try again.' : err.message;
      button.disabled = false;
    }
  };
  page(root, place ? { href: `#/place/${place.id}`, text: `Back to ${place.name}` } : { href: '#/list', text: 'Back to list' }, 'Sign in', h('p', { class: 'meta' }, 'For Sarah and Choco, to add and change reviews.'), form);
}

/** "4,5" and "4.5" both work. Returns undefined when empty and NaN when it makes no sense. */
export function readScore(text) {
  const t = text.trim().replace(',', '.');
  if (!t) return undefined;
  const n = /^\d(\.\d)?$/.test(t) ? Number(t) : NaN;
  return n >= 1 && n <= 5 ? n : NaN;
}

export async function renderReview(root, place, onSaved) {
  const back = { href: `#/place/${place.id}`, text: `Back to ${place.name}` };
  const here = location.hash;
  const stillHere = () => location.hash === here;
  const refuse = (err, node) => {
    if (err.status !== 401) { node.textContent = err.message; return; }
    signOut();
    location.hash = '#/signin';
  };

  page(root, back, 'Your review', h('p', { class: 'meta', role: 'status' }, 'Getting the latest version'));
  let now;
  try { now = await api(`/places/${place.id}`); } catch (err) {
    if (!stillHere()) return;
    const error = h('p', { class: 'error', role: 'alert' });
    page(root, back, 'Your review', error);
    refuse(err, error);
    return;
  }
  if (!stillHere()) return;

  // A score Claude proposed is never filled in, so nobody confirms it by accident.
  const draft = drafts.get(place.id) ?? {
    sarah: now.sarahProposed ? '' : String(now.sarah ?? ''), choco: String(now.choco ?? ''), pros: now.pros, cons: now.cons, wouldReturn: now.wouldReturn,
  };
  drafts.set(place.id, draft);

  function showForm(message = '') {
    const error = h('p', { class: 'error', role: 'alert' }, message);
    const score = (key, label, hint) => [h('label', { for: key }, label),
      h('input', { id: key, inputmode: 'decimal', autocomplete: 'off', placeholder: '1 to 5', value: draft[key], 'aria-describedby': hint ? `${key}-hint` : null, oninput: (e) => { draft[key] = e.target.value; } }),
      hint && h('p', { class: 'small', id: `${key}-hint` }, hint)];
    const text = (key, label, placeholder) => {
      const area = h('textarea', { id: key, rows: '3', maxlength: '1000', placeholder, oninput: (e) => { draft[key] = e.target.value; } });
      area.value = draft[key];
      return [h('label', { for: key }, label), area];
    };
    const form = h('form', { class: 'form', novalidate: true },
      h('div', { class: 'pair' },
        h('div', {}, score('sarah', 'Sarah', now.sarahProposed && `Claude proposed ${now.sarah}`)),
        h('div', {}, score('choco', 'Choco'))),
      text('pros', 'Good', 'Really nice, great noodles'),
      text('cons', 'Less good', 'Long wait on Fridays'),
      h('fieldset', {}, h('legend', {}, 'Would you go back?'),
        h('div', { class: 'choices' }, ['Yes', 'Maybe', 'No'].map((v) => h('label', { class: 'choice' },
          h('input', { type: 'radio', name: 'return', value: v, checked: draft.wouldReturn === v, onchange: () => { draft.wouldReturn = v; } }), h('span', {}, v))))),
      error, h('button', { class: 'button', type: 'submit' }, 'Preview'));
    form.onsubmit = (e) => {
      e.preventDefault();
      const changes = changed();
      if (Number.isNaN(changes.sarah) || Number.isNaN(changes.choco)) { error.textContent = 'Scores go from 1 to 5, for example 4.5.'; return; }
      if (!Object.keys(changes).length) { error.textContent = 'Nothing has changed yet.'; return; }
      showPreview(changes);
    };
    page(root, back, 'Your review', h('p', { class: 'meta' }, place.name), form);
  }

  /** Only what differs from Notion is sent. An emptied score is left as it was. */
  function changed() {
    const out = {};
    for (const key of ['sarah', 'choco']) {
      const n = readScore(draft[key]);
      const confirms = key === 'sarah' && now.sarahProposed;
      if (n !== undefined && (n !== now[key] || confirms)) out[key] = n;
    }
    for (const key of ['pros', 'cons']) if (draft[key].trim() !== now[key].trim()) out[key] = draft[key].trim();
    if (draft.wouldReturn && draft.wouldReturn !== now.wouldReturn) out.wouldReturn = draft.wouldReturn;
    return out;
  }

  function showPreview(changes) {
    const error = h('p', { class: 'error', role: 'alert' });
    const label = { sarah: 'Sarah', choco: 'Choco', pros: 'Good', cons: 'Less good', wouldReturn: 'Would go back' };
    const hidden = ['pros', 'cons'].filter((k) => hintsAtHome(changes[k]));
    const save = h('button', { class: 'button', type: 'button' }, 'Save');
    const edit = h('button', { class: 'button second', type: 'button', onclick: () => showForm() }, 'Keep editing');
    save.onclick = async () => {
      save.disabled = edit.disabled = true;
      save.textContent = 'Saving';
      try {
        const result = await api(`/places/${place.id}`, { ...changes, edited: now.edited });
        drafts.delete(place.id);
        onSaved(place.id, result.place);
        if (stillHere()) showSaved(result.publishing);
      } catch (err) {
        if (!stillHere()) return;
        save.disabled = edit.disabled = false;
        save.textContent = 'Save';
        refuse(err, error);
      }
    };
    page(root, back, 'Preview',
      h('p', { class: 'meta' }, `Anyone with the link can read this about ${place.name}.`),
      h('dl', { class: 'preview' }, Object.entries(changes).map(([k, v]) => h('div', {}, h('dt', {}, label[k]), h('dd', {}, v === '' ? 'Removed' : typeof v === 'number' ? v.toFixed(1) : v)))),
      hidden.length > 0 && h('p', { class: 'warning' }, `“${hidden.map((k) => label[k]).join('” and “')}” may hint at where you live. It will be saved in Notion, but left off the map.`),
      error, h('div', { class: 'buttons' }, save, edit));
  }

  function showSaved(publishing) {
    page(root, back, 'Saved',
      h('p', {}, 'Your review is in Notion.'),
      h('p', { class: 'meta' }, publishing ? 'Everyone else sees it on the map in a few minutes.' : 'Everyone else sees it after the next daily update.'),
      h('div', { class: 'buttons' },
        h('a', { class: 'button', href: '#/list' }, 'Back to list'),
        h('a', { class: 'button second', href: back.href }, `See ${place.name}`)));
  }

  showForm();
}
