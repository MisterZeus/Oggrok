// Phase 3 tests: the timeline (audio sync and go-to time), the file summary, and search.

import { test, assert, eq, Skip } from './harness.js';
import { page, concat, filled, opusStream, opusFile, VORBIS_ID, VORBIS_COMMENT, VORBIS_SETUP, BOS, EOS } from './builder.js';
import { parseOgg } from '../assets/js/ogg.js';
import { findDeepestAt } from '../assets/js/node.js';
import { buildTimeline, pageAtTime, pageTime, packetTime, pagesAtGranule } from '../assets/js/timeline.js';
import { summarize } from '../assets/js/summary.js';
import { vorbisPacketSamples } from '../assets/js/vorbis.js';
import {
  parseInteger, parseTime, formatTime, parseHexPattern, textPattern, findBytes, findWrapping,
} from '../assets/js/search.js';

// CELT fullband 20 ms stereo, code 0: 960 samples. OPUS_HEAD has a pre-skip of 312.
const pkt = (len = 3) => concat(Uint8Array.of(0xfc), filled(len - 1));
const pkts = (n, len) => Array.from({ length: n }, () => pkt(len));
const close = (a, b, what) => assert(Math.abs(a - b) < 1e-9, `${what}: expected ${b}, got ${a}`);

/** Header pages, then a page of 3 packets (granule 2880 + offset) and one of 2 (4800 + offset). */
const shortOpus = ({ serial = 1, offset = 0n } = {}) => opusStream({
  serial,
  audio: [{ packets: pkts(3), granule: 2880n + offset }, { packets: pkts(2), granule: 4800n + offset }],
});

// ---------------------------------------------------------------- timeline

test('Timeline: Opus page and packet times count back from granules and the pre-skip', () => {
  const r = parseOgg(shortOpus());
  const tl = buildTimeline(r);
  close(tl.total, (4800 - 312) / 48000, 'duration');
  assert(Number.isNaN(pageTime(tl, r.pages[0])) && Number.isNaN(pageTime(tl, r.pages[1])), 'header pages have no time');
  close(tl.start[2], 0, 'first audio page starts at 0');
  close(tl.end[2], (2880 - 312) / 48000, 'first audio page end');
  close(tl.start[3], (2880 - 312) / 48000, 'second audio page start');
  const p = r.streams[0].packets;
  assert(Number.isNaN(packetTime(r, tl, p[0])), 'OpusHead has no time');
  close(packetTime(r, tl, p[2]), 0, 'first audio packet (inside the pre-skip)');
  close(packetTime(r, tl, p[3]), (960 - 312) / 48000, 'second audio packet');
  close(packetTime(r, tl, p[5]), (2880 - 312) / 48000, 'first packet of the second page');
  eq([pageAtTime(tl, 0), pageAtTime(tl, 0.01), pageAtTime(tl, 0.06), pageAtTime(tl, 99)], [2, 2, 3, 3], 'time → page');
});

test('Timeline: a cropped start (granules that do not begin at 0) keeps the duration', () => {
  const r = parseOgg(shortOpus({ offset: 48000n }));
  eq(r.streams[0].opus.startGranule, 48000n, 'start position');
  close(buildTimeline(r).total, (4800 - 312) / 48000, 'duration');
  assert(r.root.children[0].children[0].label.includes('0.093 s'), `stream label: ${r.root.children[0].children[0].label}`);
});

test('Timeline: chain links play one after the other', () => {
  const r = parseOgg(concat(shortOpus({ serial: 7 }), shortOpus({ serial: 8, offset: 4800n })));
  const tl = buildTimeline(r);
  const d = (4800 - 312) / 48000;
  eq(tl.links.map(l => l.index), [0, 1], 'links');
  close(tl.links[1].start, d, 'second link start');
  close(tl.total, 2 * d, 'total');
  const second = r.streams[1].pages[2];
  close(pageTime(tl, second), d, 'first audio page of link 2');
  eq(pageAtTime(tl, d + 0.01), second.index, 'time → page in link 2');
  eq(pagesAtGranule(r, 3000n).map(pg => pg.index), [3, 6], 'granule → first page at or past it, per stream');
});

test('Timeline: Vorbis packets share their page\'s time span', () => {
  const a = Uint8Array.of(0x00, 1, 2);
  const r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [VORBIS_ID] }),
    page({ sequence: 1, packets: [VORBIS_COMMENT, VORBIS_SETUP] }),
    page({ flags: EOS, sequence: 2, granule: 44100n, packets: [a, a] }),
  ));
  const tl = buildTimeline(r);
  close(tl.total, 1, 'duration');
  const p = r.streams[0].packets;
  eq([packetTime(r, tl, p[3]), packetTime(r, tl, p[4])], [0, 0.5], 'packet times');
});

