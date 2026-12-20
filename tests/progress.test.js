// parseOggAsync (D58): the sliced parse used for big files gives parseOgg's result, reports progress
// that only goes up and ends at 1, and stops when cancelled.

import { test, assert, eq, Skip } from './harness.js';
import { parseOgg, parseOggAsync } from '../assets/js/ogg.js';

// Every codec, so each codec check's progress is exercised.
const FILES = ['testvector01.opus', 'flac-stereo.oga', 'speex-wb-stereo.spx', 'theora-vorbis.ogv'];

/** What a parse found, compared between the two kinds of parse. */
function shape(r) {
  return {
    pages: r.pages.length, junk: r.junk.length, root: r.root.label,
    streams: r.streams.map(s => [s.serial, s.codec, s.packets.length, s.link]),
    issues: r.issues.map(i => [i.severity, i.offset, i.length, i.message]),
    counts: r.root.issueCounts,
  };
}

for (const name of FILES) {
  test(`parseOggAsync matches parseOgg and reports rising progress: ${name}`, async ({ fixture }) => {
    const bytes = await fixture(`tests/vectors/${name}`);
    if (!bytes) throw new Skip(`tests/vectors/${name} is missing`);
    const seen = [];
    // sliceMs 0: hand control back at every chance, so every progress point is reported.
    const result = await parseOggAsync(bytes, name, { sliceMs: 0, onProgress: f => seen.push(f) });
    eq(shape(result), shape(parseOgg(bytes, name)), 'result');
    assert(seen.length > 2, `only ${seen.length} progress reports`);
    assert(seen.every((f, i) => f >= 0 && f <= 1 && (i === 0 || f >= seen[i - 1])), `progress not rising: ${seen.join(', ')}`);
    eq(seen.at(-1), 1, 'last progress');
  });
}

test('parseOggAsync stops and resolves to null when cancelled', async ({ fixture }) => {
  const bytes = await fixture('tests/vectors/testvector01.opus');
  if (!bytes) throw new Skip('tests/vectors/testvector01.opus is missing');
  let reports = 0;
  const result = await parseOggAsync(bytes, 'x', { sliceMs: 0, onProgress: () => { reports++; }, isCancelled: () => reports >= 1 });
  eq(result, null, 'result');
  eq(reports, 1, 'progress reports');
});
