// Codec-layer tests for Ogg FLAC (RFC 9639), Ogg Theora (Theora spec) and Ogg Speex (Speex
// manual) (D41): headers, frame headers and walks, granule checks, the generated test files in
// tests/vectors, and their timeline and summary.

import { test, assert, eq, Skip } from './harness.js';
import {
  page, concat, ascii, filled, be, BOS, EOS, flacBlock, flacFirst, commentBody, flacFrame,
  theoraId, THEORA_COMMENT, THEORA_SETUP, theoraFrame, speexHeader, packBits, nbFrame,
} from './builder.js';
import { parseOgg } from '../assets/js/ogg.js';
import { childrenOf } from '../assets/js/node.js';
import { parseFrameHeader } from '../assets/js/flac.js';
import { walkFrames } from '../assets/js/speex.js';
import { buildTimeline, packetTime } from '../assets/js/timeline.js';
import { summarize } from '../assets/js/summary.js';

const messages = r => r.issues.map(i => `${i.severity}: ${i.message}`);
const has = (r, severity, text) => r.issues.some(i => i.severity === severity && i.message.includes(text));
const close = (a, b, what, eps = 1e-9) => assert(Math.abs(a - b) < eps, `${what}: expected ${b}, got ${a}`);
const packetNode = (r, i) => {
  const streamNode = childrenOf(childrenOf(r.root)[0])[0];
  return childrenOf(streamNode)[i];
};

/** An Ogg FLAC stream: page 0 the first packet, page 1 the header packets, then one page per `audio` entry. */
function flacStream({ first = flacFirst(), headers = [flacBlock(4, commentBody('me', ['TITLE=x']), true)], audio, serial = 1 } = {}) {
  audio = audio ?? [{ frames: [flacFrame({ number: 0 }), flacFrame({ number: 1 })], granule: 8192n }];
  return concat(
    page({ flags: BOS, serial, sequence: 0, packets: [first] }),
    page({ serial, sequence: 1, packets: headers }),
    ...audio.map((a, i) => page({ serial, sequence: 2 + i, granule: a.granule, flags: i === audio.length - 1 ? EOS : 0, packets: a.frames })),
  );
}

// ---------------------------------------------------------------- FLAC (RFC 9639)

test('FLAC: mapping header, streaminfo, comment block and frame headers decode, with valid CRCs', () => {
  const r = parseOgg(flacStream());
  eq(messages(r), [], 'issues');
  const s = r.streams[0];
  eq(s.codec, 'FLAC', 'codec');
  const i = s.flac.info;
  eq([i.major, i.minor, i.headerCount, i.rate, i.channels, i.bps, i.minBlock, i.maxBlock], [1, 0, 1, 44100, 2, 16, 4096, 4096], 'streaminfo');
  eq([s.flac.audioStart, s.flac.vendor, s.flac.comments], [2, 'me', [{ key: 'TITLE', value: 'x' }]], 'comment block');
  eq(s.packets.map(p => p.kind), ['FLAC mapping header', 'Vorbis comment block', null, null], 'kinds');
  eq(childrenOf(packetNode(r, 2)).map(n => n.label), ['Frame header · 6 B', 'Subframes (not decoded) · 8 B', 'CRC-16'], 'frame nodes');
  const hdr = childrenOf(packetNode(r, 2))[0];
  eq(hdr.children.map(n => n.display), [
    '0xFFF8 · fixed block size', '4,096 samples · 44,100 Hz', '2 ch (left, right) · 16-bit', '0 (coded in 1 byte)', `0x${r.bytes[r.pages[2].dataOffset + 5].toString(16).toUpperCase().padStart(2, '0')} · valid`,
  ], 'frame header fields');
  assert(packetNode(r, 2).label.includes('4,096 samples · stereo'), 'packet label');
  const sm = summarize(r, buildTimeline(r));
  close(sm.duration, 8192 / 44100, 'duration');
  eq([sm.streams[0].flac.bps, sm.streams[0].flac.mix], [16, { blockSize: { 4096: 2 }, coding: { stereo: 2 }, frames: 2 }], 'summary');
});

