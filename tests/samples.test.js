// Third-party sample files (D31, D41): Xiph's Vorbis test files, the Opus container test
// vectors (including deliberately malformed ones), native FLAC files wrapped in Ogg FLAC,
// and Speex, Theora and Ogg FLAC files from the FFmpeg sample archive. They are gitignored, so the test is
// skipped when they are absent: fetch them with `node tests/samples/fetch-samples.mjs`.
//
// Each entry gives the stream count, chain link count and codecs, and the errors and warnings expected,
// as [severity, text the message contains]. Info issues are not checked.
// strict: every error and warning must match an expectation, and every expectation must
// match an issue. Malformed files are not strict: only the expected issues are required.

import { test, assert, eq, Skip } from './harness.js';
import { parseOgg } from '../assets/js/ogg.js';
import { findDeepestAt } from '../assets/js/node.js';
import { SAMPLES } from './samples/list.js';

const NO_EOS = ['warning', 'has no EOS page'];
const TRUNCATED = [['error', 'Page truncated'], ['error', 'Packet cut off by the end of the file'], NO_EOS];
const NO_EQUALS = ['warning', 'Comment has no "="'];
// Old encoders: header page granules, and audio sharing the setup header's page (Vorbis I §A.2).
const OLD_VORBIS = [NO_EQUALS, ['warning', 'No packet ends on this page'], ['warning', 'Header page granule position should be'],
  ['error', 'The setup header must finish its page']];

const V = (n = 1) => ({ streams: n, codec: 'Vorbis' });
const O = (n = 1) => ({ streams: n, codec: 'Opus' });
const F = { streams: 1, codec: 'FLAC', strict: [] };
// Old libtheora set a granule on pages where no packet ends (RFC 3533 §6 wants -1).
const OLD_THEORA = ['warning', 'No packet ends on this page'];

const EXPECT = {
  // ---- Vorbis (xiphmont/test-vectors/vorbis)
  'vorbis/test-short.ogg': { ...V(), strict: OLD_VORBIS },
  'vorbis/test-short2.ogg': { ...V(), strict: TRUNCATED }, // the download is cut at 144 KiB
  'vorbis/48k-mono.ogg': { ...V(), strict: [] },
  'vorbis/chain-test1.ogg': { ...V(2), strict: [] },
  'vorbis/chain-test2.ogg': { ...V(2), strict: [] },
  'vorbis/chain-test3.ogg': { ...V(2), strict: OLD_VORBIS },
  'vorbis/singlemap-test.ogg': { ...V(), strict: [NO_EOS] },
  // Its packets on pages 22 and 23 name mode 3, but the setup header has modes 0 to 2.
  'vorbis/unused-mode-test.ogg': { ...V(), strict: [['warning', 'Mode number 3, but the setup header defines 3 modes']] },
  'vorbis/one-entry-codebook-test.ogg': { ...V(), strict: TRUNCATED }, // cut at 500 KiB
  // The ID header block sizes (512/4096) are legal; what is out of spec is in the audio (D17).
  'vorbis/out-of-spec-blocksize.ogg': { ...V(), strict: [['error', 'A packet ends on this page, but its granule position is -1']] },
  'vorbis/rc3-test.ogg': { ...V(), strict: [] },
  'vorbis/lsp-test.ogg': { ...V(), strict: [] },
  'vorbis/lsp-test2.ogg': { ...V(), strict: [] },
  'vorbis/lsp-test3.ogg': { ...V(), strict: [NO_EQUALS] },
  'vorbis/lsp-test4.ogg': { ...V(), strict: [NO_EQUALS] },

  // ---- Opus container test vectors (tterribe/opus/container_test_vectors)
  'opus/chain_offset.opus': { ...O(67), strict: [] },
  'opus/chain_nooffset.opus': { ...O(67), strict: [] },
  'opus/short_nooffset.opus': { ...O(), strict: [] },
  'opus/test-multichannel.opus': { ...O(8), strict: [] },
  'opus/tron.6ch.tinypkts.opus': { ...O(), strict: TRUNCATED }, // cut at 196 KiB
  'opus/shinjuku.uncoupled.opus': { ...O(), strict: [] },
  'opus/36-11-pictures.opus': { ...O(), strict: [] },
  // 2.15 MB of valid Ogg Opus, then ~8 MB of pages whose bodies are garbage (bad CRC).
  'opus/firefox_spins.opus': { ...O(), expect: [['error', 'CRC mismatch'], ['warning', 'Contains data from page(s) with a bad CRC']] },

  // ---- Malformed Opus files (the index says what each one breaks)
  'opus/malformed/16k-sample-1.ogg': { ...O(), expect: [['error', 'First audio page: granule position']] }, // RFC 7845 §4.5
  'opus/malformed/16k-sample-2.ogg': { ...O(), expect: [['error', 'First audio page: granule position']] },
  'opus/malformed/psycho0.opus': { expect: [['error', 'is negative: granule positions are non-negative']] }, // the jump to 1h20m is stored as negative granules (D32)
  'opus/malformed/psycho1.opus': { expect: [['error', '[R7]'], ['warning', 'Granule position goes backwards'], ['warning', 'Page sequence jumps']] },
  'opus/malformed/psycho2.opus': { expect: [['error', 'is negative: granule positions are non-negative']] }, // final granule 0xFFFFFFFFF248F1FF (D32)
  'opus/malformed/psycho3.opus': { expect: [['error', '[R3]'], ['warning', 'Granule position goes backwards']] },
  'opus/malformed/psycho4.opus': { expect: [['error', 'Opus stream 2: Code 3 packet holds'], ['error', 'all must be equal']] },
  'opus/malformed/testcase.opus': { expect: [['error', 'Mapping family 0 allows 1 or 2 channels, not 64']] },
  'opus/malformed/fuzzer_data-20200422.opus': { expect: [['error', 'The first packet is not an OpusHead']] },
  // Two links with headers only; the first is cut off by a corrupt page, so it has no EOS (D32).
  'opus/malformed/poc-284495aca65eaf804ed0e90966fb4d19613407d1bc2a92ca196e9249cef09fc9_min.opus': {
    ...O(2), links: 2, expect: [['warning', 'No audio data'], ['warning', 'read as the start of chain link 2']] },
  'opus/malformed/trac2324/poc.opus': { expect: [['error', 'longer than the rest of the packet']] },
  'opus/malformed/trac2325/34286806_leak-c99edf095c8159361c13c868fbf7b257371a4007-min.opus': { expect: [['error', 'longer than the rest of the packet']] },
  'opus/malformed/trac2329/testcase-5683469208387584.opus': { expect: [['error', 'Header page granule position must be 0']] },
  'opus/malformed/trac2330/fuzzer_data-20201028a.opus': { expect: [['error', 'Corrupt page']] },
  'opus/malformed/trac2331/fuzzer_data-20201028b.opus': { expect: [['error', 'Corrupt page']] },

  // ---- Native FLAC (sfiera/flac-test-files), 1 to 8 channel layouts, wrapped in Ogg FLAC
  'flac/stereo.oga': F, 'flac/center.oga': F, 'flac/quad.oga': F, 'flac/surround50.oga': F,
  'flac/surround51.oga': F, 'flac/surround61.oga': F, 'flac/surround71.oga': F,

  // ---- FFmpeg sample archive (samples.ffmpeg.org)
  'ffmpeg/talk109-q5.spx': { streams: 1, codec: 'Speex', strict: [NO_EQUALS] }, // speexenc 1.0.4, ultra-wideband at 48 kHz
  'ffmpeg/susie-exp.ogg': { streams: 1, codec: 'Theora', strict: [OLD_THEORA] },
  'ffmpeg/theora-a4_v6-k250-s0.ogg': { // cut at 360 KiB on the server
    streams: 1, codec: 'Theora',
    strict: [OLD_THEORA, ['error', 'Page truncated'], ['warning', 'Last packet of the stream is unfinished'], NO_EOS] },
  'ffmpeg/01_-_dungeon.ogg': { ...F }, // libFLAC
  // The Ogg FLAC layout from before FLAC 1.1.1 (no 0x7F "FLAC" mapping header) is not decoded, and the file is cut off.
  'ffmpeg/old_flac_in_ogg_flac_1_0_4.ogg': { streams: 1, codec: 'unknown', expect: [['error', 'Page truncated']] },
};

