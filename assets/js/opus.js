// Ogg Opus codec layer: OpusHead and OpusTags (RFC 7845 §5, RFC 8486), the TOC
// and frame structure of audio packets (RFC 6716 §3, Appendix B), header
// placement and granule position checks (RFC 7845 §3, §4).
// Pure: no DOM. analyzeOpus() runs once per stream at parse time and records
// issues; the node builders run lazily when a packet is expanded or looked up.

import { addChild } from './node.js';
import { fmtInt, hexN } from './bytes.js';
import { issue, addIssue, packetData, PacketMap, u16, i16, u32, FLAG_EOS, isNegativeGranule, granuleHex } from './packet.js';
import { parseComments } from './comments.js';

const SPEC_PACKET = 'RFC 6716 §3';
const SPEC_TOC = 'RFC 6716 §3.1';
const SPEC_MALFORMED = 'RFC 6716 §3.4';
const SPEC_SELF_DELIMITED = 'RFC 6716 Appendix B';
const SPEC_LAYOUT = 'RFC 7845 §3';
const SPEC_GRANULE = 'RFC 7845 §4';
const SPEC_END_TRIM = 'RFC 7845 §4.4';
const SPEC_INITIAL = 'RFC 7845 §4.5';
const SPEC_HEAD = 'RFC 7845 §5.1';
const SPEC_MAPPING = 'RFC 7845 §5.1.1';
const SPEC_AMBISONICS = 'RFC 8486 §3';
const SPEC_TAGS = 'RFC 7845 §5.2';

const MAX_FRAME_BYTES = 1275;
const MAX_PACKET_SAMPLES = 5760;   // 120 ms at 48 kHz
const OPUS_RATE = 48000;

// ---------------------------------------------------------------- TOC (RFC 6716 §3.1)

const BANDWIDTH = {
  NB: 'narrowband (4 kHz)', MB: 'medium-band (6 kHz)', WB: 'wideband (8 kHz)',
  SWB: 'super-wideband (12 kHz)', FB: 'fullband (20 kHz)',
};
export const BANDWIDTH_NAME = BANDWIDTH;
const BW_SHORT = { NB: 'narrowband', MB: 'medium-band', WB: 'wideband', SWB: 'super-wideband', FB: 'fullband' };

/** Mode, bandwidth and frame size (in 48 kHz samples) of a TOC configuration number 0–31. */
export function tocConfig(config) {
  let mode, bw, sizes;
  if (config < 12) { mode = 'SILK'; bw = ['NB', 'MB', 'WB'][config >> 2]; sizes = [480, 960, 1920, 2880]; }
  else if (config < 16) { mode = 'Hybrid'; bw = config < 14 ? 'SWB' : 'FB'; sizes = [480, 960]; }
  else { mode = 'CELT'; bw = ['NB', 'WB', 'SWB', 'FB'][(config - 16) >> 2]; sizes = [120, 240, 480, 960]; }
  const frameSamples = sizes[mode === 'Hybrid' ? config & 1 : config & 3];
  return { mode, bandwidth: bw, frameSamples };
}

const ms = samples => `${samples / 48} ms`;

const CODE_MEANING = [
  '1 frame', '2 frames of equal size', '2 frames of different sizes', 'an arbitrary number of frames',
];

// ---------------------------------------------------------------- packet structure (RFC 6716 §3.2)

/**
 * Parses one Opus packet in `d` from `start` to `end`. With `selfDelimited`, it uses the framing
 * of RFC 6716 Appendix B and may end before `end`. Never throws.
 * Returns { start, end, toc, config, stereo, code, frameSamples, count, vbr, padded, countOff,
 *   lengths: [{off, len, value, label}], padLength: {off, len, value} | null, frames: [{off, len}],
 *   padding: {off, len} | null, samples, error: {rule, message, off, len} | null }.
 * After an error, `end` is where parsing stopped and the fields read so far are kept.
 */
