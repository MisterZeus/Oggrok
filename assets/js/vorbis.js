// Ogg Vorbis codec layer (D17): the identification, comment and setup headers
// (Vorbis I spec §4.2, §5), header placement (Vorbis I spec §A.2), and the
// packet type bit of audio packets. The setup header is shown as a byte range with
// its codebook count only, and audio packets stay opaque.
// Pure: no DOM.

import { fmtInt, hexN } from './bytes.js';
import { issue, addIssue, packetData, PacketMap, u32, i32, isNegativeGranule, granuleHex } from './packet.js';
import { parseComments } from './comments.js';

const SPEC_ID = 'Vorbis I spec §4.2.2';
const SPEC_HEADER = 'Vorbis I spec §4.2.1';
const SPEC_SETUP = 'Vorbis I spec §4.2.4';
const SPEC_CODEBOOK = 'Vorbis I spec §3.2.1';
const SPEC_AUDIO = 'Vorbis I spec §4.3.1';
const SPEC_OGG = 'Vorbis I spec §A.2';

const TYPE_NAME = { 1: 'ID header', 3: 'comment header', 5: 'setup header' };

/** Type byte and "vorbis" magic: the start of every header packet. */
function commonHeader(d, map, nodes) {
  const t = d[0];
  nodes.push(map.node('field', 'Packet type', 0, 1, {
    value: t, display: `${t} · ${TYPE_NAME[t] ?? 'unknown'}`,
    bits: [
      { name: 'type', msb: 7, lsb: 1, value: t >> 1, meaning: TYPE_NAME[t] ?? 'unknown' },
      { name: 'header', msb: 0, lsb: 0, value: t & 1, meaning: t & 1 ? 'header packet' : 'audio packet' },
    ],
  }));
  nodes.push(map.node('field', 'Magic', 1, 6, { value: 'vorbis', display: '"vorbis"' }));
}

const bitrate = v => (v > 0 ? `${fmtInt(v)} bit/s` : `${v} (not set)`);

/**
 * Parses the identification header. Returns { info, nodes, issues }, where info is
 * { version, channels, rate, bitrateMax, bitrateNominal, bitrateMin, blocksize0, blocksize1 }.
 */
