// Downloads the third-party sample files listed in list.js into tests/samples/ (D31).
// They carry no licence statement, so they are gitignored, and their test is skipped
// when they are absent. Usage: node tests/samples/fetch-samples.mjs (existing files are kept).

import { mkdir, writeFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLES } from './list.js';

const here = dirname(fileURLToPath(import.meta.url));
for (const [path, url] of SAMPLES) {
  const out = join(here, path);
  if (await access(out).then(() => true, () => false)) continue;
  const res = await fetch(url);
  if (!res.ok) { console.error(`${res.status} ${url}`); process.exitCode = 1; continue; }
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, new Uint8Array(await res.arrayBuffer()));
  console.log(path);
}