export function parseOpusPacket(d, start, end, selfDelimited = false) {
  const r = {
    start, end, toc: 0, config: 0, stereo: false, code: 0, frameSamples: 0, count: 0, vbr: false, padded: false,
    countOff: -1, lengths: [], padLength: null, frames: [], padding: null, samples: 0, error: null,
  };
  const fail = (rule, message, off, len = 1) => { r.error = { rule, message, off, len }; return r; };
  if (end - start < 1) return fail('R1', 'Opus packet is empty: packets are at least one byte', start, 0);

  const toc = d[start];
  r.toc = toc;
  r.config = toc >> 3;
  r.stereo = !!(toc & 4);
  r.code = toc & 3;
  r.frameSamples = tocConfig(r.config).frameSamples;
  let p = start + 1;

  // One frame length, coded in 1 or 2 bytes (§3.2.1).
  const readLength = (label, rule) => {
    if (p >= end) { fail(rule, `Packet ends before the ${label}`, Math.max(start, end - 1)); return null; }
    const b = d[p];
    if (b < 252) { r.lengths.push({ off: p, len: 1, value: b, label }); p += 1; return b; }
    if (p + 1 >= end) { fail(rule, `Packet ends inside the 2-byte ${label}`, p); return null; }
    const v = b + 4 * d[p + 1];
    r.lengths.push({ off: p, len: 2, value: v, label });
    p += 2;
    return v;
  };

  let sizes;
  let padTotal = 0;
  if (r.code === 0) {
    r.count = 1;
  } else if (r.code === 1) {
    r.count = 2;
    if (!selfDelimited && (end - p) % 2) return fail('R3', `Code 1 packet has an even length (${fmtInt(end - start)} bytes): its two frames cannot be the same size`, start, end - start);
  } else if (r.code === 2) {
    r.count = 2;
    const n1 = readLength('first frame length', 'R4');
    if (n1 === null) return r;
    sizes = [n1];
  } else {
    if (p >= end) return fail('R6', 'Code 3 packet has no frame count byte: code 3 packets are at least 2 bytes', start);
    const ch = d[p];
    r.countOff = p;
    r.vbr = !!(ch & 0x80);
    r.padded = !!(ch & 0x40);
    r.count = ch & 0x3f;
    p += 1;
    if (r.count === 0) return fail('R5', 'Code 3 packet has a frame count of 0', r.countOff);
    if (r.count * r.frameSamples > MAX_PACKET_SAMPLES) {
      return fail('R5', `Code 3 packet holds ${r.count} × ${ms(r.frameSamples)} = ${ms(r.count * r.frameSamples)} of audio; the limit is 120 ms`, r.countOff);
    }
    if (r.padded) {
      const padStart = p;
      for (;;) {
        if (p >= end) return fail(r.vbr ? 'R7' : 'R6', 'Packet ends inside the padding length', Math.max(start, end - 1));
        const b = d[p++];
        padTotal += b === 255 ? 254 : b;
        if (b !== 255) break;
      }
      r.padLength = { off: padStart, len: p - padStart, value: padTotal };
    }
    if (r.vbr) {
      sizes = [];
      for (let i = 0; i < r.count - 1; i++) {
        const n = readLength(`frame ${i} length`, 'R7');
        if (n === null) return r;
        sizes.push(n);
      }
    }
  }

  if (selfDelimited) {
    const n = readLength('self-delimiting frame length', 'R7');
    if (n === null) return r;
    if (r.code === 0) sizes = [n];
    else if (r.code === 1 || (r.code === 3 && !r.vbr)) sizes = Array(r.count).fill(n);
    else sizes.push(n);   // code 2 and VBR code 3: the length of the last frame
    const need = sizes.reduce((a, b) => a + b, 0) + padTotal;
    if (need > end - p) {
      return fail(r.code === 3 ? (r.vbr ? 'R7' : 'R6') : 'R4', `Frames and padding need ${fmtInt(need)} bytes, but only ${fmtInt(end - p)} are left`, start, end - start);
    }
    r.end = end = p + need;
  } else {
    const rem = end - p - padTotal;
    if (rem < 0) return fail(r.vbr ? 'R7' : 'R6', `Padding (${fmtInt(padTotal)} bytes) is longer than the rest of the packet (${fmtInt(end - p)} bytes)`, r.padLength.off, r.padLength.len);
    if (r.code === 0) sizes = [rem];
    else if (r.code === 1) sizes = [rem / 2, rem / 2];
    else if (r.code === 2) {
      if (sizes[0] > rem) return fail('R4', `First frame length (${fmtInt(sizes[0])}) is longer than the rest of the packet (${fmtInt(rem)} bytes)`, r.lengths[0].off, r.lengths[0].len);
      sizes.push(rem - sizes[0]);
    } else if (!r.vbr) {
      if (rem % r.count) return fail('R6', `CBR code 3 packet: ${fmtInt(rem)} bytes of frame data do not divide into ${r.count} equal frames`, start, end - start);
      sizes = Array(r.count).fill(rem / r.count);
    } else {
      const used = sizes.reduce((a, b) => a + b, 0);
      if (used > rem) return fail('R7', `VBR code 3 packet: the first ${r.count - 1} frames need ${fmtInt(used)} bytes, but only ${fmtInt(rem)} are left`, start, end - start);
      sizes.push(rem - used);
    }
  }

  for (const len of sizes) { r.frames.push({ off: p, len }); p += len; }
  if (padTotal) r.padding = { off: p, len: padTotal };
  const big = r.frames.findIndex(f => f.len > MAX_FRAME_BYTES);
  if (big >= 0) return fail('R2', `Frame ${big} is ${fmtInt(r.frames[big].len)} bytes; the limit is ${MAX_FRAME_BYTES}`, r.frames[big].off, r.frames[big].len);
  r.samples = r.count * r.frameSamples;
  return r;
}