export function parseVorbisId(d, map) {
  const nodes = [];
  const issues = [];
  const info = { version: 0, channels: 0, rate: 0, bitrateMax: 0, bitrateNominal: 0, bitrateMin: 0, blocksize0: 0, blocksize1: 0 };
  const err = (sev, msg, off, len = 1, spec = SPEC_ID) => issues.push(map.issue(sev, msg, spec, off, len));
  const field = (label, off, len, value, display, extra) => nodes.push(map.node('field', label, off, len, { value, display, ...extra }));
  commonHeader(d, map, nodes);
  if (d.length < 30) {
    err('error', `Identification header is ${d.length} bytes; it needs 30`, 0, d.length);
    if (d.length > 7) nodes.push(map.node('unparsed', 'Truncated header fields', 7, d.length - 7));
    return { info, nodes, issues };
  }
  info.version = u32(d, 7);
  field('Vorbis version', 7, 4, info.version, String(info.version));
  if (info.version !== 0) err('error', `Vorbis version is ${info.version}; it must be 0`, 7, 4);
  info.channels = d[11];
  field('Audio channels', 11, 1, info.channels, String(info.channels));
  if (!info.channels) err('error', 'Audio channel count is 0', 11);
  info.rate = u32(d, 12);
  field('Audio sample rate', 12, 4, info.rate, `${fmtInt(info.rate)} Hz`);
  if (!info.rate) err('error', 'Audio sample rate is 0', 12, 4);
  info.bitrateMax = i32(d, 16);
  info.bitrateNominal = i32(d, 20);
  info.bitrateMin = i32(d, 24);
  field('Bitrate maximum', 16, 4, info.bitrateMax, bitrate(info.bitrateMax));
  field('Bitrate nominal', 20, 4, info.bitrateNominal, bitrate(info.bitrateNominal));
  field('Bitrate minimum', 24, 4, info.bitrateMin, bitrate(info.bitrateMin));

  const bs = d[28];
  const e0 = bs & 15, e1 = bs >> 4;
  info.blocksize0 = 1 << e0;
  info.blocksize1 = 1 << e1;
  const okExp = e => e >= 6 && e <= 13;
  field('Block sizes', 28, 1, bs, `short ${fmtInt(info.blocksize0)}, long ${fmtInt(info.blocksize1)} samples`, {
    bits: [
      { name: 'blocksize_1', msb: 7, lsb: 4, value: e1, meaning: `2^${e1} = ${fmtInt(1 << e1)}${okExp(e1) ? '' : ' (must be 2^6 to 2^13)'}` },
      { name: 'blocksize_0', msb: 3, lsb: 0, value: e0, meaning: `2^${e0} = ${fmtInt(1 << e0)}${okExp(e0) ? '' : ' (must be 2^6 to 2^13)'}` },
    ],
  });
  if (!okExp(e0) || !okExp(e1)) err('error', `Block sizes must be 64 to 8192 (2^6 to 2^13), not ${fmtInt(1 << e0)} and ${fmtInt(1 << e1)}`, 28);
  else if (e0 > e1) err('error', `blocksize_0 (${fmtInt(1 << e0)}) is larger than blocksize_1 (${fmtInt(1 << e1)})`, 28);

  const fr = d[29];
  field('Framing bit', 29, 1, fr & 1, fr & 1 ? '1 (set)' : '0 (not set)', {
    bits: [
      { name: 'unused', msb: 7, lsb: 1, value: fr >> 1, meaning: 'not used' },
      { name: 'framing', msb: 0, lsb: 0, value: fr & 1, meaning: fr & 1 ? 'set, as required' : 'must be 1' },
    ],
  });
  if (!(fr & 1)) err('error', 'Framing bit is not set', 29);
  if (d.length > 30) {
    nodes.push(map.node('extra', `Extra data · ${fmtInt(d.length - 30)} B`, 30, d.length - 30));
    err('warning', `${fmtInt(d.length - 30)} unexpected byte(s) after the identification header`, 30, d.length - 30);
  }
  return { info, nodes, issues };
}

export function parseVorbisComment(d, map) {
  const nodes = [];
  commonHeader(d, map, nodes);
  const c = parseComments(d, 7, map, { framing: true });
  nodes.push(...c.nodes);
  const issues = [...c.issues];
  if (!c.truncated && c.end < d.length) {
    nodes.push(map.node('extra', `Extra data · ${fmtInt(d.length - c.end)} B`, c.end, d.length - c.end));
    issues.push(map.issue('info', `${fmtInt(d.length - c.end)} byte(s) after the framing bit`, 'Vorbis I spec §5.2.1', c.end, d.length - c.end));
  }
  return { vendor: c.vendor, comments: c.comments, nodes, issues };
}

/** Parses the start of the setup header: codebook count and the first codebook's sync pattern. */
export function parseVorbisSetup(d, map) {
  const nodes = [];
  const issues = [];
  commonHeader(d, map, nodes);
  const info = { codebooks: 0 };
  if (d.length < 11) {
    issues.push(map.issue('error', 'Setup header ends before its first codebook', SPEC_SETUP, 0, d.length));
    return { info, nodes, issues };
  }
  info.codebooks = d[7] + 1;
  nodes.push(map.node('field', 'Codebook count', 7, 1, { value: info.codebooks, display: `${info.codebooks} (stored as ${d[7]}, plus 1)` }));
  const sync = d[8] | d[9] << 8 | d[10] << 16;
  nodes.push(map.node('field', 'Codebook 0 sync pattern', 8, 3, {
    value: sync, display: `0x${hexN(sync, 6)}${sync === 0x564342 ? ' ("BCV")' : ' (should be 0x564342)'}`,
  }));
  if (sync !== 0x564342) issues.push(map.issue('error', `Codebook 0 sync pattern is 0x${hexN(sync, 6)}, not 0x564342`, SPEC_CODEBOOK, 8, 3));
  nodes.push(map.node('opaque', `Codebooks, time-domain transforms, floors, residues, mappings, modes (not decoded) · ${fmtInt(d.length - 8)} B`, 8, d.length - 8));
  return { info, nodes, issues };
}

