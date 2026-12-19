// Codec-layer tests (Phase 2): Opus TOC and framing, OpusHead, OpusTags, Opus granule
// checks, Vorbis headers, the shared comment parser, and issue placement in the tree.

import { test, assert, eq, Skip } from './harness.js';
import {
  page, concat, ascii, filled, opusFile, opusStream, opusHead, opusTags, le32,
  OPUS_HEAD, OPUS_TAGS, VORBIS_ID, VORBIS_COMMENT, VORBIS_SETUP, BOS, EOS, CONTINUED,
} from './builder.js';
import { parseOgg } from '../assets/js/ogg.js';
import { tocConfig, parseOpusPacket, parseAudioPacket } from '../assets/js/opus.js';
import { parsePictureBlock, validFieldName } from '../assets/js/comments.js';
import { childrenOf, findDeepestAt } from '../assets/js/node.js';
import { granuleHex } from '../assets/js/packet.js';

const messages = r => r.issues.map(i => `${i.severity}: ${i.message}`);
const has = (r, severity, text) => r.issues.some(i => i.severity === severity && i.message.includes(text));
const parse = (...parts) => {
  const d = Uint8Array.from(parts.flatMap(p => (typeof p === 'number' ? [p] : [...p])));
  return parseOpusPacket(d, 0, d.length);
};

// ---------------------------------------------------------------- TOC and framing (RFC 6716 §3)

test('Opus TOC configurations map to mode, bandwidth and frame size', () => {
  eq(tocConfig(0), { mode: 'SILK', bandwidth: 'NB', frameSamples: 480 }, 'config 0');
  eq(tocConfig(11), { mode: 'SILK', bandwidth: 'WB', frameSamples: 2880 }, 'config 11');
  eq(tocConfig(13), { mode: 'Hybrid', bandwidth: 'SWB', frameSamples: 960 }, 'config 13');
  eq(tocConfig(14), { mode: 'Hybrid', bandwidth: 'FB', frameSamples: 480 }, 'config 14');
  eq(tocConfig(16), { mode: 'CELT', bandwidth: 'NB', frameSamples: 120 }, 'config 16');
  eq(tocConfig(31), { mode: 'CELT', bandwidth: 'FB', frameSamples: 960 }, 'config 31');
});

test('Opus framing codes 0, 1 and 2', () => {
  let r = parse(0xfc, filled(10));
  eq([r.code, r.count, r.frames, r.samples, r.error], [0, 1, [{ off: 1, len: 10 }], 960, null], 'code 0');
  r = parse(0xfd, filled(10));
  eq([r.count, r.frames.map(f => f.len), r.error], [2, [5, 5], null], 'code 1');
  r = parse(0xfd, filled(9));
  eq(r.error.rule, 'R3', 'code 1 with an odd frame-data length');
  // Code 2: the first length is 300, coded in 2 bytes as 252 + 4 × 12.
  r = parse(0xfe, 252, 12, filled(310));
  eq([r.frames.map(f => f.len), r.lengths.map(l => [l.off, l.len, l.value]), r.error], [[300, 10], [[1, 2, 300]], null], 'code 2');
  r = parse(0xfe, 20, filled(5));
  eq(r.error.rule, 'R4', 'code 2 first frame too long');
  eq(parse().error.rule, 'R1', 'empty packet');
  eq(parse(0xfc, filled(1276)).error.rule, 'R2', 'frame over 1275 bytes');
});