test('FLAC: uncommon block sizes and rates, variable block size and long coded numbers', () => {
  const f = flacFrame({ variable: true, number: 100000, blockBits: 7, rateBits: 13, extra: [...be(999, 2), ...be(22050, 2)] });
  const r = parseFrameHeader(f);
  eq([r.problems, r.strategy, r.number, r.numberLen, r.blockSize, r.sizeLen, r.rate, r.rateLen, r.crc16Ok], [[], 1, 100000, 4, 1000, 2, 22050, 2, true], 'header');
  const r8 = parseFrameHeader(flacFrame({ blockBits: 6, rateBits: 12, extra: [191, 96] }));
  eq([r8.blockSize, r8.rate], [192, 96000], '8-bit uncommon fields');
  const badCrc = f.slice(); badCrc[9] ^= 1;
  assert(parseFrameHeader(badCrc).problems.some(p => p.message.includes('CRC-8 mismatch')), 'CRC-8');
  const badNumber = flacFrame(); badNumber[4] = 0x80;
  assert(parseFrameHeader(badNumber).fatal, 'invalid first byte of the coded number');
  const reserved = parseFrameHeader(flacFrame({ blockBits: 0, chanBits: 12, depthBits: 3 }));
  eq(reserved.problems.map(p => p.message.split(' ').slice(0, 3).join(' ')), ['Block size bits', 'Channel bits 0b1100', 'Bit depth bits'], 'reserved values');
  const noFooter = parseFrameHeader(f.subarray(0, 18), false);
  eq([noFooter.problems, noFooter.blockSize, noFooter.crc16Ok], [[], 1000, null], 'header only, CRC-16 skipped');
});

test('FLAC: a frame without the sync code shows no header fields', () => {
  const bad = flacFrame({ number: 0 }); bad[1] = 0x00;
  const r = parseOgg(flacStream({ audio: [{ frames: [bad, Uint8Array.of(0xff, 0xf8, 0)], granule: 4096n }] }));
  assert(has(r, 'error', 'does not start with the frame sync code'), 'sync issue');
  eq(childrenOf(packetNode(r, 2)).map(n => n.label), ['Sync code', `Unparsed data · ${bad.length - 2} B`], 'bad sync: sync code and unparsed data');
  eq(childrenOf(packetNode(r, 3)).map(n => n.label), ['Unparsed data · 3 B'], 'too short for a header');
});

test('FLAC: damaged frames, frame number gaps, block sizes and granule positions are reported', () => {
  const damaged = flacFrame({ number: 2 }); damaged[8] ^= 0xff;
  const r = parseOgg(flacStream({
    audio: [
      { frames: [flacFrame({ number: 0 }), flacFrame({ number: 1 })], granule: 8192n },
      { frames: [damaged, flacFrame({ number: 5 }), flacFrame({ number: 6, blockBits: 13 })], granule: 999n },
    ],
  }));
  assert(has(r, 'error', 'Frame CRC-16 mismatch'), 'CRC-16');
  assert(has(r, 'warning', 'Frame number is 5; 3 was expected'), 'frame number gap');
  assert(has(r, 'error', 'Block size 8,192 is above the streaminfo maximum (4,096)'), 'block size');
  assert(has(r, 'warning', 'Granule position 999 should be 24576'), 'granule continuity');
  // The CRC issue sits on the CRC-16 field once the packet's nodes are built.
  const crc = childrenOf(packetNode(r, 4)).find(n => n.label === 'CRC-16');
  eq(crc.issues.map(i => i.message.slice(0, 24)), ['Frame CRC-16 mismatch: s'], 'issue placement');
});

test('FLAC: header packet rules (count, Vorbis comment first, zero padding, placement, granules)', () => {
  const r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [flacFirst({ headers: 2 })] }),
    page({ sequence: 1, granule: 5n, packets: [flacBlock(1, filled(4, 1), true)] }),
    page({ flags: EOS, sequence: 2, granule: 4096n, packets: [flacFrame()] }),
  ));
  assert(has(r, 'error', 'announces 2 header packets, but packet 2 is an audio frame'), 'header count');
  assert(has(r, 'warning', 'should be a Vorbis comment block, not Padding'), 'comment first');
  assert(has(r, 'error', 'Padding must be zero bits'), 'padding');
  assert(has(r, 'error', 'Header page granule position must be 0, not 5'), 'header granule');

  const shared = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [flacFirst(), flacBlock(4, commentBody(), true)] }),
    page({ flags: EOS, sequence: 1, granule: 4096n, packets: [flacFrame()] }),
  ));
  assert(has(shared, 'error', 'must be alone on the first page'), 'first packet alone');
});

