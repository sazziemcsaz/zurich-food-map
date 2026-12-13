// Makes the two personal codes and stores only their fingerprints (hashes) on Cloudflare.
// Run in your own terminal: npm run review:codes. Running it again replaces both codes.
import { randomInt } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sha256 } from './index.mjs';

const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'; // without look-alikes such as l, 1, o and 0
const makeCode = () => Array.from({ length: 6 }, () => Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join('')).join('-');
const here = fileURLToPath(new URL('.', import.meta.url));

const codes = { SARAH: makeCode(), CHOCO: makeCode() };
for (const [name, code] of Object.entries(codes)) {
  const run = spawnSync('npx', ['--yes', 'wrangler@4', 'secret', 'put', `CODE_HASH_${name}`], { cwd: here, input: await sha256(code), stdio: ['pipe', 'inherit', 'inherit'] });
  if (run.status !== 0) { console.error(`\nCould not store the code for ${name}. No new code is valid for this person.`); process.exit(1); }
}
console.log(`\nSave these in your password manager. They are not shown again.\n\n  Sarah: ${codes.SARAH}\n  Choco: ${codes.CHOCO}\n`);
