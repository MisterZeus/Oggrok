// Ogg-layer tests (Phase 1): bytes, CRC, page parsing, packet reassembly, validation, tree lookup.

import { test, assert, eq, Skip } from './harness.js';
import { page, concat, ascii, filled, opusFile, OPUS_HEAD, OPUS_TAGS, VORBIS_ID, VORBIS_COMMENT, VORBIS_SETUP, BOS, EOS, CONTINUED } from './builder.js';
import { ByteReader } from '../assets/js/bytes.js';
import { crc32 } from '../assets/js/crc32.js';
import { parseOgg, sniff } from '../assets/js/ogg.js';
import { findDeepestAt, childrenOf, countIssues, addCounts } from '../assets/js/node.js';

const messages = r => r.issues.map(i => `${i.severity}: ${i.message}`);
const has = (r, severity, text) => r.issues.some(i => i.severity === severity && i.message.includes(text));

// ---------------------------------------------------------------- primitives

test('ByteReader reads little-endian values and advances', () => {
  const r = new ByteReader(Uint8Array.of(0x01, 0x34, 0x12, 0x78, 0x56, 0x34, 0x12, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff));
  eq(r.u8(), 1, 'u8');
  eq(r.u16le(), 0x1234, 'u16');
  eq(r.u32le(), 0x12345678, 'u32');
  eq(r.i64le(), -1n, 'i64');
  eq(r.remaining, 0, 'remaining');
  let threw = false;
  try { r.u8(); } catch { threw = true; }
  assert(threw, 'reading past the end throws');
});

test('Ogg CRC-32 matches the standard check value', () => {
  // CRC-32/CKSUM check is 0x765E7680; Ogg's CRC is the same without the final XOR.
  eq(crc32(ascii('123456789')), (0x765e7680 ^ 0xffffffff) >>> 0, 'crc');
});

// ---------------------------------------------------------------- clean files

test('A minimal Opus file parses with no issues', () => {
  const r = parseOgg(opusFile());
  eq(messages(r), [], 'issues');
  eq(r.pages.length, 3, 'pages');
  eq(r.streams.length, 1, 'streams');
  eq(r.streams[0].codec, 'Opus', 'codec');
  eq(r.streams[0].packets.map(p => p.kind), ['OpusHead', 'OpusTags', null, null, null], 'packet kinds');
  eq(r.streams[0].packets[2].length, 3, 'audio packet length');
});

test('A packet spanning two pages is reassembled from two ranges', () => {
  const big = filled(600, 0x11);
  big[0] = 0xfc;   // TOC: one 20 ms CELT frame of 599 bytes
  const bytes = concat(
    page({ flags: BOS, sequence: 0, packets: [OPUS_HEAD] }),
    page({ sequence: 1, packets: [OPUS_TAGS] }),
    page({ sequence: 2, granule: -1n, lacing: [255, 255], data: big.subarray(0, 510) }),
    page({ flags: CONTINUED | EOS, sequence: 3, granule: 960n, lacing: [90], data: big.subarray(510) }),
  );
  const r = parseOgg(bytes);
  eq(messages(r), [], 'issues');
  const p = r.streams[0].packets[2];
  eq(p.length, 600, 'packet length');
  eq(p.ranges.length, 2, 'ranges');
  eq(p.ranges[0][1], 510, 'first piece');
  eq(p.ranges[1][1], 90, 'second piece');
  eq(p.complete, true, 'complete');
});

test('A packet of exactly 255 bytes ends with a 0 lacing value', () => {
  const r = parseOgg(page({ flags: BOS | EOS, packets: [OPUS_HEAD, filled(255)] }));
  eq(r.pages[0].segmentCount, 3, 'segments (19, 255, 0)');
  eq(r.streams[0].packets.map(p => p.length), [19, 255], 'packet lengths');
});

// ---------------------------------------------------------------- validation

test('CRC mismatch is reported on the CRC field, and parsing continues', () => {
  const bytes = opusFile();
  bytes[47 + 30] ^= 0xff;   // flip a byte in page 1's data
  const r = parseOgg(bytes);
  eq(r.pages.length, 3, 'pages still parsed');
  assert(r.pages[1].issues.some(i => i.field === 'crc'), 'page 1 has a CRC issue');
  assert(has(r, 'warning', 'bad CRC'), 'packet warns it holds bad-CRC data');
});

test('Corrupt segment table: resync to the next page', () => {
  const bytes = opusFile();
  bytes[26 + 47] = 200;      // page 1's segment count: now points past the next page
  const r = parseOgg(bytes);
  eq(r.junk.length, 1, 'one corrupt region');
  eq(r.junk[0].kind, 'corrupt', 'kind');
  eq(r.pages.map(p => p.sequence), [0, 2], 'pages around it still parsed');
  assert(has(r, 'warning', 'jumps from 0 to 2'), 'sequence gap reported');
});