test('FLAC: seek table, picture and cuesheet blocks decode and are checked', () => {
  const point = (sample, offset, n) => concat(be(sample, 8), be(offset, 8), be(n, 2));
  const seek = flacBlock(3, concat(point(4096, 100, 4096), point(0, 0, 4096)));
  const pic = flacBlock(6, concat(be(3, 4), be(10, 4), ascii('image/jpeg'), be(0, 4), be(640, 4), be(480, 4), be(24, 4), be(0, 4), be(3, 4), Uint8Array.of(1, 2, 3)));
  const track = concat(be(8192, 8), Uint8Array.of(7), filled(12, 0), Uint8Array.of(0), filled(13, 0), Uint8Array.of(0));
  const cue = flacBlock(5, concat(filled(395, 0), Uint8Array.of(1), track), true);
  const r = parseOgg(flacStream({ first: flacFirst({ headers: 4 }), headers: [flacBlock(4, commentBody()), seek, pic, cue] }));
  assert(has(r, 'error', 'Seek point 1 (sample 0) is not above the previous one (4096)'), 'seek table order');
  assert(has(r, 'error', 'The lead-out track number must be 255, not 7'), 'cuesheet lead-out');
  eq(r.streams[0].flac.pictures, [{ type: 3, mime: 'image/jpeg', description: '', width: 640, height: 480, depth: 24, colours: 0, dataLength: 3 }], 'picture');
  eq(childrenOf(packetNode(r, 3)).slice(0, 2).map(n => n.display), ['Picture, 45 bytes', '3 · front cover'], 'picture nodes');
  eq(childrenOf(packetNode(r, 2)).find(n => n.type === 'seekTable').children.length, 2, 'seek points');
});

// ---------------------------------------------------------------- Theora

/** A Theora stream: ID page, comment and setup page, then one page per `data` entry. */
function theoraStream({ id = theoraId(), data, serial = 2 }) {
  return concat(
    page({ flags: BOS, serial, sequence: 0, packets: [id] }),
    page({ serial, sequence: 1, packets: [THEORA_COMMENT, THEORA_SETUP] }),
    ...data.map((d, i) => page({ serial, sequence: 2 + i, granule: d.granule, flags: i === data.length - 1 ? EOS : 0, packets: d.frames })),
  );
}

test('Theora: identification header, frame types and split keyframe granule positions', () => {
  const r = parseOgg(theoraStream({
    data: [
      { frames: [theoraFrame(true), theoraFrame(false), theoraFrame(false)], granule: 1n << 6n | 2n },
      { frames: [theoraFrame(true), theoraFrame(false)], granule: 4n << 6n | 1n },
    ],
  }));
  eq(messages(r), [], 'issues');
  const t = r.streams[0].theora;
  eq([t.id.picw, t.id.pich, t.id.fps, t.id.kfgshift, t.audioStart, t.mix], [32, 32, 25, 6, 3, { key: 2, inter: 3, dropped: 0, frames: 5 }], 'stream');
  assert(childrenOf(childrenOf(r.root)[0])[0].label.includes('Theora · 32×32 · 25 fps · 0.200 s'), 'stream label');
  eq(childrenOf(packetNode(r, 3)).map(n => n.display ?? n.label), ['intra (keyframe), qi 10', 'Frame data (not decoded) · 5 B'], 'frame nodes');
  const tl = buildTimeline(r);
  close(packetTime(r, tl, r.streams[0].packets[4]), 1 / 25, 'second frame time');
  close(summarize(r, tl).duration, 0.2, 'duration');
});

test('Theora: wrong granules, a non-keyframe start, reserved bits and KFGSHIFT overflow are errors', () => {
  const r = parseOgg(theoraStream({
    data: [
      { frames: [theoraFrame(true), theoraFrame(false)], granule: 1n << 6n | 1n },
      { frames: [theoraFrame(false)], granule: 1n << 6n | 5n },
    ],
  }));
  assert(has(r, 'error', 'counts 6 frames; 3 were expected'), 'frame count');
  const start = parseOgg(theoraStream({ id: theoraId({ reserved: 1 }), data: [{ frames: [theoraFrame(false)], granule: 1n }] }));
  assert(has(start, 'error', 'The first frame must be an intra frame'), 'first frame');
  assert(has(start, 'error', 'The 3 reserved bits after the pixel format must be 0'), 'reserved bits');
  const shift = parseOgg(theoraStream({ id: theoraId({ kfgshift: 1 }), data: [{ frames: [theoraFrame(true), theoraFrame(false), theoraFrame(false)], granule: 3n }] }));
  assert(has(shift, 'error', 'KFGSHIFT 1 allows at most 1'), 'KFGSHIFT overflow');
});

// ---------------------------------------------------------------- Speex

test('Speex: the frame walk reads in-band messages, narrowband frames, wideband layers and the terminator', () => {
  const d = packBits([[0, 1], [14, 4], [9, 4], [0, 8], ...nbFrame(3), [1, 1], [2, 3], [0, 108], [0, 1], [15, 4]]);
  const w = walkFrames(d, 2);
  eq([w.items.map(i => i.kind), w.frames, w.problems], [['inband', 'frame', 'terminator'], 1, []], 'walk');
  eq([w.items[0].code, w.items[1].nb, w.items[1].wb, w.items[1].to - w.items[1].from], [9, 3, [2], 160 + 112], 'items');
  eq(walkFrames(packBits([[0, 1], [10, 4], [0, 20]]), 1).problems.map(p => p.message), ['Narrowband mode 10 is reserved'], 'reserved mode');
  eq(walkFrames(packBits([[0, 1], [5, 4], [0, 50]]), 1).problems[0].message, 'Frame 0 (narrowband mode 5, 300 bits) runs past the end of the packet', 'short packet');
});

