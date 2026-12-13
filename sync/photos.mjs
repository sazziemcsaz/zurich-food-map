// Downloads Notion photos, shrinks them and drops all metadata, GPS included.
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import heicConvert from 'heic-convert';

const MAX_BYTES = 30 * 1024 * 1024;

const isHeic = (b) => b.toString('latin1', 4, 8) === 'ftyp' && /^(hei[cxms]|hev[cxms]|mif1|msf1)$/.test(b.toString('latin1', 8, 12));

/** sharp writes no EXIF, GPS or colour-profile data unless asked to, so the output is clean. */
export async function compress(input) {
  const buffer = isHeic(input)
    ? Buffer.from(await heicConvert({ buffer: input, format: 'JPEG', quality: 0.92 }))
    : input;
  const { data, info } = await sharp(buffer)
    .rotate() // apply the camera's rotation before its EXIF tag is dropped
    .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 74 })
    .toBuffer({ resolveWithObject: true });
  const meta = await sharp(data).metadata();
  if (meta.exif || meta.xmp || meta.iptc) throw new Error('Metadata left in photo');
  return { data, width: info.width, height: info.height };
}

export async function savePhoto(url, dir) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Download answered ${res.status}`);
  const input = Buffer.from(await res.arrayBuffer());
  if (input.length > MAX_BYTES) throw new Error('Photo is over 30 MB');
  const { data, width, height } = await compress(input);
  // Named after its content, so the original file name is not published.
  const file = `${createHash('sha256').update(data).digest('hex').slice(0, 16)}.webp`;
  await writeFile(path.join(dir, file), data);
  return { src: `photos/${file}`, width, height };
}