test('Opus framing code 3: CBR, VBR, padding and limits', () => {
  // CBR, 3 frames, padding of 254 + 2 = 256 bytes (2 length bytes).
  let r = parse(0xfb, 0x43, 255, 2, filled(9), filled(256, 0));
  eq([r.count, r.vbr, r.padded, r.padLength.value, r.frames.map(f => f.len), r.padding.len, r.error], [3, false, true, 256, [3, 3, 3], 256, null], 'CBR padded');
  r = parse(0xfb, 0x83, 2, 4, filled(10));
  eq([r.frames.map(f => f.len), r.samples, r.error], [[2, 4, 4], 2880, null], 'VBR');
  eq(parse(0xfb).error.rule, 'R6', 'no count byte');
  eq(parse(0xfb, 0x00).error.rule, 'R5', 'zero frames');
  eq(parse(0xfb, 0x07, filled(7)).error.rule, 'R5', '7 × 20 ms is over 120 ms');
  eq(parse(0xfb, 0x03, filled(10)).error.rule, 'R6', 'CBR data does not divide by the frame count');
  eq(parse(0xfb, 0x83, 200, filled(10)).error.rule, 'R7', 'VBR lengths need more data than there is');
  eq(parse(0xfb, 0x41, 20, filled(3)).error.rule, 'R6', 'padding longer than the packet');
});

test('Multistream audio packets use self-delimiting framing for all but the last stream', () => {
  // Stream 0: code 0 with a self-delimiting length of 3; stream 1: code 0, one frame of 4.
  const d = Uint8Array.from([0xfc, 3, 1, 2, 3, 0xfc, 9, 9, 8, 8]);
  const res = parseAudioPacket(d, 2);
  eq(res.error, null, 'error');
  eq(res.parts.map(p => [p.start, p.end, p.frames.map(f => f.len)]), [[0, 5, [3]], [5, 10, [4]]], 'parts');
  eq(res.samples, 960, 'samples');
  // A 10 ms packet with a 20 ms one is invalid (RFC 7845 §3).
  const bad = parseAudioPacket(Uint8Array.from([0xf4, 1, 7, 0xfc, 1]), 2);
  assert(bad.error && bad.error.message.includes('all must be equal'), 'duration mismatch');
});

// ---------------------------------------------------------------- OpusHead (RFC 7845 §5.1, RFC 8486)

test('OpusHead with mapping family 1 (5.1 surround) decodes its channel mapping table', () => {
  const head = opusHead({ channels: 6, family: 1, table: [4, 2, 0, 4, 1, 2, 3, 5] });
  const r = parseOgg(opusStream({ head }));
  eq(messages(r).filter(m => !m.includes('no EOS') && !m.includes('No audio data')), [], 'issues');
  const h = r.streams[0].opus.head;
  eq([h.channels, h.family, h.streams, h.coupled, h.mapping], [6, 1, 4, 2, [0, 4, 1, 2, 3, 5]], 'head');
  const packet = childrenOf(childrenOf(childrenOf(r.root)[0])[0])[0];
  const table = childrenOf(packet).find(n => n.label === 'Channel mapping table');
  const mapping = table.children.find(n => n.type === 'channelMapping');
  eq(mapping.children.map(n => n.label), [
    'Output 0: FL', 'Output 1: FC', 'Output 2: FR',
    'Output 3: RL', 'Output 4: RR', 'Output 5: LFE',
  ], 'speaker labels');
  eq(mapping.children[1].display, '4 · stream 2 (mono)', 'index meaning');
});

test('OpusHead problems are reported', () => {
  const issuesFor = h => parseOgg(opusStream({ head: h })).issues.map(i => i.message);
  assert(issuesFor(opusHead({ channels: 3 })).some(m => m.includes('family 0 allows 1 or 2')), 'family 0 with 3 channels');
  assert(issuesFor(opusHead({ channels: 0 })).some(m => m.includes('channel count is 0')), 'zero channels');
  assert(issuesFor(opusHead({ version: 16 })).some(m => m.includes('incompatible')), 'major version');
  assert(issuesFor(opusHead({ channels: 5, family: 2, table: [5, 0, 0, 1, 2, 3, 4] })).some(m => m.includes('(1 + n)²')), 'ambisonics count');
  assert(issuesFor(opusHead({ channels: 2, family: 1, table: [1, 0, 0, 7] })).some(m => m.includes('index 7 must be below 1')), 'bad mapping index');
  assert(issuesFor(opusHead({ channels: 2, family: 1, table: [1, 2, 0, 1] })).some(m => m.includes('larger than the stream count')), 'M > N');
  assert(issuesFor(opusHead().subarray(0, 15)).some(m => m.includes('needs at least 19')), 'truncated');
});