test('Speex: header fields, frames per packet and granule continuity', () => {
  const two = packBits([...nbFrame(3), ...nbFrame(3)]);
  const r = parseOgg(concat(
    page({ flags: BOS, serial: 3, sequence: 0, packets: [speexHeader({ framesPerPacket: 2 })] }),
    page({ serial: 3, sequence: 1, packets: [commentBody('me', ['A=b'])] }),
    page({ serial: 3, sequence: 2, granule: 920n, packets: [two, two, two] }),
    page({ flags: EOS, serial: 3, sequence: 3, granule: 1300n, packets: [packBits(nbFrame(3))] }),
  ));
  const s = r.streams[0];
  eq([s.codec, s.speex.head.rate, s.speex.head.framesPerPacket, s.speex.vendor, s.speex.mix.frames], ['Speex', 8000, 2, 'me', 7], 'stream');
  assert(has(r, 'info', 'granule position 920 is 40 samples below the 960'), 'lookahead');
  assert(has(r, 'warning', 'Packet holds 1 frame; the header says 2'), 'frame count');
  assert(has(r, 'warning', 'Granule position 1300 should be 1240'), 'continuity');
  eq(childrenOf(packetNode(r, 2)).map(n => n.label), ['Frame 0 · NB mode 3 (8.00 kbit/s)', 'Frame 1 · NB mode 3 (8.00 kbit/s)'], 'frame nodes');
  const bad = parseOgg(page({ flags: BOS | EOS, serial: 3, packets: [speexHeader({ frameSize: 300, channels: 3, mode: 1 })] }));
  assert(has(bad, 'warning', 'Frame size is 300; wideband frames are 320 samples'), 'frame size');
  assert(has(bad, 'error', '3 channels: Speex supports 1 or 2'), 'channels');
});

// ---------------------------------------------------------------- generated test files (tests/vectors)

const VECTORS = {
  'flac-stereo.oga': [['FLAC', 2]],
  'flac-mono-24.oga': [['FLAC', 1.5]],
  'theora-vorbis.ogv': [['Theora', 2], ['Vorbis', 2]],
  'speex-nb.spx': [['Speex', 2]],
  'speex-wb-stereo.spx': [['Speex', 2]],
  'speex-uwb.spx': [['Speex', 1]],
};

/** Builds every node of the tree (fine for small files). */
function expandAll(n) { for (const c of childrenOf(n)) expandAll(c); }

test('Generated FLAC, Theora and Speex files (tests/vectors) parse with no errors or warnings', async ctx => {
  let found = 0;
  for (const [name, streams] of Object.entries(VECTORS)) {
    const bytes = await ctx.fixture(`tests/vectors/${name}`);
    if (!bytes) continue;
    found++;
    const r = parseOgg(bytes, name);
    eq(messages(r).filter(m => !m.startsWith('info')), [], `${name}: issues`);
    const sm = summarize(r, buildTimeline(r));
    eq(sm.streams.map(s => s.codec), streams.map(s => s[0]), `${name}: codecs`);
    sm.streams.forEach((s, k) => close(s.duration, streams[k][1], `${name}: duration of ${s.codec}`, 0.02));
    expandAll(r.root);
  }
  if (!found) throw new Skip('tests/vectors files not present');
});

test('Timeline: the play mark follows the audio stream, and FLAC frames count back from the granule', async ctx => {
  const ogv = await ctx.fixture('tests/vectors/theora-vorbis.ogv');
  const flac = await ctx.fixture('tests/vectors/flac-stereo.oga');
  if (!ogv || !flac) throw new Skip('tests/vectors files not present');
  const r = parseOgg(ogv);
  const tl = buildTimeline(r);
  eq([...new Set(Array.from(tl.order, i => r.pages[i].stream.codec))], ['Vorbis'], 'play-mark stream');
  const f = parseOgg(flac);
  const ftl = buildTimeline(f);
  close(packetTime(f, ftl, f.streams[0].packets[3]), 1024 / 44100, 'second frame');
  const s = summarize(f, ftl).streams[0];
  eq([s.channels, s.rate, s.flac.bps, s.flac.minBlock, s.flac.strategy], [2, 44100, 16, 1024, 0], 'summary');
});