/** VORBIS_SETUP followed by a mode section (6-bit count − 1, 41 bits per mode) and the framing bit. */
function vorbisSetupWithModes(flags) {
  const bits = [];
  const put = (v, n) => { for (let i = 0; i < n; i++) bits.push((v >> i) & 1); };
  put(flags.length - 1, 6);
  for (const f of flags) { put(f, 1); put(0, 16); put(0, 16); put(0, 8); }
  put(1, 1);
  const tail = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((b, i) => { tail[i >> 3] |= b << (i & 7); });
  return concat(VORBIS_SETUP, tail);
}

test('Timeline: Vorbis block sizes give packet times, and a non-zero start granule is subtracted', () => {
  // Mode 0 short (256), mode 1 long (2048). Long packets (mode bit set: 0x02) add 1024 samples
  // each after the first, which adds none. The first audio page's granule is 4800 above its
  // 2048 samples, so the stream starts at sample 4800.
  const long = Uint8Array.of(0x02, 1, 2);
  const r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [VORBIS_ID] }),
    page({ sequence: 1, packets: [VORBIS_COMMENT, vorbisSetupWithModes([0, 1])] }),
    page({ sequence: 2, granule: 6848n, packets: [long, long, long] }),
    page({ flags: EOS, sequence: 3, granule: 8896n, packets: [long, long] }),
  ));
  const s = r.streams[0];
  eq([...s.vorbis.modes], [0, 1], 'modes read from the end of the setup header');
  eq(s.vorbis.startGranule, 4800n, 'start granule');
  eq(r.issues.map(i => `${i.severity}: ${i.message.split(' (')[0]}`), ['info: Stream starts at sample 4800'], 'issues');
  const tl = buildTimeline(r);
  close(tl.total, 4096 / 44100, 'duration counts from the start granule');
  close(summarize(r, tl).duration, 4096 / 44100, 'summary duration');
  const times = s.packets.slice(3).map(p => packetTime(r, tl, p) * 44100);
  [0, 0, 1024, 2048, 3072].forEach((t, i) => close(times[i], t, `packet ${i + 3} time (samples)`));
});

test('Vorbis: a packet that names a mode past the last one is flagged and adds no samples', () => {
  // 3 modes: ilog(2) = 2 mode bits, so mode 3 can be written but is not defined.
  const long = Uint8Array.of(0x02, 1, 2), mode3 = Uint8Array.of(0x06, 1, 2);
  const r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [VORBIS_ID] }),
    page({ sequence: 1, packets: [VORBIS_COMMENT, vorbisSetupWithModes([0, 1, 0])] }),
    page({ flags: EOS, sequence: 2, granule: 2048n, packets: [long, mode3, long, long] }),
  ));
  const p = r.streams[0].packets[4];
  eq(p.issues.map(i => `${i.severity}: ${i.message}`), ['warning: Mode number 3, but the setup header defines 3 modes (0 to 2): the packet cannot be decoded'], 'issue');
  eq(r.streams[0].packets.slice(3).map(q => vorbisPacketSamples(r.bytes, r.streams[0], q)), [0, 0, 1024, 1024], 'samples: the undefined mode is skipped');
  eq(r.streams[0].vorbis.startGranule, 0n, 'start');
});

test('Tree nodes link back to their page and packet records', () => {
  const r = parseOgg(opusFile());
  const pg = r.pages[2];
  eq(findDeepestAt(r.root, pg.offset, pg.length).page === pg, true, 'page node');
  const p = r.streams[0].packets[3];
  eq(findDeepestAt(r.root, p.ranges[0][0], p.length).packet === p, true, 'packet node');
});

// ---------------------------------------------------------------- summary

test('Summary: duration, bitrate, Opus mode mix and counts', () => {
  const bytes = shortOpus();
  const r = parseOgg(bytes);
  const sm = summarize(r, buildTimeline(r));
  const d = (4800 - 312) / 48000;
  close(sm.duration, d, 'duration');
  close(sm.bitrate, (bytes.length * 8) / d, 'bitrate');
  eq([sm.pages, sm.packets, sm.chained, sm.streams.length], [4, 7, false, 1], 'counts');
  const s = sm.streams[0];
  eq([s.channels, s.rate, s.audioPackets, s.vendor, s.peakBitrate], [2, 48000, 5, 'test', null], 'stream');
  eq([s.opus.preSkip, s.opus.family], [312, 0], 'OpusHead');
  eq(s.opus.mix, { mode: { CELT: 5 }, bandwidth: { FB: 5 }, frameSamples: { 960: 5 }, channels: { mono: 0, stereo: 5 }, packets: 5 }, 'mix');
});

test('Summary: the peak bitrate is the busiest window of at least 1 s', () => {
  // Three 1 s pages (50 × 20 ms); the middle one has 100-byte packets, the others 3-byte ones.
  const r = parseOgg(opusStream({
    audio: [
      { packets: pkts(50), granule: 48000n }, { packets: pkts(50, 100), granule: 96000n }, { packets: pkts(50), granule: 144000n },
    ],
  }));
  const s = summarize(r, buildTimeline(r)).streams[0];
  close(s.peakBitrate, r.pages[3].length * 8, 'peak');
  assert(s.bitrate < s.peakBitrate, 'average below peak');
});

