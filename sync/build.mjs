// Builds the whole site into dist/. Run with: npm run build
//   --from <file>  read a saved Notion answer instead of calling Notion (for local previews)
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readNotion } from './notion.mjs';
import { checkColumns, transform, transformOrders } from './transform.mjs';
import { geocode, lastSpot } from './geocode.mjs';
import { savePhoto } from './photos.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const onGitHub = Boolean(process.env.GITHUB_ACTIONS);

const warnings = new Map();
const warn = (kind, detail) => warnings.set(kind, [...(warnings.get(kind) ?? []), detail]);

async function load() {
  const from = process.argv.indexOf('--from');
  if (from > -1) return JSON.parse(await readFile(process.argv[from + 1], 'utf8'));
  if (!process.env.NOTION_TOKEN) throw new Error('NOTION_TOKEN is missing. See README.md.');
  return readNotion(process.env.NOTION_TOKEN);
}

let online;
/** The places the site shows right now. Only read when it is needed. */
async function published() {
  online ??= process.env.SITE_URL
    ? fetch(new URL('places.json', process.env.SITE_URL), { signal: AbortSignal.timeout(10_000) }).then((r) => r.json()).then((d) => d.places).catch(() => [])
    : [];
  return online;
}

const started = Date.now(); // before reading Notion, so the site knows which changes are in
const raw = await load();
checkColumns(raw);
const rows = transform(raw, warn);
const orders = transformOrders(raw, warn);
const updated = new Date(started).toISOString();

await rm(dist, { recursive: true, force: true });
await cp(path.join(root, 'site'), dist, { recursive: true });
await mkdir(path.join(dist, 'photos'), { recursive: true });

for (const { place, files } of rows) {
  let spot;
  try { spot = await geocode(place.address); } catch (e) {
    // The address service is down. Use the pin from last time, so a new review still gets published.
    spot = lastSpot(place, await published());
    if (!spot) throw e;
    warn('Address service did not answer, so the last pin was kept', place.name);
  }
  if (spot) Object.assign(place, spot);
  else warn('Address not found, so no pin (needs street, number and postcode)', `${place.name}: ${place.address}`);
  for (const url of files) {
    try { place.photos.push(await savePhoto(url, path.join(dist, 'photos'))); }
    catch (e) { warn('Photo skipped', `${place.name}: ${e.message}`); }
  }
}

for (const order of orders) {
  for (const url of order.files) {
    try { order.photos.push(await savePhoto(url, path.join(dist, 'photos'))); }
    catch (e) { warn('Photo skipped', `${order.name}: ${e.message}`); }
  }
  delete order.files; // Notion's file links are temporary and not for the public
}

const places = rows.map((r) => r.place);
await writeFile(path.join(dist, 'places.json'), JSON.stringify({ updated, places, orders }));
// The browser key is public by design. Its website restriction and daily cap protect it.
await writeFile(path.join(dist, 'config.js'),
  `window.FOOD_MAP = ${JSON.stringify({ mapsKey: process.env.GOOGLE_MAPS_KEY || null, reviewUrl: process.env.REVIEW_URL || null })};\n`);

console.log(`Built ${places.length} places, ${orders.length} orders, ${places.filter((p) => p.lat).length} with a pin, ${[...places, ...orders].reduce((n, p) => n + p.photos.length, 0)} photos.`);
for (const [kind, details] of warnings) {
  console.log(`! ${kind}: ${details.length}`);
  // Logs of a public repository are public too, so details are only printed on your own computer.
  if (!onGitHub) details.forEach((d) => console.log(`    ${d}`));
}
if (!process.env.GOOGLE_MAPS_KEY) console.log('! GOOGLE_MAPS_KEY is missing: the list works, the map shows a message.');