test('OpusHead with mapping family 3 shows a demixing matrix', () => {
  const matrix = [];
  for (let i = 0; i < 4 * 4; i++) matrix.push(0, 0x40);   // 0.5 in Q15, little endian
  const r = parseOgg(opusStream({ head: opusHead({ channels: 4, family: 3, table: [4, 0, ...matrix] }) }));
  eq(r.issues.filter(i => i.severity !== 'warning'), [], 'no errors');
  const packet = childrenOf(childrenOf(childrenOf(r.root)[0])[0])[0];
  const mx = childrenOf(packet).find(n => n.label === 'Channel mapping table').children.find(n => n.type === 'demixing');
  eq([mx.label, mx.children.length, mx.children[0].display], ['Demixing matrix · 4 × 4', 4, '0.5000, 0.5000, 0.5000, 0.5000'], 'matrix');
});

// ---------------------------------------------------------------- OpusTags and comments

test('OpusTags: comments, R128 gain checks and length overflow', () => {
  const ok = parseOgg(opusStream({ tags: opusTags('me', ['TITLE=Ä song', 'R128_TRACK_GAIN=-573']) }));
  eq(ok.issues.filter(i => i.severity !== 'warning'), [], 'valid tags');
  eq(ok.streams[0].opus.comments, [{ key: 'TITLE', value: 'Ä song' }, { key: 'R128_TRACK_GAIN', value: '-573' }], 'comments');

  const bad = parseOgg(opusStream({ tags: opusTags('me', ['R128_TRACK_GAIN=1.5', 'R128_TRACK_GAIN=3', 'REPLAYGAIN_TRACK_GAIN=-3 dB', 'NOEQUALS']) }));
  assert(has(bad, 'error', 'must be an integer'), 'non-integer gain');
  assert(has(bad, 'error', 'More than one R128_TRACK_GAIN'), 'duplicate gain');
  assert(has(bad, 'info', 'REPLAYGAIN_TRACK_GAIN should not be used'), 'replaygain');
  assert(has(bad, 'warning', 'has no "="'), 'missing =');

  const overflow = concat(ascii('OpusTags'), le32(2), ascii('me'), le32(1000));
  assert(has(parseOgg(opusStream({ tags: overflow })), 'error', 'needs more data than the rest of the packet'), 'comment count overflow');
  const vendor = concat(ascii('OpusTags'), le32(50), ascii('me'));
  assert(has(parseOgg(opusStream({ tags: vendor })), 'error', 'Vendor string length (50)'), 'vendor overflow');
});

test('Field names and METADATA_BLOCK_PICTURE are checked', () => {
  eq([validFieldName('TITLE'), validFieldName('a b}'), validFieldName('a~'), validFieldName(''), validFieldName('A=B'), validFieldName('Ä')], [true, true, false, false, false, false], 'names');
  const be = n => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  const block = Uint8Array.from([...be(3), ...be(9), ...ascii('image/png'), ...be(0), ...be(640), ...be(480), ...be(24), ...be(0), ...be(4), 1, 2, 3, 4]);
  const b64 = btoa(String.fromCharCode(...block));
  const pic = parsePictureBlock(b64);
  eq([pic.type, pic.mime, pic.width, pic.height, pic.dataLength, pic.extra], [3, 'image/png', 640, 480, 4, 0], 'picture');
  assert(parsePictureBlock('###').error, 'bad base64');
  const r = parseOgg(opusStream({ tags: opusTags('me', [`METADATA_BLOCK_PICTURE=${b64}`]) }));
  eq(r.issues.filter(i => i.severity !== 'warning'), [], 'picture comment is valid');
});