const MAX_LOOKUPS = 100;

test('Third-party sample files (Xiph Vorbis and Opus, FLAC test files, FFmpeg samples) give the expected issues', async (ctx) => {
  eq(SAMPLES.map(([p]) => p).filter(p => !EXPECT[p]), [], 'samples without expectations');
  const missing = [];
  for (const [path] of SAMPLES) {
    const bytes = await ctx.fixture(`tests/samples/${path}`);
    if (!bytes) { missing.push(path); continue; }
    const { streams, links, codec, strict, expect = strict } = EXPECT[path];
    const r = parseOgg(bytes, path);

    if (streams !== undefined) eq(r.streams.length, streams, `${path}: streams`);
    if (links !== undefined) eq(new Set(r.streams.map(s => s.link)).size, links, `${path}: chain links`);
    if (codec) eq(r.streams.filter(s => s.codec !== codec).length, 0, `${path}: streams that are not ${codec}`);

    const issues = r.issues.filter(i => i.severity !== 'info');
    const matches = (i, [sev, text]) => i.severity === sev && i.message.includes(text);
    for (const e of expect) assert(issues.some(i => matches(i, e)), `${path}: expected ${e[0]} "${e[1]}"`);
    if (strict) {
      const other = issues.filter(i => !strict.some(e => matches(i, e)));
      eq(other.map(i => `${i.severity}: ${i.message}`).slice(0, 5), [], `${path}: unexpected issues`);
    }

    // Hex → tree lookups at spread offsets and at issue offsets. This builds the lazy codec
    // nodes where the broken bytes are, without expanding every packet (slow for big files).
    const offsets = [0, bytes.length >> 2, bytes.length >> 1, bytes.length - 1];
    const step = Math.max(1, Math.ceil(r.issues.length / MAX_LOOKUPS));
    for (let k = 0; k < r.issues.length; k += step) if (r.issues[k].offset !== undefined) offsets.push(r.issues[k].offset);
    for (const off of offsets) {
      if (off < 0 || off >= bytes.length) continue;
      assert(findDeepestAt(r.root, off) !== r.root, `${path}: byte ${off} resolves to a node`);
    }
  }
  if (missing.length === SAMPLES.length) throw new Skip('sample files not present (fetch them with tests/samples/fetch-samples.mjs)');
  eq(missing, [], 'missing sample files');
});