/**
 * Parses an Ogg Opus audio packet holding `streams` Opus packets: the first streams − 1 use
 * self-delimiting framing, the last the normal framing (RFC 7845 §3).
 * Returns { parts: [parseOpusPacket result], samples, error: {rule, message, off, len, spec} | null }.
 */
export function parseAudioPacket(d, streams = 1) {
  const parts = [];
  let pos = 0;
  for (let i = 0; i < streams; i++) {
    const last = i === streams - 1;
    const r = parseOpusPacket(d, pos, d.length, !last);
    parts.push(r);
    if (r.error) {
      const spec = !last && r.error.rule !== 'R1' ? SPEC_SELF_DELIMITED : SPEC_MALFORMED;
      const where = streams > 1 ? `Opus stream ${i}: ` : '';
      return { parts, samples: 0, error: { ...r.error, message: `${where}${r.error.message} [${r.error.rule}]`, spec } };
    }
    if (i > 0 && r.samples !== parts[0].samples) {
      return { parts, samples: 0, error: { rule: '', message: `Opus stream ${i} lasts ${ms(r.samples)}, but stream 0 lasts ${ms(parts[0].samples)}: all must be equal`, off: r.start, len: 1, spec: SPEC_LAYOUT } };
    }
    pos = r.end;
  }
  return { parts, samples: parts[0].samples, error: null };
}

/** A short description of an audio packet, for its tree label. */
function audioSummary(res) {
  const r = res.parts[0];
  if (!r || (res.error && r.frames.length === 0 && res.parts.length === 1)) return res.error ? 'malformed' : '';
  const c = tocConfig(r.config);
  const frames = r.count > 1 ? ` × ${r.count}` : '';
  return `${c.mode} ${BW_SHORT[c.bandwidth]} ${ms(c.frameSamples)}${frames}${r.stereo ? ' stereo' : ' mono'}${res.error ? ' · malformed' : ''}`;
}

// ---------------------------------------------------------------- OpusHead (RFC 7845 §5.1)

const AMBISONIC_CHANNELS = new Set();
for (let n = 0; n <= 14; n++) { AMBISONIC_CHANNELS.add((n + 1) ** 2); AMBISONIC_CHANNELS.add((n + 1) ** 2 + 2); }

/** Speaker positions for mapping family 1, by channel count (Vorbis channel order). */
const VORBIS_ORDER = [
  null,
  ['mono'],
  ['left', 'right'],
  ['left', 'center', 'right'],
  ['front left', 'front right', 'rear left', 'rear right'],
  ['front left', 'front center', 'front right', 'rear left', 'rear right'],
  ['front left', 'front center', 'front right', 'rear left', 'rear right', 'LFE'],
  ['front left', 'front center', 'front right', 'side left', 'side right', 'rear center', 'LFE'],
  ['front left', 'front center', 'front right', 'side left', 'side right', 'rear left', 'rear right', 'LFE'],
];

const FAMILY_NAME = {
  0: 'RTP mapping (mono or stereo)',
  1: 'Vorbis channel order (1–8 channels)',
  2: 'Ambisonics, ACN order',
  3: 'Ambisonics with a demixing matrix',
  255: 'unidentified channels',
};

function outputChannelName(family, channels, i) {
  if (family === 1) return VORBIS_ORDER[channels]?.[i] ?? `channel ${i}`;
  if (family === 2 || family === 3) {
    const ambi = channels - (AMBISONIC_CHANNELS.has(channels) && Math.sqrt(channels) % 1 ? 2 : 0);
    if (i >= ambi) return i === ambi ? 'non-diegetic left' : 'non-diegetic right';
    const n = Math.floor(Math.sqrt(i));
    return `ACN ${i} (order ${n}, degree ${i - n * (n + 1)})`;
  }
  return `channel ${i}`;
}

function mappingIndexMeaning(index, n, m) {
  if (index === 255) return 'silence';
  if (index < 2 * m) return `stream ${index >> 1} (coupled), ${index & 1 ? 'right' : 'left'}`;
  if (index < n + m) return `stream ${index - m} (mono)`;
  return `invalid: must be below ${n + m} or 255`;
}