test('Non-Ogg bytes before and between pages are skipped and reported', () => {
  const f = opusFile();
  const bytes = concat(ascii('ID3junk'), f.subarray(0, 47), ascii('xx'), f.subarray(47));
  const r = parseOgg(bytes);
  eq(r.pages.length, 3, 'pages');
  eq(r.junk.map(j => [j.offset, j.length]), [[0, 7], [54, 2]], 'junk regions');
  eq(r.issues.filter(i => i.severity === 'error').length, 2, 'errors');
});

test('Truncated file: page, packet and stream problems are all reported', () => {
  const f = opusFile();
  const r = parseOgg(f.subarray(0, f.length - 4));
  assert(has(r, 'error', 'Page truncated'), 'page truncated');
  assert(has(r, 'error', 'cut off by the end of the file'), 'packet cut off');
  eq(r.pages.length, 3, 'truncated page is still listed');
});

test('Tree nodes count their issues by severity', () => {
  const f = opusFile();
  const r = parseOgg(f.subarray(0, f.length - 4));
  eq(r.root.issueCounts, countIssues(r.issues), 'root counts every issue once, by severity');
  assert(r.root.issueCounts.error > 0, 'errors counted');
  // A node's counts are its own issues plus its children's, also once lazy children are built.
  const check = n => {
    const sum = countIssues(n.issues);
    for (const c of childrenOf(n)) addCounts(sum, check(c));
    eq(sum, n.issueCounts, `counts of ${n.label}`);
    return n.issueCounts;
  };
  check(r.root);
});

test('Missing EOS is a warning', () => {
  const r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [OPUS_HEAD] }),
    page({ sequence: 1, packets: [OPUS_TAGS] }),
    page({ sequence: 2, granule: 960n, packets: [Uint8Array.of(0xfc)] }),
  ));
  eq(messages(r), ['warning: Stream 0x00000001 has no EOS page (file truncated, or stream unfinished)'], 'issues');
});

test('Granule must be -1 when no packet ends on the page', () => {
  const big = filled(300);
  const r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [OPUS_HEAD] }),
    page({ sequence: 1, granule: 0n, lacing: [255], data: big.subarray(0, 255) }),
    page({ flags: CONTINUED | EOS, sequence: 2, granule: 960n, lacing: [45], data: big.subarray(255) }),
  ));
  assert(has(r, 'warning', 'should be -1'), 'granule warning');
  assert(r.pages[1].issues.every(i => i.field === 'granule'), 'attached to the granule field');
});

test('Granule going backwards is a warning', () => {
  const r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [OPUS_HEAD] }),
    page({ sequence: 1, granule: 1920n, packets: [OPUS_TAGS] }),
    page({ flags: EOS, sequence: 2, granule: 960n, packets: [Uint8Array.of(0xfc)] }),
  ));
  assert(has(r, 'warning', 'goes backwards'), 'backwards granule');
});

test('Continued flag with no packet in progress is a warning', () => {
  const r = parseOgg(concat(
    page({ flags: BOS, sequence: 0, packets: [OPUS_HEAD] }),
    page({ flags: CONTINUED | EOS, sequence: 1, granule: 960n, packets: [Uint8Array.of(1, 2, 3)] }),
  ));
  assert(has(r, 'warning', 'starts mid-way'), 'orphan continuation');
});

// ---------------------------------------------------------------- multiple streams

test('Multiplexed streams are separated by serial', () => {
  const r = parseOgg(concat(
    page({ flags: BOS, serial: 1, sequence: 0, packets: [OPUS_HEAD] }),
    page({ flags: BOS, serial: 2, sequence: 0, packets: [VORBIS_ID] }),
    page({ flags: EOS, serial: 1, sequence: 1, packets: [OPUS_TAGS] }),
    page({ flags: EOS, serial: 2, sequence: 1, packets: [VORBIS_COMMENT, VORBIS_SETUP] }),
  ));
  eq(messages(r).filter(m => !m.includes('No audio data')), [], 'issues');
  eq(r.streams.map(s => [s.serial, s.codec, s.packets.length]), [[1, 'Opus', 2], [2, 'Vorbis', 3]], 'streams');
});

test('BOS page after data pages of a multiplexed group is a warning', () => {
  const r = parseOgg(concat(
    page({ flags: BOS, serial: 1, sequence: 0, packets: [OPUS_HEAD] }),
    page({ serial: 1, sequence: 1, packets: [OPUS_TAGS] }),
    page({ flags: BOS | EOS, serial: 2, sequence: 0, packets: [VORBIS_ID] }),
    page({ flags: EOS, serial: 1, sequence: 2, packets: [filled(3)] }),
  ));
  assert(has(r, 'warning', 'BOS page after data pages'), 'late BOS');
});

test('Chained streams get consecutive link numbers', () => {
  const r = parseOgg(concat(opusFile({ serial: 7 }), opusFile({ serial: 8 })));
  eq(messages(r), [], 'issues');
  eq(r.streams.map(s => [s.serial, s.link]), [[7, 0], [8, 1]], 'links');
});