/**
 * The block flag (0 short, 1 long) of each mode, or null if they cannot be found. The modes are
 * the setup header's last section (Vorbis I spec §4.2.4): a 6-bit count minus 1, then per mode a
 * block flag, 16-bit window type 0, 16-bit transform type 0 and 8-bit mapping, then the framing
 * bit. Everything before them is variable-length, so they are found from the end, as FFmpeg's
 * Vorbis parser does: from the framing bit, step back one 41-bit mode at a time while the mode
 * looks valid, and keep the largest count that the 6-bit field before the modes agrees with.
 */
export function vorbisModes(d) {
  const bit = b => (d[b >> 3] >> (b & 7)) & 1;
  const read = (at, n) => { let v = 0; for (let k = 0; k < n; k++) v |= bit(at + k) << k; return v; };
  let f = d.length * 8 - 1;                 // the framing bit: the packet's last set bit
  while (f >= 0 && !bit(f)) f--;
  let count = 0;
  for (let k = 1; k <= 64; k++) {
    const at = f - 41 * k;                  // where mode (count − k) would start
    if (at - 6 < 11 * 8) break;             // past the common header and codebook 0's start
    if (read(at + 1, 16) || read(at + 17, 16) || read(at + 33, 8) > 63) break;
    if (read(at - 6, 6) + 1 === k) count = k;
  }
  if (!count) return null;
  return Uint8Array.from({ length: count }, (_, j) => bit(f - 41 * (count - j)));
}

const NO_BLOCK = 255;   // in blockFlags: not an audio packet with a known mode

/**
 * Samples an audio packet adds (Vorbis I spec §4.3.8: half of each of the two overlapping
 * windows, so (previous block size + this block size) / 4; the first packet adds none),
 * or null if the modes are unknown.
 */
export function vorbisPacketSamples(bytes, s, p) {
  const v = s.vorbis;
  if (!v?.blockFlags) return null;
  const flag = v.blockFlags[p.index];
  if (flag === NO_BLOCK) return 0;
  let j = p.index - 1;
  while (j >= v.audioStart && v.blockFlags[j] === NO_BLOCK) j--;   // empty packets do not count
  if (j < v.audioStart) return 0;
  const size = f => (f ? v.id.blocksize1 : v.id.blocksize0);
  return (size(v.blockFlags[j]) + size(flag)) / 4;
}

// ---------------------------------------------------------------- stream analysis

const EXPECTED = ['Vorbis ID header', 'Vorbis comment header', 'Vorbis setup header'];

/**
 * Checks a Vorbis logical stream once, at parse time: the three header packets, their
 * placement on pages, and the packet type bit of audio packets. Sets `s.vorbis`.
 */