const gainDb = q => `${(q / 256).toFixed(2)} dB`;

/**
 * Parses an OpusHead packet. Returns { info, nodes, issues }. `info` holds the decoded fields
 * ({ version, channels, preSkip, inputRate, gain, family, streams, coupled, mapping }), with
 * defaults for anything that could not be read.
 */
export function parseOpusHead(d, map) {
  const nodes = [];
  const issues = [];
  const info = { version: 0, channels: 0, preSkip: 0, inputRate: 0, gain: 0, family: 0, streams: 1, coupled: 0, mapping: [] };
  const err = (sev, msg, off, len = 1, spec = SPEC_HEAD) => issues.push(map.issue(sev, msg, spec, off, len));
  const field = (parent, label, off, len, value, display, extra) => {
    const n = map.node('field', label, off, len, { value, display, ...extra });
    if (parent) addChild(parent, n); else nodes.push(n);
    return n;
  };

  field(null, 'Magic signature', 0, 8, 'OpusHead', '"OpusHead"');
  if (d.length < 19) {
    err('error', `OpusHead is ${d.length} bytes; it needs at least 19`, 0, d.length);
    if (d.length > 8) nodes.push(map.node('unparsed', 'Truncated header fields', 8, d.length - 8));
    return { info, nodes, issues };
  }

  const version = d[8];
  info.version = version;
  field(null, 'Version', 8, 1, version, `${version} (major ${version >> 4}, minor ${version & 15})`, {
    bits: [
      { name: 'major', msb: 7, lsb: 4, value: version >> 4, meaning: version >> 4 ? 'incompatible version' : 'compatible (0)' },
      { name: 'minor', msb: 3, lsb: 0, value: version & 15, meaning: (version & 15) === 1 ? 'this specification (1)' : 'other minor version' },
    ],
  });
  if (version >= 16) err('error', `Version ${version} has major version ${version >> 4}: incompatible with this specification`, 8);
  else if (version === 0) err('warning', 'Version is 0; it must be 1', 8);
  else if (version > 1) err('info', `Version ${version}: a later minor version, which may add fields`, 8);

  const channels = d[9];
  info.channels = channels;
  field(null, 'Output channel count', 9, 1, channels, String(channels));
  if (channels === 0) err('error', 'Output channel count is 0', 9);

  info.preSkip = u16(d, 10);
  field(null, 'Pre-skip', 10, 2, info.preSkip, `${fmtInt(info.preSkip)} samples (${(info.preSkip / 48).toFixed(2)} ms at 48 kHz)`);

  info.inputRate = u32(d, 12);
  field(null, 'Input sample rate', 12, 4, info.inputRate, info.inputRate ? `${fmtInt(info.inputRate)} Hz (informational; decoding is at 48 kHz)` : '0 (unspecified)');

  info.gain = i16(d, 16);
  field(null, 'Output gain', 16, 2, info.gain, `${info.gain} (Q7.8) = ${gainDb(info.gain)}`);

  const family = d[18];
  info.family = family;
  field(null, 'Channel mapping family', 18, 1, family, `${family} · ${FAMILY_NAME[family] ?? 'reserved, treated as unidentified'}`);

  let end = 19;
  if (family === 0) {
    if (channels > 2) err('error', `Mapping family 0 allows 1 or 2 channels, not ${channels}`, 9, 1, SPEC_MAPPING);
    info.streams = 1;
    info.coupled = channels === 2 ? 1 : 0;
  } else {
    if (family === 1 && (channels < 1 || channels > 8)) err('error', `Mapping family 1 allows 1 to 8 channels, not ${channels}`, 9, 1, SPEC_MAPPING);
    if ((family === 2 || family === 3) && !AMBISONIC_CHANNELS.has(channels)) {
      err('error', `Mapping family ${family} allows (1 + n)² + 2j channels (1, 3, 4, 6, 9, 11, 16, …), not ${channels}`, 9, 1, SPEC_AMBISONICS);
    }
    if (family > 3 && family < 255) err('info', `Mapping family ${family} is reserved: its channels are unidentified`, 18, 1, SPEC_MAPPING);

    const table = map.node('mappingTable', 'Channel mapping table', 19, 0);
    nodes.push(table);
    if (d.length < 21) {
      err('error', 'OpusHead ends before the channel mapping table', 19, Math.max(1, d.length - 19), SPEC_MAPPING);
      return { info, nodes, issues };
    }
    const n = d[19], m = d[20];
    info.streams = n;
    info.coupled = m;
    field(table, 'Stream count', 19, 1, n, String(n));
    field(table, 'Coupled stream count', 20, 1, m, String(m));
    if (n === 0) err('error', 'Stream count is 0', 19, 1, SPEC_MAPPING);
    if (m > n) err('error', `Coupled stream count (${m}) is larger than the stream count (${n})`, 20, 1, SPEC_MAPPING);
    if (n + m > 255) err('error', `Streams plus coupled streams (${n + m}) is more than 255`, 19, 2, SPEC_MAPPING);
    const k = n + m;
    if (family === 3) {
      const size = 2 * k * channels;
      if (21 + size > d.length) {
        err('error', `Demixing matrix needs ${fmtInt(size)} bytes, but only ${fmtInt(d.length - 21)} are left`, 21, Math.max(1, d.length - 21), SPEC_AMBISONICS);
        end = d.length;
      } else {
        const mx = map.node('demixing', `Demixing matrix · ${channels} × ${k}`, 21, size);
        addChild(table, mx);
        for (let col = 0; col < k; col++) {
          const off = 21 + 2 * channels * col;
          const vals = Array.from({ length: channels }, (_, row) => (i16(d, off + 2 * row) / 32768).toFixed(4));
          field(mx, `Decoded channel ${col}`, off, 2 * channels, vals, vals.join(', '));
        }
        end = 21 + size;
      }
    } else {
      if (21 + channels > d.length) {
        err('error', `Channel mapping needs ${channels} bytes, but only ${d.length - 21} are left`, 21, Math.max(1, d.length - 21), SPEC_MAPPING);
        end = d.length;
      } else {
        const cm = map.node('channelMapping', `Channel mapping · ${channels} bytes`, 21, channels);
        addChild(table, cm);
        for (let i = 0; i < channels; i++) {
          const idx = d[21 + i];
          info.mapping.push(idx);
          field(cm, `Output ${i}: ${outputChannelName(family, channels, i)}`, 21 + i, 1, idx, `${idx} · ${mappingIndexMeaning(idx, n, m)}`);
          if (idx !== 255 && idx >= k) err('error', `Channel mapping index ${idx} must be below ${k} or be 255`, 21 + i, 1, SPEC_MAPPING);
        }
        end = 21 + channels;
      }
    }
    table.ranges = map.ranges(19, end - 19);
  }
  if (end < d.length) {
    nodes.push(map.node('extra', `Extra data · ${fmtInt(d.length - end)} B`, end, d.length - end));
    if (version <= 1) err('warning', `${fmtInt(d.length - end)} unexpected byte(s) after the header fields`, end, d.length - end);
  }
  return { info, nodes, issues };
}

