// Builds the whole site into dist/. Run with: npm run build
//   --from <file>  read a saved Notion answer instead of calling Notion (for local previews)
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readNotion } from './notion.mjs';
import { checkColumns, transform } from './transform.mjs';
import { geocode } from './geocode.mjs';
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

const raw = await load();
checkColumns(raw);
const rows = transform(raw, warn);

await rm(dist, { recursive: true, force: true });
await cp(path.join(root, 'site'), dist, { recursive: true });
await mkdir(path.join(dist, 'photos'), { recursive: true });

for (const { place, files } of rows) {
  const spot = await geocode(place.address);
  if (spot) Object.assign(place, spot);
  else warn('Address not found, so no pin (needs street, number and postcode)', `${place.name}: ${place.address}`);
  for (const url of files) {
    try { place.photos.push(await savePhoto(url, path.join(dist, 'photos'))); }
    catch (e) { warn('Photo skipped', `${place.name}: ${e.message}`); }
  }
}

const places = rows.map((r) => r.place);
await writeFile(path.join(dist, 'places.json'), JSON.stringify({ updated: new Date().toISOString(), places }));
// The browser key is public by design. Its website restriction and daily cap protect it.
await writeFile(path.join(dist, 'config.js'),
  `window.FOOD_MAP = ${JSON.stringify({ mapsKey: process.env.GOOGLE_MAPS_KEY || null, reviewUrl: process.env.REVIEW_URL || null })};\n`);

console.log(`Built ${places.length} places, ${places.filter((p) => p.lat).length} with a pin, ${places.reduce((n, p) => n + p.photos.length, 0)} photos.`);
for (const [kind, details] of warnings) {
  console.log(`! ${kind}: ${details.length}`);
  // Logs of a public repository are public too, so details are only printed on your own computer.
  if (!onGitHub) details.forEach((d) => console.log(`    ${d}`));
}
if (!process.env.GOOGLE_MAPS_KEY) console.log('! GOOGLE_MAPS_KEY is missing: the list works, the map shows a message.');