export function analyzeVorbis(bytes, s) {
  const pk = s.packets;
  const v = {
    id: null, vendor: null, comments: [], codebooks: 0, audioStart: 0, lastGranule: null,
    modes: null, blockFlags: null, pageSamples: null, startGranule: 0n,
  };
  s.vorbis = v;
  if (!pk.length) return;

  let i = 0;
  for (; i < 3 && i < pk.length; i++) {
    const p = pk[i];
    if (p.kind !== EXPECTED[i]) {
      s.issues.push(issue('error', `Packet ${i} should be the ${EXPECTED[i]}${p.kind ? `, not the ${p.kind}` : ''}`, SPEC_HEADER, p.ranges[0]?.[0] ?? p.firstPage.offset, 1));
      break;
    }
    const d = packetData(bytes, p), map = new PacketMap(p);
    const r = i === 0 ? parseVorbisId(d, map) : i === 1 ? parseVorbisComment(d, map) : parseVorbisSetup(d, map);
    for (const x of r.issues) addIssue(p, x);
    if (i === 0) v.id = r.info;
    if (i === 1) { v.vendor = r.vendor; v.comments = r.comments; }
    if (i === 2) { v.codebooks = r.info.codebooks; v.modes = vorbisModes(d); }
  }
  v.audioStart = i;
  if (pk.length >= 3 && i < 3) return;   // header order is broken: do not read the rest as audio

  const page0 = s.pages[0];
  if (pk[0].lastPage !== page0 || page0.packets.length !== 1 || pk[1]?.firstPage === page0) {
    page0.issues.push(issue('error', 'The identification header must be alone on the first page, and complete on it', SPEC_OGG, page0.offset, page0.length));
  }
  if (pk[1] && pk[1].firstPage.streamIndex !== 1) {
    addIssue(pk[1], issue('error', 'The comment header must begin on the second page of the stream', SPEC_OGG, pk[1].ranges[0]?.[0] ?? pk[1].firstPage.offset, 1, 'packet'));
  }
  if (pk[2]) {
    const lp = pk[2].lastPage;
    if (lp.packets.at(-1) !== pk[2] || pk[3]?.firstPage === lp) {
      lp.issues.push(issue('error', 'The setup header must finish its page: audio data must start on a fresh page', SPEC_OGG, lp.offset, lp.length));
    }
  }
  const headerEnd = pk[i - 1].lastPage.streamIndex;
  for (let k = 0; k <= headerEnd && k < s.pages.length; k++) {
    const p = s.pages[k];
    if (p.granule !== 0n && p.granule !== -1n) {
      p.issues.push(issue('warning', `Header page granule position should be 0, not ${p.granule}`, SPEC_OGG, p.offset + 6, 8, 'granule'));
    }
  }

  for (let k = i; k < pk.length; k++) {
    const p = pk[k];
    p.kind = null;
    if (p.length && (bytes[p.ranges[0][0]] & 1)) {
      addIssue(p, issue('error', 'Audio packet has its packet type bit set (1 = header); it must be 0', SPEC_AUDIO, p.ranges[0][0], 1));
    }
  }
  // Audio page granules are sample positions, which "must be positive" (D32).
  for (let k = headerEnd + 1; k < s.pages.length; k++) {
    const p = s.pages[k];
    if (isNegativeGranule(p.granule)) {
      p.issues.push(issue('warning', `Granule position ${p.granule} (stored as ${granuleHex(p.granule)}) is negative: a valid granule position is positive, and only -1 has a meaning (no packet completes on the page)`, SPEC_OGG, p.offset + 6, 8, 'granule'));
    }
  }
  if (i === 3 && pk.length === 3 && pk[2].complete) {
    const last = s.pages.at(-1);
    s.issues.push(issue('warning', 'No audio data: the stream ends after its headers', SPEC_OGG, last.offset, last.length));
  }
  for (let k = s.pages.length - 1; k >= 0; k--) {
    const g = s.pages[k].granule;
    if (g !== -1n && !isNegativeGranule(g)) { v.lastGranule = g; break; }
  }
  if (i === 3 && v.id?.blocksize0 && v.modes) blockSizes(bytes, s, v, headerEnd + 1);
}

/**
 * Reads each audio packet's mode, and from it the samples that complete on each page. The
 * first page with a granule then gives the stream's start: a granule above the samples that
 * complete up to it means the start was cropped or a live stream was joined (Vorbis I spec
 * §A.2), and times count from there, as for FLAC and Speex.
 */