// ---------------------------------------------------------------- Opus layout and granule (RFC 7845 §3, §4)

const audio20 = n => Array.from({ length: n }, () => Uint8Array.of(0xfc, 1, 2));   // n × 20 ms (960 samples)

test('A well-formed Opus stream has no issues, and its duration accounts for pre-skip', () => {
  const r = parseOgg(opusStream({ audio: [{ packets: audio20(3), granule: 2880n }, { packets: audio20(2), granule: 4800n }] }));
  eq(messages(r), [], 'issues');
  eq(r.streams[0].opus.samples, 4800, 'samples');
  assert(childrenOf(childrenOf(r.root)[0])[0].label.includes(`${((4800 - 312) / 48000).toFixed(3)} s`), 'duration in the stream label');
});

test('Opus granule rules: first page, continuity and end trimming', () => {
  let r = parseOgg(opusStream({ audio: [{ packets: audio20(3), granule: 2000n, flags: 0 }, { packets: audio20(1), granule: 2960n }] }));
  assert(has(r, 'error', 'smaller than the 2880 samples'), 'first page granule too small');

  r = parseOgg(opusStream({ audio: [{ packets: audio20(1), granule: 1960n, flags: 0 }, { packets: audio20(1), granule: 2920n }] }));
  assert(has(r, 'info', 'starts at PCM position 1000'), 'cropped start');
  assert(has(r, 'info', 'End trimming: the last 0') === false, 'no trimming when exact');

  r = parseOgg(opusStream({ audio: [{ packets: audio20(2), granule: 1920n, flags: 0 }, { packets: audio20(1), granule: 3000n, flags: 0 }, { packets: audio20(1), granule: 3960n }] }));
  assert(has(r, 'error', 'should be 2880'), 'mid-stream mismatch');

  r = parseOgg(opusStream({ audio: [{ packets: audio20(2), granule: 1920n, flags: 0 }, { packets: audio20(1), granule: 2500n }] }));
  assert(has(r, 'info', 'End trimming: the last 380'), 'end trimming');
  r = parseOgg(opusStream({ audio: [{ packets: audio20(2), granule: 1920n, flags: 0 }, { packets: audio20(1), granule: 1000n }] }));
  assert(has(r, 'warning', 'more than the last packet holds'), 'trimming more than one packet');
  assert(r.issues.filter(i => i.field === 'granule').every(i => i.offset === r.pages[3].offset + 6), 'granule issues sit on the granule field');
});

test('Opus header placement: OpusHead alone, OpusTags finishes its page, header granules are 0', () => {
  let r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [OPUS_HEAD, OPUS_TAGS] }),
    page({ flags: EOS, sequence: 1, granule: 960n, packets: audio20(1) }),
  ));
  assert(has(r, 'error', 'OpusHead must be alone'), 'head not alone');
  assert(has(r, 'error', 'must begin on the second page'), 'tags not on page 2');

  r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [OPUS_HEAD] }),
    page({ flags: EOS, sequence: 1, granule: 960n, packets: [OPUS_TAGS, ...audio20(1)] }),
  ));
  assert(has(r, 'error', 'OpusTags must finish its page'), 'audio on the tags page');
  assert(has(r, 'error', 'Header page granule position must be 0'), 'header granule');

  r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [OPUS_HEAD] }),
    page({ flags: EOS, sequence: 1, granule: 960n, packets: audio20(1) }),
  ));
  assert(has(r, 'error', 'second packet is not an OpusTags'), 'missing tags');
});

