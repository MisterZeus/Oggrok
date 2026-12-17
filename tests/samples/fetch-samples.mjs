// Downloads the third-party sample files listed in list.js into tests/samples/ (D31, D41).
// Most carry no licence statement, and the FLAC files are GPL-2.0, so they are gitignored,
// and their test is skipped when they are absent. A native .flac download is wrapped in
// Ogg FLAC (flac-ogg.js) before it is stored.
// Usage: node tests/samples/fetch-samples.mjs (existing files are kept).

import { mkdir, writeFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLES } from './list.js';
import { flacToOgg } from './flac-ogg.js';

const here = dirname(fileURLToPath(import.meta.url));
for (const [path, url] of SAMPLES) {
  const out = join(here, path);
  if (await access(out).then(() => true, () => false)) continue;
  const res = await fetch(url);
  if (!res.ok) { console.error(`${res.status} ${url}`); process.exitCode = 1; continue; }
  await mkdir(dirname(out), { recursive: true });
  const bytes = new Uint8Array(await res.arrayBuffer());
  await writeFile(out, url.endsWith('.flac') && out.endsWith('.oga') ? flacToOgg(bytes) : bytes);
  console.log(path);
}
