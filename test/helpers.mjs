// Builds objects shaped like Notion API answers from simple values.
const text = (s) => (s ? [{ plain_text: s }] : []);
const TYPES = {
  Name: 'title', Category: 'multi_select', Place: 'relation', Photos: 'files', 'Price checked': 'date',
  Status: 'select', 'Score status': 'select', 'Price source': 'select', 'Would return': 'select', Verdict: 'select',
  'Google Maps': 'url', 'Uber Eats': 'url',
  ...Object.fromEntries(['Sarah score', 'Choco score', 'Typical main CHF', 'Food', 'Service', 'Ambience',
    'Getting a table', 'Price value', 'Price CHF'].map((n) => [n, 'number'])),
};
const COLUMNS = {
  places: ['Name', 'Address', 'Category', 'Status', 'Sarah score', 'Choco score', 'Score status', 'Typical main CHF', 'Price source',
    'Price checked', 'Price note', 'Pros', 'Cons', 'Would return', 'Occasion', 'Google place ID', 'Google Maps', 'Uber Eats'],
  visits: ['Name', 'Place', 'Food', 'Service', 'Ambience', 'Getting a table', 'Price value', 'Photos', 'Notes'],
  dishes: ['Name', 'Place', 'Verdict', 'Price CHF', 'Notes'],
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
  return { id, last_edited_time: '2026-12-13T10:00:00.000Z', properties };
}

/** Stands in for the Notion API: keeps the given pages in memory and records every call. */
export function fakeNotion(pages) {
  const calls = [];
  const answer = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  return {
    calls,
    async fetch(url, { method, body }) {
      const path = String(url).replace('https://api.notion.com/v1/', '');
      const data = JSON.parse(body);
      calls.push({ method, path, body: data });
      if (path.endsWith('/query')) return answer({ results: pages, has_more: false });
      const page = pages.find((p) => path === `pages/${p.id}`);
      if (!page || method !== 'PATCH') return answer({ code: 'object_not_found' }, 404);
      for (const [name, v] of Object.entries(data.properties)) {
        const [type] = Object.keys(v);
        const read = type === 'rich_text' ? v.rich_text.map((t) => ({ plain_text: t.text.content })) : v[type];
        page.properties[name] = { type, [type]: read };
      }
      page.last_edited_time = new Date(Date.parse(page.last_edited_time) + 60_000).toISOString();
      return answer(page);
    },
  };
}