test('Summary: Vorbis rate, nominal bitrate and block sizes', () => {
  const r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [VORBIS_ID] }),
    page({ sequence: 1, packets: [VORBIS_COMMENT, VORBIS_SETUP] }),
    page({ flags: EOS, sequence: 2, granule: 88200n, packets: [Uint8Array.of(0, 1, 2)] }),
  ));
  const s = summarize(r, buildTimeline(r)).streams[0];
  eq([s.duration, s.channels, s.rate, s.audioPackets], [2, 2, 44100, 1], 'stream');
  eq([s.vorbis.bitrateNominal, s.vorbis.blocksize0, s.vorbis.blocksize1, s.vorbis.codebooks], [128000, 256, 2048, 1], 'identification');
});

test('Summary of the reference file matches IMPLEMENTATION.md', async ctx => {
  const bytes = await ctx.fixture('assets/ehren-paper_lights-96.opus');
  if (!bytes) throw new Skip('assets/ehren-paper_lights-96.opus not present');
  const r = parseOgg(bytes);
  const tl = buildTimeline(r);
  const sm = summarize(r, tl);
  eq(sm.duration.toFixed(3), '228.107', 'duration');
  eq((sm.bitrate / 1000).toFixed(1), '92.2', 'average bitrate (kbit/s)');
  const s = sm.streams[0];
  eq([s.audioPackets, s.opus.mix.mode.CELT, s.opus.mix.bandwidth.FB, s.opus.mix.frameSamples[960]], [11406, 11406, 11406, 11406], 'mix');
  assert(s.peakBitrate > s.bitrate, 'peak above average');
  close(packetTime(r, tl, r.streams[0].packets[2]), 0, 'first audio packet');
  eq(pageAtTime(tl, tl.total), r.pages.length - 1, 'end → last page');
});

// ---------------------------------------------------------------- search

test('Search: numbers, times and hex patterns parse', () => {
  eq([parseInteger('0x1A'), parseInteger('1Ah'), parseInteger('6,699'), parseInteger(' 42 '), parseInteger('abc'), parseInteger('-1')],
    [26n, 26n, 6699n, 42n, null, null], 'integers');
  eq([parseTime('83.5'), parseTime('83.5s'), parseTime('1:23.5'), parseTime('1:02:03'), parseTime('x'), parseTime('')],
    [83.5, 83.5, 83.5, 3723, null, null], 'times');
  eq([parseTime('1:75'), parseTime('1:60'), parseTime('1:60:00'), parseTime('125:00'), parseTime('1:59.5'), parseTime('90')],
    [null, null, null, 7500, 119.5, 90], 'minutes and seconds after a colon are below 60');
  eq([formatTime(83.5), formatTime(3723), formatTime(0.0005), formatTime(null)], ['1:23.500', '1:02:03.000', '0:00.001', '–'], 'formatted times');
  const p = parseHexPattern('4F ?? 6753 0x0A, B');
  eq([[...p.bytes], [...p.mask]], [[0x4f, 0, 0x67, 0x53, 0x0a, 0x0b], [1, 0, 1, 1, 1, 1]], 'hex pattern');
  for (const bad of ['zz', '4F6', '?? ??', '4?', '']) assert(parseHexPattern(bad).error, `"${bad}" is rejected`);
});

test('Search: byte search forwards, backwards, with wildcards, case folding and wrap-around', () => {
  const d = new TextEncoder().encode('xxOggSyyOggSzz');
  const oggs = textPattern('OggS');
  eq([findBytes(d, oggs), findBytes(d, oggs, { from: 3 }), findBytes(d, oggs, { from: 9 })], [2, 8, -1], 'forward');
  eq([findBytes(d, oggs, { from: 7, backward: true }), findBytes(d, oggs, { from: 100, backward: true }), findBytes(d, oggs, { from: 1, backward: true })], [2, 8, -1], 'backward');
  eq(findBytes(d, parseHexPattern('?? 67 ?? 53')), 2, 'wildcards');
  eq([findBytes(d, textPattern('oggs')), findBytes(d, textPattern('oggs'), { ignoreCase: true }), findBytes(d, textPattern('GGS'), { from: 3, ignoreCase: true }), findBytes(d, textPattern('GGS'), { from: 4, ignoreCase: true })], [-1, 2, 3, 9], 'case');
  eq([findBytes(d, textPattern('OGGS'), { from: 100, backward: true, ignoreCase: true }), findBytes(d, textPattern('oggs'), { from: 7, backward: true, ignoreCase: true })], [8, 2], 'case, backward');
  eq(findWrapping(d, oggs, { from: 9 }), { offset: 2, wrapped: true }, 'wraps forward');
  eq(findWrapping(d, oggs, { from: 1, backward: true }), { offset: 8, wrapped: true }, 'wraps backward');
  eq(findWrapping(d, textPattern('nope'), { from: 0 }), null, 'no match');
  eq(findBytes(d, textPattern('zzz')), -1, 'match would run past the end');
});
