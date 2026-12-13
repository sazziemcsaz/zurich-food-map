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
    'Price checked', 'Price note', 'Pros', 'Cons', 'Occasion', 'Google place ID', 'Google Maps', 'Uber Eats'],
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
  return { id, properties };
}