// ---------------------------------------------------------------- OpusTags (RFC 7845 §5.2)

export function parseOpusTags(d, map) {
  const nodes = [map.node('field', 'Magic signature', 0, 8, { value: 'OpusTags', display: '"OpusTags"' })];
  const c = parseComments(d, 8, map, { opus: true });
  nodes.push(...c.nodes);
  const issues = [...c.issues];
  if (!c.truncated && c.end < d.length) {
    const keep = d[c.end] & 1;
    nodes.push(map.node('extra', `${keep ? 'Binary data (to preserve)' : 'Padding'} · ${fmtInt(d.length - c.end)} B`, c.end, d.length - c.end, {
      display: keep ? 'first byte has bit 0 set: editors should keep this data' : 'first byte has bit 0 clear: may be discarded',
    }));
  }
  if (d.length > 125829120) issues.push(map.issue('warning', 'Comment header is larger than 120 MB', SPEC_TAGS, 0, 8));
  return { vendor: c.vendor, comments: c.comments, nodes, issues };
}

// ---------------------------------------------------------------- stream analysis

/**
 * Checks an Opus logical stream once, at parse time: decodes the headers, validates every
 * audio packet, and checks header placement and granule positions. Records issues on the
 * stream, its pages and its packets, and sets `s.opus`.
 */
