// Runs the review service on this computer with a fake Notion in memory. Nothing real is changed.
// Start with: npm run review:local, then build the site with REVIEW_URL=http://localhost:8787
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import worker, { sha256 } from './index.mjs';
import { fakeNotion } from '../test/helpers.mjs';

const { places, orders = [] } = JSON.parse(await readFile(new URL('../local/snapshot.json', import.meta.url), 'utf8'));
globalThis.fetch = fakeNotion(places, orders).fetch;
const env = {
  ALLOWED_ORIGINS: 'http://localhost:8000', NOTION_WRITE_TOKEN: 'fake',
  CODE_HASH_SARAH: await sha256('local-test-code-sarah'), CODE_HASH_CHOCO: await sha256('local-test-code-choco'),
};

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = ['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? undefined : Buffer.concat(chunks);
  const out = await worker.fetch(new Request(`http://localhost:8787${req.url}`, { method: req.method, headers: req.headers, body }), env);
  res.writeHead(out.status, Object.fromEntries(out.headers)).end(Buffer.from(await out.arrayBuffer()));
}).listen(8787, '127.0.0.1', () => console.log('Review service with a fake Notion: http://localhost:8787'));