test('A header packet whose final 0 lacing value is on the next page still ends on that page', () => {
  // 510 bytes: two 255 lacing values fill page 1, and the terminating 0 sits alone on page 2.
  const vendor = ascii('v'.repeat(510 - 8 - 4 - 4));
  const tags = concat(ascii('OpusTags'), le32(vendor.length), vendor, le32(0));
  const r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [OPUS_HEAD] }),
    page({ sequence: 1, granule: -1n, lacing: [255, 255], data: tags }),
    page({ flags: CONTINUED, sequence: 2, granule: 0n, lacing: [0], data: new Uint8Array(0) }),
    page({ flags: EOS, sequence: 3, granule: 960n, packets: audio20(1) }),
  ));
  eq(messages(r), [], 'issues');
  const p = r.streams[0].packets[1];
  eq([p.length, p.lastPage.sequence], [510, 2], 'tags length and last page');
  assert(r.pages[2].packets.includes(p), 'the page where the packet ends lists it');
});

test('Malformed Opus audio packets are errors on the packet, placed on the right field', () => {
  const r = parseOgg(opusStream({ audio: [{ packets: [Uint8Array.of(0xfb, 0x00, 1, 2)], granule: 0n }] }));
  assert(has(r, 'error', 'frame count of 0 [R5]'), 'R5 reported');
  // The error is on the frame count byte (the 2nd byte of the packet).
  const at = r.streams[0].packets[2].ranges[0][0] + 1;
  const node = findDeepestAt(r.root, at);
  eq([node.label, node.issues.length], ['Frame count byte', 1], 'issue placed on the field');
});

test('A packet spanning pages: codec fields map to file bytes in both pages', () => {
  const big = concat(Uint8Array.of(0xfe, 252, 100), filled(800, 0x22));   // code 2, first frame 652 bytes
  const bytes = concat(
    page({ flags: BOS, sequence: 0, packets: [OPUS_HEAD] }),
    page({ sequence: 1, packets: [OPUS_TAGS] }),
    page({ sequence: 2, granule: -1n, lacing: [255, 255], data: big.subarray(0, 510) }),
    page({ flags: 1 | EOS, sequence: 3, granule: 960n, lacing: [255, 38], data: big.subarray(510) }),
  );
  const r = parseOgg(bytes);
  eq(messages(r), [], 'issues');
  const pk = r.streams[0].packets[2];
  const packet = childrenOf(childrenOf(childrenOf(r.root)[0])[0])[2];
  const frames = childrenOf(packet).filter(n => n.type === 'frame');
  eq(frames.map(f => f.ranges.length), [2, 1], 'first frame crosses the page boundary');
  eq(frames[0].ranges[0], [pk.ranges[0][0] + 3, 507], 'first piece');
  eq(frames[0].ranges[1][0], pk.ranges[1][0], 'second piece starts on the next page');
});

// ---------------------------------------------------------------- Vorbis (D17)

const vorbisFile = (id = VORBIS_ID, comment = VORBIS_COMMENT, setup = VORBIS_SETUP, audio = [Uint8Array.of(0x00, 1, 2)], granule = 2048n) => concat(
  page({ flags: BOS, sequence: 0, packets: [id] }),
  page({ sequence: 1, packets: [comment, setup] }),
  page({ flags: EOS, sequence: 2, granule, packets: audio }),
);

test('Vorbis headers decode, with no issues on a valid stream', () => {
  const r = parseOgg(vorbisFile());
  eq(messages(r), [], 'issues');
  const v = r.streams[0].vorbis;
  eq([v.id.channels, v.id.rate, v.id.bitrateNominal, v.id.blocksize0, v.id.blocksize1, v.vendor, v.codebooks],
    [2, 44100, 128000, 256, 2048, 'test', 1], 'decoded');
  const sn = childrenOf(childrenOf(r.root)[0])[0];
  eq(childrenOf(sn).map(p => p.label.split(' · ')[1]), ['Vorbis ID header', 'Vorbis comment header', 'Vorbis setup header', '3 B'], 'packet labels');
  eq(childrenOf(childrenOf(sn)[0]).map(n => n.label), [
    'Packet type', 'Magic', 'Vorbis version', 'Audio channels', 'Audio sample rate',
    'Bitrate maximum', 'Bitrate nominal', 'Bitrate minimum', 'Block sizes', 'Framing bit',
  ], 'identification fields');
});