export function analyzeOpus(bytes, s) {
  const pk = s.packets;
  // `mix` counts audio packets by the TOC of their first Opus packet (for the summary);
  // `pageSamples` holds, per page of the stream, the samples of the audio packets that complete on it.
  const opus = {
    head: null, vendor: null, comments: [], samples: 0, audioStart: 1, lastGranule: null,
    startGranule: 0n,   // PCM position of the first audio sample: non-zero for a cropped start (D36)
    mix: { mode: {}, bandwidth: {}, frameSamples: {}, channels: { mono: 0, stereo: 0 }, packets: 0 },
    pageSamples: null,
  };
  s.opus = opus;
  if (!pk.length) return;

  // Identification header
  const head = pk[0];
  if (head.kind === 'OpusHead') {
    const r = parseOpusHead(packetData(bytes, head), new PacketMap(head));
    opus.head = r.info;
    for (const i of r.issues) addIssue(head, i);
  } else {
    s.issues.push(issue('error', 'The first packet is not an OpusHead', SPEC_LAYOUT, head.firstPage.offset, 1));
  }
  const page0 = s.pages[0];
  if (head.firstPage !== page0 || head.lastPage !== page0 || page0.packets.length !== 1 || (s.packets[1]?.firstPage === page0)) {
    page0.issues.push(issue('error', 'OpusHead must be alone on the first page, and complete on it', SPEC_LAYOUT, page0.offset, page0.length));
  }

  // Comment header
  const tags = pk[1];
  if (tags?.kind === 'OpusTags') {
    opus.audioStart = 2;
    const r = parseOpusTags(packetData(bytes, tags), new PacketMap(tags));
    opus.vendor = r.vendor;
    opus.comments = r.comments;
    for (const i of r.issues) addIssue(tags, i);
    if (tags.firstPage.streamIndex !== 1) {
      addIssue(tags, issue('error', 'OpusTags must begin on the second page of the stream', SPEC_LAYOUT, tags.ranges[0]?.[0] ?? tags.firstPage.offset, 1, 'packet'));
    }
    const lastPage = tags.lastPage;
    if (lastPage.packets.at(-1) !== tags || pk[2]?.firstPage === lastPage) {
      lastPage.issues.push(issue('error', 'OpusTags must finish its page: audio data must start on a fresh page', SPEC_LAYOUT, lastPage.offset, lastPage.length));
    }
  } else if (tags) {
    s.issues.push(issue('error', 'The second packet is not an OpusTags comment header', SPEC_LAYOUT, tags.ranges[0]?.[0] ?? tags.firstPage.offset, 1));
  }

  // Header pages have granule position 0.
  const headerEnd = pk[opus.audioStart - 1].lastPage.streamIndex;
  for (const p of [head.lastPage, opus.audioStart === 2 ? tags.lastPage : null]) {
    if (p && p.granule !== 0n && p.granule !== -1n) {
      p.issues.push(issue('error', `Header page granule position must be 0, not ${p.granule}`, SPEC_GRANULE, p.offset + 6, 8, 'granule'));
    }
  }

  // A stream that ends after its headers has nothing to play (D32).
  if (opus.audioStart === 2 && pk.length === 2 && tags.complete) {
    const last = s.pages.at(-1);
    s.issues.push(issue('warning', 'No audio data: the stream ends after its headers', SPEC_LAYOUT, last.offset, last.length));
  }

  // Audio packets: validate, and add up the samples that complete on each page.
  const n = s.pages.length;
  const pageSamples = new Float64Array(n);
  opus.pageSamples = pageSamples;
  const lastSamples = new Float64Array(n);
  const unknown = new Uint8Array(n);
  const streams = opus.head && opus.head.streams > 0 ? opus.head.streams : 1;
  for (let i = opus.audioStart; i < pk.length; i++) {
    const p = pk[i];
    p.kind = null;
    const at = p.lastPage.streamIndex;
    if (!p.complete) { unknown[at] = 1; continue; }
    const res = parseAudioPacket(packetData(bytes, p), streams);
    if (res.error) {
      const e = res.error;
      const map = new PacketMap(p);
      addIssue(p, p.length === 0
        ? issue('error', 'Audio packet is empty (0 bytes), so it is malformed', SPEC_LAYOUT, p.lastPage.offset, 1)
        : map.issue('error', e.message, e.spec, e.off, e.len || 1));
      unknown[at] = 1;
      continue;
    }
    pageSamples[at] += res.samples;
    lastSamples[at] = res.samples;
    opus.samples += res.samples;
    countMix(opus.mix, res.parts[0]);
  }

  // Granule positions (RFC 7845 §4, §4.4, §4.5).
  let prev = null;
  let first = true;
  let broken = false;
  for (let i = headerEnd + 1; i < n; i++) {
    const pg = s.pages[i];
    if (pg.sequence !== ((s.pages[i - 1].sequence + 1) >>> 0)) broken = true;
    if (!pg.completesPacket || pg.granule === -1n) continue;
    const g = pg.granule;
    const field = (sev, msg, spec) => pg.issues.push(issue(sev, msg, spec, pg.offset + 6, 8, 'granule'));
    if (isNegativeGranule(g)) {
      // Not a usable position: no continuity check against it, and it is not the stream's end (D32).
      field('error', `Granule position ${g} (stored as ${granuleHex(g)}) is negative: granule positions are non-negative, and only -1 has a meaning (no packet completes on the page)`, SPEC_INITIAL);
      broken = true;
      continue;
    }
    opus.lastGranule = g;
    const eos = pg.flags & FLAG_EOS;
    if (unknown[i] || broken) { prev = g; first = false; broken = false; continue; }
    const samples = BigInt(pageSamples[i]);
    if (first) {
      if (g > samples) opus.startGranule = g - samples;
      if (!eos && g < samples) {
        field('error', `First audio page: granule position ${g} is smaller than the ${samples} samples that complete on it`, SPEC_INITIAL);
      } else if (eos && g < BigInt(opus.head?.preSkip ?? 0)) {
        field('error', `Only audio page: granule position ${g} is smaller than the pre-skip (${opus.head.preSkip})`, SPEC_INITIAL);
      } else if (g > samples) {
        field('info', `Stream starts at PCM position ${g - samples} (granule ${g} minus the ${samples} samples on this page): the start was cropped, or a live stream was joined`, SPEC_INITIAL);
      }
    } else {
      const expected = prev + samples;
      if (eos && g < expected) {
        const trimmed = expected - g;
        field('info', `End trimming: the last ${trimmed} decoded samples are discarded (${(Number(trimmed) / 48).toFixed(2)} ms)`, SPEC_END_TRIM);
        if (trimmed > BigInt(lastSamples[i])) {
          field('warning', `End trimming discards ${trimmed} samples, more than the last packet holds (${lastSamples[i]})`, SPEC_END_TRIM);
        }
      } else if (g !== expected) {
        field('error', `Granule position ${g} should be ${expected}: the previous granule (${prev}) plus the ${samples} samples that complete on this page`, SPEC_GRANULE);
      }
    }
    prev = g;
    first = false;
  }
  if (opus.lastGranule !== null && opus.head && opus.lastGranule < BigInt(opus.head.preSkip)) {
    const last = s.pages.at(-1);
    s.issues.push(issue('warning', `Final granule position ${opus.lastGranule} is smaller than the pre-skip (${opus.head.preSkip}): the stream has no playable samples`, SPEC_INITIAL, last.offset + 6, 8));
  }
}

