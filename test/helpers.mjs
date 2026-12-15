import { SOURCES } from '../sync/notion.mjs';

// Builds objects shaped like Notion API answers from simple values.
const text = (s) => (s ? [{ plain_text: s }] : []);
const TYPES = {
  Name: 'title', Category: 'multi_select', Place: 'relation', Photos: 'files', 'Price checked': 'date',
  Status: 'select', 'Score status': 'select', 'Price source': 'select', 'Would return': 'select', Verdict: 'select', Type: 'select', 'Order again': 'select', 'Review status': 'select', Date: 'date',
  'Google Maps': 'url', 'Uber Eats': 'url',
  ...Object.fromEntries(['Sarah score', 'Choco score', 'Typical main CHF', 'Food', 'Service', 'Ambience',
    'Getting a table', 'Price value', 'Price CHF', 'Worth CHF'].map((n) => [n, 'number'])),
};
const COLUMNS = {
  places: ['Name', 'Address', 'Category', 'Status', 'Sarah score', 'Choco score', 'Score status', 'Typical main CHF', 'Price source',
    'Price checked', 'Price note', 'Pros', 'Cons', 'Would return', 'Occasion', 'Google place ID', 'Google Maps', 'Uber Eats'],
  visits: ['Name', 'Place', 'Food', 'Service', 'Ambience', 'Getting a table', 'Price value', 'Photos', 'Notes'],
  dishes: ['Name', 'Place', 'Verdict', 'Price CHF', 'Notes'],
  orders: ['Name', 'Type', 'From', 'Place', 'Sarah score', 'Choco score', 'Price CHF', 'Worth CHF', 'Pros', 'Cons', 'Order again', 'Private notes', 'Review status', 'Date', 'Email ID'],
};
const value = (type, v) => ({
  title: () => text(v), rich_text: () => text(v), number: () => v ?? null, url: () => v ?? null,
  select: () => (v ? { name: v } : null), multi_select: () => (v ?? []).map((name) => ({ name })),
  relation: () => (v ?? []).map((id) => ({ id })), files: () => v ?? [], date: () => (v ? { start: v } : null),
})[type]();

export function row(db, id, values) {
  const properties = Object.fromEntries(COLUMNS[db].map((name) => {
    const type = TYPES[name] ?? 'rich_text';
    return [name, { type, [type]: value(type, values[name]) }];
  }));
  return { id, created_time: '2026-12-01T10:00:00.000Z', last_edited_time: '2026-12-13T10:00:00.000Z', properties };
}

/** Stands in for the Notion API and GitHub: keeps the given rows in memory and records every call. */
export function fakeNotion(pages, orders = [], { mayInsert = true, lastRun } = {}) {
  const calls = [];
  const answer = (data, status = 200) => new Response(status === 204 ? null : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const write = (page, properties) => {
    for (const [name, v] of Object.entries(properties)) {
      const [type] = Object.keys(v);
      const read = ['rich_text', 'title'].includes(type) ? v[type].map((t) => ({ plain_text: t.text.content })) : v[type];
      page.properties[name] = { type, [type]: read };
    }
    return page;
  };
  return {
    calls,
    async fetch(url, { method, body }) {
      const path = String(url).replace('https://api.notion.com/v1/', '');
      const data = typeof body === 'string' ? JSON.parse(body) : body;
      calls.push({ method, path, body: data });
      if (path.startsWith('https://api.github.com/')) {
        return method === 'POST' ? answer(null, 204) : answer({ workflow_runs: lastRun ? [{ created_at: lastRun }] : [] });
      }
      if (path.endsWith('/query')) return answer({ results: path.includes(SOURCES.orders) ? orders : path.includes(SOURCES.places) ? pages : [], has_more: false });
      if (method === 'POST' && path === 'pages') {
        if (!mayInsert) return answer({ code: 'restricted_resource' }, 403);
        const isPlace = data.parent.data_source_id === SOURCES.places;
        const list = isPlace ? pages : orders;
        const page = { ...row(isPlace ? 'places' : 'orders', `new-${list.length + 1}`, {}), created_time: new Date().toISOString() };
        list.push(write(page, data.properties));
        return answer(page);
      }
      if (path === 'file_uploads') return mayInsert ? answer({ id: 'upload-1' }) : answer({ code: 'restricted_resource' }, 403);
      if (path === 'file_uploads/upload-1/send') return answer({ status: 'uploaded' });
      if (path.startsWith('blocks/')) return answer({ results: [] });
      const page = [...pages, ...orders].find((p) => path === `pages/${p.id}`);
      if (!page || method !== 'PATCH') return answer({ code: 'object_not_found' }, 404);
      write(page, data.properties);
      page.last_edited_time = new Date(Date.parse(page.last_edited_time) + 60_000).toISOString();
      return answer(page);
    },
  };
}
