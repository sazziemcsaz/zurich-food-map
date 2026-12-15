// Reads the four Notion data sources. IDs are not secret: they are useless without the token.
export const SOURCES = {
  places: '42fdba34-43a6-81b8-97fa-000bc242beee',
  visits: '42fdba34-43a6-811a-a402-000b66607f5e',
  dishes: '42fdba34-43a6-819c-b0db-000b252217de',
  orders: '436dba34-43a6-8181-9439-000bedd8a100',
};

// Pinned: newer versions change what a query returns.
const NOTION_VERSION = '2025-09-03';

// A fixed order, so two places with the same name always keep their own public id.
const OLDEST_FIRST = [{ timestamp: 'created_time', direction: 'ascending' }];

export async function queryAll(id, token) {
  const pages = [];
  let cursor;
  do {
    const body = JSON.stringify({ page_size: 100, sorts: OLDEST_FIRST, ...(cursor && { start_cursor: cursor }) });
    const data = await notion('POST', `data_sources/${id}/query`, body, token);
    pages.push(...data.results);
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);
  return pages.filter((p) => !p.in_trash && !p.archived);
}

/** Tries again after a hiccup. For a new page use retry = false, or a slow answer could create it twice. */
export async function notion(method, path, body, token, retry = true, attempt = 1) {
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
  if (retry && (res.status === 429 || res.status >= 500) && attempt < 4) {
    const wait = Number(res.headers.get('retry-after')) || attempt * 2;
    await new Promise((r) => setTimeout(r, wait * 1000));
    return notion(method, path, body, token, retry, attempt + 1);
  }
  const { code } = await res.json().catch(() => ({}));
  const error = new Error(`Notion answered ${res.status} ${code ?? ''}. Check the token and that the integration is connected to Places, Visits, Dishes and Orders.`);
  throw Object.assign(error, { notionStatus: res.status });
}

export async function readNotion(token) {
  const names = Object.keys(SOURCES);
  const rows = await Promise.all(names.map((name) => queryAll(SOURCES[name], token)));
  const raw = Object.fromEntries(names.map((name, i) => [name, rows[i]]));
  // Photos added on the site are image blocks in the page itself. Only these blocks are read, no other page text.
  const pages = [...raw.places, ...raw.orders];
  const found = await inTurns(pages, (page) => pageImages(page.id, token));
  raw.images = Object.fromEntries(pages.map((page, i) => [page.id, found[i]]));
  return raw;
}

/** When any row was last changed, as a number. Notion rounds this down to the minute. */
export async function lastEdit(token) {
  const body = JSON.stringify({ page_size: 1, sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }] });
  const answers = await Promise.all(Object.values(SOURCES).map((id) => notion('POST', `data_sources/${id}/query`, body, token)));
  return Math.max(0, ...answers.flatMap((a) => a.results).map((page) => Date.parse(page.last_edited_time)));
}

/** Runs a few at a time, because Notion allows about three requests a second. */
export async function inTurns(items, work, size = 3) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(work)));
  return out;
}

async function pageImages(id, token) {
  const { results } = await notion('GET', `blocks/${id}/children?page_size=100`, undefined, token);
  return results.filter((b) => b.type === 'image' && b.image.type === 'file').map((b) => b.image.file.url);
}

/** Uploads one photo to Notion and adds it at the end of a page. Notion keeps the file. */
export async function addPhoto(pageId, bytes, contentType, token) {
  const name = `photo.${contentType === 'image/webp' ? 'webp' : 'jpg'}`;
  const upload = await notion('POST', 'file_uploads', JSON.stringify({ mode: 'single_part', filename: name, content_type: contentType }), token, false);
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: contentType }), name);
  const res = await fetch(`https://api.notion.com/v1/file_uploads/${upload.id}/send`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION }, body: form, signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw Object.assign(new Error(`Notion answered ${res.status} to the photo`), { notionStatus: res.status });
  const block = { type: 'image', image: { type: 'file_upload', file_upload: { id: upload.id } } };
  await notion('PATCH', `blocks/${pageId}/children`, JSON.stringify({ children: [block] }), token, false);
}