const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };

function countMix(mix, r) {
  const c = tocConfig(r.config);
  bump(mix.mode, c.mode);
  bump(mix.bandwidth, c.bandwidth);
  bump(mix.frameSamples, c.frameSamples);
  mix.channels[r.stereo ? 'stereo' : 'mono']++;
  mix.packets++;
}

/** Samples in an audio packet (0 if it is a header, incomplete or malformed). */
export function opusPacketSamples(bytes, s, p) {
  if (p.index < (s.opus?.audioStart ?? 1) || !p.complete || p.length === 0) return 0;
  const res = parseAudioPacket(packetData(bytes, p), s.opus?.head?.streams || 1);
  return res.error ? 0 : res.samples;
}

/**
 * Duration in seconds of an Opus stream: (last granule − start position − pre-skip) / 48000.
 * The start position is non-zero when the first audio page's granule exceeds its samples
 * (a cropped start, RFC 7845 §4.5), e.g. chained links whose granules carry on (D36).
 */
export function opusDuration(s) {
  const o = s.opus;
  if (!o || o.lastGranule === null) return null;
  return Math.max(0, Number(o.lastGranule - o.startGranule) - (o.head?.preSkip ?? 0)) / OPUS_RATE;
}

// ---------------------------------------------------------------- nodes (built lazily)

function tocNode(d, map, r) {
  const c = tocConfig(r.config);
  return map.node('toc', 'TOC byte', r.start, 1, {
    value: r.toc,
    display: `0x${hexN(r.toc, 2)} · config ${r.config} (${c.mode}, ${BANDWIDTH[c.bandwidth]}, ${ms(c.frameSamples)}), ${r.stereo ? 'stereo' : 'mono'}, code ${r.code}`,
    bits: [
      { name: 'config', msb: 7, lsb: 3, value: r.config, meaning: `${c.mode}, ${BANDWIDTH[c.bandwidth]}, ${ms(c.frameSamples)} frames` },
      { name: 's', msb: 2, lsb: 2, value: r.stereo ? 1 : 0, meaning: r.stereo ? 'stereo' : 'mono' },
      { name: 'c', msb: 1, lsb: 0, value: r.code, meaning: `code ${r.code}: ${CODE_MEANING[r.code]}` },
    ],
  });
}

