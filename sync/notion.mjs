// Reads the three Notion data sources. IDs are not secret: they are useless without the token.
export const SOURCES = {
  places: '42fdba34-43a6-81b8-97fa-000bc242beee',
  visits: '42fdba34-43a6-811a-a402-000b66607f5e',
  dishes: '42fdba34-43a6-819c-b0db-000b252217de',
};

// Pinned: newer versions change what a query returns.
const NOTION_VERSION = '2025-09-03';

export async function queryAll(id, token) {
  const pages = [];
  let cursor;
  do {
    const body = JSON.stringify({ page_size: 100, ...(cursor && { start_cursor: cursor }) });
    const data = await notion('POST', `data_sources/${id}/query`, body, token);
    pages.push(...data.results);
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  return pages.filter((p) => !p.in_trash && !p.archived);
}

export async function notion(method, path, body, token, attempt = 1) {
  const res = await fetch(`https://api.notion.com/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Notion-Version': NOTION_VERSION,
      'Content-Type': 'application/json',
    },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  if (res.ok) return res.json();
  if ((res.status === 429 || res.status >= 500) && attempt < 4) {
    const wait = Number(res.headers.get('retry-after')) || attempt * 2;
    await new Promise((r) => setTimeout(r, wait * 1000));
    return notion(method, path, body, token, attempt + 1);
  }
  const { code } = await res.json().catch(() => ({}));
  throw new Error(`Notion answered ${res.status} ${code ?? ''}. Check the token and that the integration is connected to Places, Visits and Dishes.`);
}

export async function readNotion(token) {
  const [places, visits, dishes] = await Promise.all(
    [SOURCES.places, SOURCES.visits, SOURCES.dishes].map((id) => queryAll(id, token)),
  );
  return { places, visits, dishes };
}