function blockSizes(bytes, s, v, firstAudioPage) {
  const pk = s.packets, modes = v.modes;
  const modeBits = 32 - Math.clz32(modes.length - 1);   // ilog(mode count − 1), §4.3.1
  const flags = new Uint8Array(pk.length).fill(NO_BLOCK);
  for (let k = v.audioStart; k < pk.length; k++) {
    const p = pk[k];
    if (!p.complete || !p.length) continue;
    const b = bytes[p.ranges[0][0]];
    if (b & 1) continue;                                  // header bit: flagged above
    const mode = (b >> 1) & ((1 << modeBits) - 1);
    if (mode < modes.length) flags[k] = modes[mode];
    else {
      // §4.3.1 reads ilog(mode count − 1) bits, which can name a mode past the last one.
      // Such a packet cannot be decoded: libvorbis rejects it, so it adds no samples.
      addIssue(p, issue('warning', `Mode number ${mode}, but the setup header defines ${modes.length} mode${modes.length === 1 ? '' : 's'} (0 to ${modes.length - 1}): the packet cannot be decoded`, 'Vorbis I spec §4.3.1', p.ranges[0][0], 1));
    }
  }
  v.blockFlags = flags;
  const pageSamples = new Float64Array(s.pages.length);
  for (let k = v.audioStart; k < pk.length; k++) pageSamples[pk[k].lastPage.streamIndex] += vorbisPacketSamples(bytes, s, pk[k]);
  v.pageSamples = pageSamples;

  let total = 0;
  for (let k = firstAudioPage; k < s.pages.length; k++) {
    const pg = s.pages[k];
    total += pageSamples[k];
    if (!pg.completesPacket || pg.granule === -1n) continue;
    if (isNegativeGranule(pg.granule)) break;
    if (pg.granule > BigInt(total)) {
      v.startGranule = pg.granule - BigInt(total);
      pg.issues.push(issue('info', `Stream starts at sample ${v.startGranule} (granule ${pg.granule} minus the ${total} samples that complete up to this page): the start was cropped, or a live stream was joined`, SPEC_OGG, pg.offset + 6, 8, 'granule'));
    }
    break;
  }
}

/** Duration in seconds of a Vorbis stream: (last granule position − start) / sample rate. */
export function vorbisDuration(s) {
  const v = s.vorbis;
  if (!v?.id?.rate || v.lastGranule === null) return null;
  return Math.max(0, Number(v.lastGranule - v.startGranule)) / v.id.rate;
}

export function vorbisPacketChildren(bytes, s, p) {
  if (p.length === 0) return [];
  const d = packetData(bytes, p);
  const map = new PacketMap(p);
  if (p.kind === EXPECTED[0]) return parseVorbisId(d, map).nodes;
  if (p.kind === EXPECTED[1]) return parseVorbisComment(d, map).nodes;
  if (p.kind === EXPECTED[2]) return parseVorbisSetup(d, map).nodes;
  if (p.index < (s.vorbis?.audioStart ?? 0)) return [];
  const b = d[0];
  return [
    map.node('field', 'Packet type bit', 0, 1, {
      value: b & 1, display: b & 1 ? '1 · header (wrong for an audio packet)' : '0 · audio',
      bits: [
        { name: 'mode and data', msb: 7, lsb: 1, value: b >> 1, meaning: 'mode number and audio data (needs the setup header to decode)' },
        { name: 'type', msb: 0, lsb: 0, value: b & 1, meaning: b & 1 ? 'header packet' : 'audio packet' },
      ],
    }),
    map.node('opaque', `Audio data (not decoded) · ${fmtInt(p.length)} B`, 0, p.length),
  ];
}

export function vorbisPacketSummary() { return ''; }

export function vorbisStreamSummary(s) {
  const id = s.vorbis?.id;
  if (!id) return '';
  const dur = vorbisDuration(s);
  return `${id.channels} ch · ${fmtInt(id.rate)} Hz${dur !== null ? ` · ${dur.toFixed(3)} s` : ''}`;
}