function opusPacketNodes(d, map, r) {
  const out = [tocNode(d, map, r)];
  if (r.countOff >= 0) {
    const ch = d[r.countOff];
    out.push(map.node('field', 'Frame count byte', r.countOff, 1, {
      value: ch,
      display: `0x${hexN(ch, 2)} · ${r.count} frame${r.count === 1 ? '' : 's'}, ${r.vbr ? 'VBR' : 'CBR'}${r.padded ? ', padded' : ''}`,
      bits: [
        { name: 'v', msb: 7, lsb: 7, value: ch >> 7, meaning: ch & 0x80 ? 'VBR: frame lengths are coded' : 'CBR: all frames the same size' },
        { name: 'p', msb: 6, lsb: 6, value: (ch >> 6) & 1, meaning: ch & 0x40 ? 'Opus padding present' : 'no padding' },
        { name: 'M', msb: 5, lsb: 0, value: ch & 0x3f, meaning: `${ch & 0x3f} frame(s), ${ms((ch & 0x3f) * r.frameSamples)} in all` },
      ],
    }));
  }
  if (r.padLength) {
    out.push(map.node('field', 'Padding length', r.padLength.off, r.padLength.len, {
      value: r.padLength.value, display: `${fmtInt(r.padLength.value)} bytes of padding at the end`,
    }));
  }
  for (const l of r.lengths) {
    const label = l.label[0].toUpperCase() + l.label.slice(1);
    out.push(map.node('field', label, l.off, l.len, {
      value: l.value, display: `${fmtInt(l.value)} bytes${l.len === 2 ? ` (${d[l.off]} + 4 × ${d[l.off + 1]})` : ''}`,
    }));
  }
  r.frames.forEach((f, i) => {
    out.push(map.node('frame', `Frame ${i} · ${f.len ? `${fmtInt(f.len)} B` : 'empty'}`, f.off, f.len, {
      value: f.len, display: f.len ? `${fmtInt(f.len)} bytes, ${ms(r.frameSamples)}` : '0 bytes: no data (DTX or lost frame)',
    }));
  });
  if (r.padding) out.push(map.node('padding', `Opus padding · ${fmtInt(r.padding.len)} B`, r.padding.off, r.padding.len));
  return out;
}

function audioNodes(d, map, streams) {
  const res = parseAudioPacket(d, streams);
  const out = [];
  res.parts.forEach((r, i) => {
    const nodes = opusPacketNodes(d, map, r);
    if (streams === 1) { out.push(...nodes); return; }
    const framing = i < streams - 1 ? 'self-delimited' : 'last, undelimited';
    const sn = map.node('opusStream', `Opus stream ${i} (${framing}) · ${fmtInt(r.end - r.start)} B`, r.start, r.end - r.start);
    for (const c of nodes) addChild(sn, c);
    out.push(sn);
  });
  if (res.error) {
    // Show the bytes after the last field that could be read.
    const r = res.parts.at(-1);
    const ends = [r.start + 1, r.countOff + 1, ...r.lengths.map(l => l.off + l.len), ...r.frames.map(f => f.off + f.len)];
    if (r.padLength) ends.push(r.padLength.off + r.padLength.len);
    if (r.padding) ends.push(r.padding.off + r.padding.len);
    const from = Math.max(...ends);
    if (from < d.length) {
      const un = map.node('unparsed', `Unparsed data · ${fmtInt(d.length - from)} B`, from, d.length - from);
      if (streams === 1) out.push(un); else addChild(out.at(-1), un);
    }
  }
  return out;
}

/** Short codec description of a packet for its tree label ('' if none). */
export function opusPacketSummary(bytes, s, p) {
  if (p.index < (s.opus?.audioStart ?? 1) || !p.complete || p.length === 0) return '';
  return audioSummary(parseAudioPacket(packetData(bytes, p), s.opus?.head?.streams || 1));
}

/** Child nodes of an Opus packet: header fields, or TOC and frames. */
export function opusPacketChildren(bytes, s, p) {
  if (p.length === 0) return [];
  const d = packetData(bytes, p);
  const map = new PacketMap(p);
  if (p.kind === 'OpusHead') return parseOpusHead(d, map).nodes;
  if (p.kind === 'OpusTags') return parseOpusTags(d, map).nodes;
  if (p.index < (s.opus?.audioStart ?? 1)) return [];
  if (!p.complete) return [map.node('unparsed', `Incomplete packet · ${fmtInt(p.length)} B`, 0, p.length)];
  return audioNodes(d, map, s.opus?.head?.streams || 1);
}

/** A one-line description of the stream for its tree label. */
export function opusStreamSummary(s) {
  const h = s.opus?.head;
  if (!h) return '';
  const dur = opusDuration(s);
  return `${h.channels} ch${dur !== null ? ` · ${dur.toFixed(3)} s` : ''}`;
}