test('Vorbis header problems are reported', () => {
  const id = VORBIS_ID.slice();
  id[28] = 0x5c;   // blocksize_0 = 2^12, blocksize_1 = 2^5
  id[29] = 0;      // framing bit clear
  id[11] = 0;      // no channels
  let r = parseOgg(vorbisFile(id));
  assert(has(r, 'error', 'Block sizes must be 64 to 8192'), 'block sizes');
  assert(has(r, 'error', 'Framing bit is not set'), 'framing');
  assert(has(r, 'error', 'channel count is 0'), 'channels');

  const comment = VORBIS_COMMENT.slice();
  comment[comment.length - 1] = 0;
  assert(has(parseOgg(vorbisFile(VORBIS_ID, comment)), 'error', 'Framing bit after the comments'), 'comment framing bit');

  const setup = VORBIS_SETUP.slice();
  setup[8] = 0x41;
  assert(has(parseOgg(vorbisFile(VORBIS_ID, VORBIS_COMMENT, setup)), 'error', 'sync pattern'), 'codebook sync');

  assert(has(parseOgg(vorbisFile(VORBIS_ID, VORBIS_COMMENT, VORBIS_SETUP, [Uint8Array.of(0x01, 2)])), 'error', 'packet type bit set'), 'audio type bit');
  assert(has(parseOgg(vorbisFile(VORBIS_ID, VORBIS_SETUP, VORBIS_COMMENT)), 'error', 'should be the Vorbis comment header'), 'header order');
});

// ---------------------------------------------------------------- chained links

test('Chained files group the logical view by chain link', () => {
  const r = parseOgg(concat(opusFile({ serial: 7 }), opusFile({ serial: 8 })));
  const links = childrenOf(childrenOf(r.root)[0]);
  eq(links.map(n => [n.type, n.label]), [['link', 'Chain link 1 · Opus'], ['link', 'Chain link 2 · Opus']], 'links');
  eq(childrenOf(links[1]).map(n => n.label.slice(0, 17)), ['Stream 0x00000008'], 'stream under its link');
});

// ---------------------------------------------------------------- negative granules, empty streams, late Opus BOS (D32)

test('A negative granule position (other than -1) is an Opus error and a Vorbis warning', () => {
  eq(granuleHex(-230100481n), '0xFFFFFFFFF248F1FF', 'stored form');
  let r = parseOgg(opusStream({ audio: [
    { packets: audio20(2), granule: 1920n, flags: 0 },
    { packets: audio20(1), granule: -230100481n, flags: 0 },
    { packets: audio20(1), granule: 3840n },
  ] }));
  eq(messages(r), ['error: Granule position -230100481 (stored as 0xFFFFFFFFF248F1FF) is negative: granule positions are non-negative, and only -1 has a meaning (no packet completes on the page)'],
    'one issue: no "goes backwards", no continuity error on or after it');
  eq(r.streams[0].opus.lastGranule, 3840n, 'last granule skips the negative one');
  const hdr = childrenOf(childrenOf(childrenOf(r.root)[1])[3])[0];
  const field = childrenOf(hdr).find(n => n.label.startsWith('Granule position'));
  assert(field.display.includes('0xFFFFFFFFF248F1FF') && field.issues.length === 1, 'field shows the stored value, with the issue');

  r = parseOgg(opusStream({ audio: [{ packets: audio20(1), granule: -1n, flags: 0 }, { packets: audio20(1), granule: 1920n }] }));
  assert(!has(r, 'error', 'is negative'), '-1 is not negative in this sense');

  r = parseOgg(vorbisFile(VORBIS_ID, VORBIS_COMMENT, VORBIS_SETUP, [Uint8Array.of(0x00, 1, 2)], -2048n));
  assert(has(r, 'warning', 'Granule position -2048 (stored as 0xFFFFFFFFFFFFF800) is negative'), 'Vorbis warning');
  assert(!r.issues.some(i => i.severity === 'error'), 'no Vorbis error');
});