// ---------------------------------------------------------------- acceptance (D16)

test('sniff accepts Opus, Vorbis, FLAC, Theora and Speex, and rejects other files with a reason', () => {
  eq(sniff(opusFile()).accepted, true, 'Opus');
  eq(sniff(page({ flags: BOS, packets: [VORBIS_ID] })).accepted, true, 'Vorbis');
  eq(sniff(page({ flags: BOS, packets: [concat(Uint8Array.of(0x7f), ascii('FLAC'), filled(8))] })).accepted, true, 'FLAC');
  eq(sniff(page({ flags: BOS, packets: [concat(Uint8Array.of(0x80), ascii('theora'), filled(8))] })).accepted, true, 'Theora');
  eq(sniff(page({ flags: BOS, packets: [concat(ascii('Speex   '), filled(8))] })).accepted, true, 'Speex');
  const skel = sniff(page({ flags: BOS, packets: [concat(ascii('fishead\0'), filled(8))] }));
  eq(skel.accepted, false, 'Skeleton only');
  assert(skel.reason.includes('Skeleton'), 'reason names the codec');
  const mp3 = sniff(concat(ascii('ID3'), filled(100)));
  eq(mp3.accepted, false, 'not Ogg');
  assert(mp3.reason.includes('Not an Ogg file'), 'reason');
});

// ---------------------------------------------------------------- tree lookup

test('findDeepestAt picks the smallest node at an offset', () => {
  const r = parseOgg(opusFile());
  eq(findDeepestAt(r.root, 5).label, 'Header type', 'flags byte');
  eq(findDeepestAt(r.root, 22).label, 'CRC', 'crc byte');
  eq(findDeepestAt(r.root, 27).label, 'Lacing value 0', 'segment table');
  eq(findDeepestAt(r.root, 30).label, 'Magic signature', 'packet data selects the codec field');
  eq(findDeepestAt(r.root, 47 + 27 + 1 + 8, 4).label, 'Vendor string length', 'OpusTags field');
  eq(findDeepestAt(r.root, 0, 27).type, 'pageHeader', 'span lookup');
});

test('Every page header field node maps to the right bytes', () => {
  const r = parseOgg(opusFile());
  const pageNode = childrenOf(childrenOf(r.root)[1])[2];
  const hdr = childrenOf(pageNode)[0];
  eq(childrenOf(hdr).map(f => [f.label, f.ranges[0][0] - r.pages[2].offset, f.ranges[0][1]]), [
    ['Capture pattern', 0, 4], ['Version', 4, 1], ['Header type', 5, 1], ['Granule position', 6, 8],
    ['Bitstream serial number', 14, 4], ['Page sequence number', 18, 4], ['CRC', 22, 4], ['Page segments', 26, 1],
  ], 'fields');
});

// ---------------------------------------------------------------- reference file (D18)

test('Reference file assets/ehren-paper_lights-96.opus matches IMPLEMENTATION.md', async ctx => {
  const bytes = await ctx.fixture('assets/ehren-paper_lights-96.opus');
  if (!bytes) throw new Skip('reference file not present (it is gitignored)');
  const r = parseOgg(bytes);
  eq(bytes.length, 2629170, 'size');
  eq(r.pages.length, 231, 'pages');
  eq(messages(r), ['info: End trimming: the last 284 decoded samples are discarded (5.92 ms)'], 'issues');
  eq(r.streams.length, 1, 'streams');
  eq(r.streams[0].serial, 905075526, 'serial');
  eq(r.streams[0].codec, 'Opus', 'codec');
  const p = i => [r.pages[i].offset, r.pages[i].flags, r.pages[i].granule, r.pages[i].segmentCount];
  eq(p(0), [0, BOS, 0n, 1], 'page 0');
  eq(p(1), [47, 0, 0n, 2], 'page 1');
  eq(p(2), [373, 0, 48000n, 54], 'page 2');
  eq(p(230), [2629119, EOS, 10949476n, 6], 'page 230');
  const pk = r.streams[0].packets;
  eq([pk[0].kind, pk[0].length, pk[1].kind, pk[1].length], ['OpusHead', 19, 'OpusTags', 297], 'header packets');
  eq(bytes[pk[2].ranges[0][0]], 0xfc, 'first audio TOC byte');
  const h = r.streams[0].opus.head;
  eq([h.version, h.channels, h.preSkip, h.inputRate, h.gain, h.family], [1, 2, 356, 44100, 0, 0], 'OpusHead');
  eq(r.streams[0].opus.vendor, 'libopus 1.0.1-rc3', 'vendor');
  eq(r.streams[0].opus.comments.map(c => c.key.toUpperCase()),
    ['ENCODER', 'ARTIST', 'TITLE', 'ALBUM', 'DATE', 'COPYRIGHT', 'LICENSE', 'ORGANIZATION'], 'comments');
  eq(r.streams[0].opus.lastGranule, 10949476n, 'last granule');
});