test('A stream with headers but no audio data is a warning', () => {
  let r = parseOgg(concat(page({ flags: BOS, packets: [OPUS_HEAD] }), page({ flags: EOS, sequence: 1, packets: [OPUS_TAGS] })));
  eq(messages(r), ['warning: No audio data: the stream ends after its headers'], 'Opus');
  r = parseOgg(concat(page({ flags: BOS, packets: [VORBIS_ID] }), page({ flags: EOS, sequence: 1, packets: [VORBIS_COMMENT, VORBIS_SETUP] })));
  eq(messages(r), ['warning: No audio data: the stream ends after its headers'], 'Vorbis');
  eq(messages(parseOgg(opusFile())), [], 'not for a stream with audio');
});

test('An Opus BOS after data pages, while another Opus stream is open, starts a new chain link', () => {
  const unfinished = opusStream({ serial: 7, audio: [{ packets: audio20(1), granule: 960n, flags: 0 }] });
  const r = parseOgg(concat(unfinished, opusFile({ serial: 8 }), opusFile({ serial: 9 })));
  eq(r.streams.map(s => [s.serial, s.link]), [[7, 0], [8, 1], [9, 2]], 'links (the unfinished stream does not hold link 3 back)');
  eq(messages(r), [
    'warning: Stream 0x00000007 has no EOS page (file truncated, or stream unfinished)',
    'warning: BOS page while stream 0x00000007 has not ended (no EOS page): read as the start of chain link 2, since an Ogg Opus link holds one Opus stream',
  ], 'issues');
  const links = childrenOf(childrenOf(r.root)[0]);
  eq(links.map(n => n.label), ['Chain link 1 · Opus', 'Chain link 2 · Opus', 'Chain link 3 · Opus'], 'tree');
});

// ---------------------------------------------------------------- Opus conformance vectors

// The RFC 6716 / RFC 8251 test vector bitstreams in Ogg Opus files (tests/vectors/make-opus-vectors.mjs).
// [channels, audio packets, samples]: totals from the source .bit files.
const VECTORS = [
  [2, 2147, 1415040], [2, 1185, 1201440], [2, 998, 1015680], [2, 1265, 1278240],
  [2, 2037, 1304160], [2, 1876, 1200960], [2, 4186, 1085040], [2, 1247, 1310160],
  [2, 1337, 1323600], [2, 1912, 1536480], [2, 553, 1440960], [1, 1332, 1278720],
];

test('Opus conformance vectors (RFC 6716, RFC 8251) parse cleanly, with every node built', async (ctx) => {
  for (const [i, [channels, packets, samples]] of VECTORS.entries()) {
    const name = `testvector${String(i + 1).padStart(2, '0')}`;
    const bytes = await ctx.fixture(`tests/vectors/${name}.opus`);
    if (!bytes) throw new Skip(`${name}.opus not present (build it with tests/vectors/make-opus-vectors.mjs)`);
    const r = parseOgg(bytes, name);
    eq(messages(r), [], `${name} issues`);
    const s = r.streams[0];
    eq([r.streams.length, s.opus.head.channels, s.packets.length - s.opus.audioStart, s.opus.samples, s.opus.lastGranule],
      [1, channels, packets, samples, BigInt(samples)], name);
    const walk = n => { for (const c of childrenOf(n)) walk(c); };
    walk(r.root);
    for (const off of [0, bytes.length >> 1, bytes.length - 1]) {
      assert(findDeepestAt(r.root, off) !== r.root, `${name}: byte ${off} resolves to a node`);
    }
  }
});
