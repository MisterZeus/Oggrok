// Ogg Speex codec layer (The Speex Codec Manual, RFCs/speex-manual.pdf): the Speex header
// (§7.3, table 7.1), the comment header, extra headers, and a walk over the frames of each
// audio packet by their mode bits: narrowband frames (§9.3, tables 9.1 and 9.2), wideband
// and ultra-wideband layers (§10.4, table 10.1), and in-band signalling (§5.5, table 5.1).
// The frame contents (LSPs, pitch, excitation) are not decoded.
// Pure: no DOM.

import { fmtInt } from './bytes.js';
import { issue, addIssue, packetData, PacketMap, u32, i32, BitReader } from './packet.js';
import { parseComments } from './comments.js';
import { checkGranules, checkHeaderGranules, checkHasData, firstPageAfter, granuleDuration } from './granule.js';

const SPEC_OGG = 'Speex manual §7.3';
const SPEC_HEADER = 'Speex manual table 7.1';
const SPEC_NB = 'Speex manual §9.3';
const SPEC_WB = 'Speex manual §10.4';
const SPEC_INBAND = 'Speex manual §5.5';

const KINDS = ['Speex header', 'Speex comment header'];
const EXTRA_KIND = 'Speex extra header';
export const MODE_NAME = ['narrowband', 'wideband', 'ultra-wideband'];

// Bits per narrowband frame by mode, wideband bit and mode ID included (table 9.1), and bitrates (table 9.2).
const NB_BITS = [5, 43, 119, 160, 220, 300, 364, 492, 79];
export const NB_BITRATE = [250, 2150, 5950, 8000, 11000, 15000, 18200, 24600, 3950];
// Bits per wideband (high-band) layer by mode, wideband bit and mode ID included (table 10.1).
const WB_BITS = [4, 36, 112, 192, 352];
// In-band message sizes by code (table 5.1), and what each code asks for.
const inbandBits = c => (c < 2 ? 1 : c < 8 ? 4 : c < 10 ? 8 : c < 12 ? 16 : c < 14 ? 32 : 64);
const INBAND_NAME = [
  'perceptual enhancement on/off', 'less aggressive encoding (packet loss)', 'switch to mode', 'switch low-band mode',
  'switch high-band mode', 'switch VBR quality', 'request acknowledge', 'CBR / VAD / DTX / VBR', 'character',
  'intensity stereo', 'maximum bitrate', 'reserved', 'acknowledge packet', 'reserved', 'reserved', 'reserved',
];

// ---------------------------------------------------------------- headers

/** Parses the 80-byte Speex header. Returns { info, nodes, issues }. */
export function parseSpeexHeader(d, map) {
  const nodes = [];
  const issues = [];
  const err = (sev, msg, off, len = 4) => issues.push(map.issue(sev, msg, SPEC_HEADER, off, len));
  const f = (label, off, len, value, display) => nodes.push(map.node('field', label, off, len, { value, display }));
  f('Speex string', 0, 8, 'Speex   ', '"Speex   "');
  if (d.length < 80) {
    err('error', `Speex header is ${d.length} bytes; it needs 80`, 0, d.length);
    if (d.length > 8) nodes.push(map.node('unparsed', 'Truncated header fields', 8, d.length - 8));
    return { info: null, nodes, issues };
  }
  let vlen = 0;
  while (vlen < 20 && d[8 + vlen]) vlen++;
  const version = String.fromCharCode(...d.subarray(8, 8 + vlen));
  const info = {
    version, versionId: i32(d, 28), headerSize: i32(d, 32), rate: i32(d, 36), mode: i32(d, 40),
    bitstreamVersion: i32(d, 44), channels: i32(d, 48), bitrate: i32(d, 52), frameSize: i32(d, 56),
    vbr: i32(d, 60), framesPerPacket: i32(d, 64), extraHeaders: i32(d, 68),
  };
  f('Speex version', 8, 20, version, `"${version}"`);
  f('Speex version ID', 28, 4, info.versionId, String(info.versionId));
  f('Header size', 32, 4, info.headerSize, `${fmtInt(info.headerSize)} bytes`);
  f('Sample rate', 36, 4, info.rate, `${fmtInt(info.rate)} Hz`);
  f('Mode', 40, 4, info.mode, `${info.mode} · ${MODE_NAME[info.mode] ?? 'unknown'}`);
  f('Mode bitstream version', 44, 4, info.bitstreamVersion, String(info.bitstreamVersion));
  f('Channels', 48, 4, info.channels, String(info.channels));
  f('Bitrate', 52, 4, info.bitrate, info.bitrate > 0 ? `${fmtInt(info.bitrate)} bit/s` : `${info.bitrate} (not set)`);
  f('Frame size', 56, 4, info.frameSize, `${fmtInt(info.frameSize)} samples`);
  f('VBR', 60, 4, info.vbr, info.vbr ? `${info.vbr} · variable bitrate` : '0 · constant bitrate');
  f('Frames per packet', 64, 4, info.framesPerPacket, String(info.framesPerPacket));
  f('Extra headers', 68, 4, info.extraHeaders, String(info.extraHeaders));
  f('Reserved 1', 72, 4, u32(d, 72), String(u32(d, 72)));
  f('Reserved 2', 76, 4, u32(d, 76), String(u32(d, 76)));

  if (info.versionId !== 1) err('warning', `Speex version ID is ${info.versionId}; 1 is the only one defined`, 28);
  if (info.headerSize < 80) err('error', `Header size is ${info.headerSize}; the header is 80 bytes`, 32);
  else if (info.headerSize !== 80) err('info', `Header size is ${info.headerSize}, not 80: a newer header version`, 32);
  if (info.rate <= 0) err('error', `Sample rate ${info.rate} is not valid`, 36);
  if (info.mode < 0 || info.mode > 2) err('error', `Mode ${info.mode} is not defined: 0 is narrowband, 1 wideband, 2 ultra-wideband`, 40);
  else if (info.frameSize !== 160 << info.mode) err('warning', `Frame size is ${info.frameSize}; ${MODE_NAME[info.mode]} frames are ${160 << info.mode} samples`, 56);
  if (info.channels < 1 || info.channels > 2) err('error', `${info.channels} channels: Speex supports 1 or 2`, 48);
  if (info.framesPerPacket < 1) err('warning', `Frames per packet is ${info.framesPerPacket}; decoders read it as 1`, 64);
  if (info.extraHeaders < 0) err('error', `Extra header count ${info.extraHeaders} is negative`, 68);
  if (d.length > 80 && info.headerSize <= 80) {
    nodes.push(map.node('extra', `Extra data · ${fmtInt(d.length - 80)} B`, 80, d.length - 80));
    err('warning', `${fmtInt(d.length - 80)} unexpected byte(s) after the header`, 80, d.length - 80);
  }
  info.framesPerPacket = Math.max(1, info.framesPerPacket);
  info.extraHeaders = Math.max(0, info.extraHeaders);
  return { info, nodes, issues };
}

export function parseSpeexComment(d, map) {
  const c = parseComments(d, 0, map, { spec: SPEC_OGG });
  const nodes = [...c.nodes];
  const issues = [...c.issues];
  if (!c.truncated && c.end < d.length) {
    nodes.push(map.node('extra', `Extra data · ${fmtInt(d.length - c.end)} B`, c.end, d.length - c.end));
    issues.push(map.issue('info', `${fmtInt(d.length - c.end)} byte(s) after the last comment`, SPEC_OGG, c.end, d.length - c.end));
  }
  return { vendor: c.vendor, comments: c.comments, nodes, issues };
}

// ---------------------------------------------------------------- frames

/**
 * Walks the frames of an audio packet by their mode bits, as the decoder does.
 * Returns { items: [{kind: 'frame'|'inband'|'terminator', from, to, fields: [{name, from, n, value}], nb, wb: [], code}],
 * frames, problems: [{severity, message, spec, from, to}] }. Positions are in bits from the start of the packet.
 */
export function walkFrames(d, framesPerPacket) {
  const br = new BitReader(d);
  const items = [];
  const problems = [];
  let frames = 0;
  const stop = (severity, message, spec, from) => { problems.push({ severity, message, spec, from, to: Math.min(br.end, Math.max(from + 1, br.pos)) }); };
  while (frames < framesPerPacket) {
    if (br.remaining < 5) break;
    const from = br.pos;
    const fields = [];
    const read = (name, n) => { const f = { name, from: br.pos, n, value: br.read(n) }; fields.push(f); return f.value; };
    if (read('wideband bit', 1)) {
      stop('warning', `Frame ${frames} starts with the wideband bit set: a narrowband layer must come first`, SPEC_WB, from);
      break;
    }
    const m = read('mode', 4);
    if (m === 15) { items.push({ kind: 'terminator', from, to: br.pos, fields }); break; }
    if (m === 14) {
      const code = read('code', 4);
      const n = inbandBits(code);
      if (br.remaining < n) { stop('warning', `In-band message (code ${code}) runs past the end of the packet`, SPEC_INBAND, from); break; }
      br.pos += n;
      items.push({ kind: 'inband', from, to: br.pos, fields, code });
      continue;
    }
    if (m === 13) {
      items.push({ kind: 'user', from, to: br.pos, fields });
      problems.push({ severity: 'info', message: 'Application-defined in-band data (mode 13): the frame walk stops here', spec: SPEC_INBAND, from, to: br.pos });
      break;
    }
    if (m > 8) { stop('warning', `Narrowband mode ${m} is reserved`, SPEC_NB, from); break; }
    const need = NB_BITS[m] - 5;
    if (br.remaining < need) { stop('warning', `Frame ${frames} (narrowband mode ${m}, ${NB_BITS[m]} bits) runs past the end of the packet`, SPEC_NB, from); br.pos = br.end; break; }
    br.pos += need;
    const wb = [];
    let ok = true;
    while (wb.length < 2 && br.remaining > 0 && br.peek(1) === 1) {
      read('wideband bit', 1);
      const w = read(wb.length ? 'ultra-wideband mode' : 'wideband mode', 3);
      if (w > 4) { stop('warning', `Wideband mode ${w} is not defined`, SPEC_WB, from); ok = false; break; }
      if (br.remaining < WB_BITS[w] - 4) { stop('warning', `Frame ${frames}'s wideband layer (mode ${w}) runs past the end of the packet`, SPEC_WB, from); br.pos = br.end; ok = false; break; }
      br.pos += WB_BITS[w] - 4;
      wb.push(w);
    }
    if (!ok) break;
    items.push({ kind: 'frame', from, to: br.pos, fields, nb: m, wb });
    frames++;
  }
  return { items, frames, problems, end: br.pos };
}

function frameLabel(it, i) {
  if (it.kind === 'inband') return `In-band message · ${INBAND_NAME[it.code]}`;
  if (it.kind === 'terminator') return 'Terminator';
  if (it.kind === 'user') return 'Application-defined in-band data';
  const wb = it.wb.map((w, k) => ` · ${k ? 'UWB' : 'WB'} mode ${w}`).join('');
  return `Frame ${i} · NB mode ${it.nb} (${(NB_BITRATE[it.nb] / 1000).toFixed(2)} kbit/s)${wb}`;
}

function frameNodes(d, map, w) {
  const out = [];
  let i = 0;
  for (const it of w.items) {
    const b0 = it.from >> 3, b1 = Math.min(d.length, Math.ceil(it.to / 8));
    const top = (b1 - b0) * 8 - 1;
    out.push(map.node(it.kind === 'frame' ? 'frame' : 'field', frameLabel(it, i), b0, Math.max(1, b1 - b0), {
      value: it.kind === 'frame' ? it.nb : it.code,
      display: `bits ${fmtInt(it.from)}–${fmtInt(it.to - 1)} of the packet (${fmtInt(it.to - it.from)} bits)`,
      bits: it.fields.map(f => ({
        name: f.name, msb: top - (f.from - b0 * 8), lsb: top - (f.from - b0 * 8) - f.n + 1, value: f.value,
        meaning: f.name === 'wideband bit' ? (f.value ? 'a wideband layer follows' : 'narrowband layer')
          : f.name === 'mode' ? (f.value === 15 ? 'terminator' : f.value === 14 ? 'in-band message' : f.value === 13 ? 'application-defined in-band data' : f.value > 8 ? 'reserved' : `narrowband mode ${f.value}, ${fmtInt(NB_BITRATE[f.value])} bit/s`)
            : f.name === 'code' ? `${f.value}: ${INBAND_NAME[f.value]}` : `mode ${f.value}`,
      })),
    }));
    if (it.kind === 'frame') i++;
  }
  const endByte = Math.ceil(w.end / 8);
  if (endByte < d.length) out.push(map.node('padding', `After the last frame · ${fmtInt(d.length - endByte)} B`, endByte, d.length - endByte));
  return out;
}

// ---------------------------------------------------------------- stream analysis

const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };

/**
 * Checks an Ogg Speex stream once, at parse time: the header, comment and extra headers,
 * header granules, the frames of each audio packet, and granule continuity. Sets `s.speex`.
 */
export function* analyzeSpeex(bytes, s) {
  const pk = s.packets;
  const x = {
    head: null, vendor: null, comments: [], audioStart: 0, lastGranule: null, startGranule: 0n,
    pageSamples: null, mix: { nb: {}, wb: {}, inband: {}, frames: 0, packets: 0 },
  };
  s.speex = x;
  if (!pk.length) return;
  const at = p => p.ranges[0]?.[0] ?? p.firstPage.offset;

  pk[0].kind = KINDS[0];
  const h = parseSpeexHeader(packetData(bytes, pk[0]), new PacketMap(pk[0]));
  x.head = h.info;
  for (const i of h.issues) addIssue(pk[0], i);
  if (pk[0].lastPage !== s.pages[0] || pk[1]?.firstPage === s.pages[0]) {
    s.pages[0].issues.push(issue('warning', 'The Speex header is not alone on the first page', SPEC_OGG, s.pages[0].offset, s.pages[0].length));
  }
  let i = 1;
  if (pk[1]) {
    pk[1].kind = KINDS[1];
    const c = parseSpeexComment(packetData(bytes, pk[1]), new PacketMap(pk[1]));
    x.vendor = c.vendor;
    x.comments = c.comments;
    for (const e of c.issues) addIssue(pk[1], e);
    i = 2;
  }
  const extra = x.head?.extraHeaders ?? 0;
  for (let k = 0; k < extra && i < pk.length; k++, i++) pk[i].kind = EXTRA_KIND;
  x.audioStart = i;
  checkHeaderGranules(s, i, 'warning', SPEC_OGG);
  checkHasData(s, i, SPEC_OGG);
  if (!x.head) return;

  const fpp = x.head.framesPerPacket;
  const perPacket = fpp * x.head.frameSize;
  const n = s.pages.length;
  const pageSamples = new Float64Array(n);
  const unknown = new Uint8Array(n);
  x.pageSamples = pageSamples;
  for (let k = i; k < pk.length; k++) {
    if (k % 256 === 0) yield k / pk.length;   // progress for parseOggAsync (D58)
    const p = pk[k];
    p.kind = null;
    const pageAt = p.lastPage.streamIndex;
    if (!p.complete) { unknown[pageAt] = 1; continue; }
    pageSamples[pageAt] += perPacket;
    x.mix.packets++;
    if (!p.length) { addIssue(p, issue('warning', 'Audio packet is empty', SPEC_OGG, p.lastPage.offset, 1)); continue; }
    const d = packetData(bytes, p);
    const w = walkFrames(d, fpp);
    const map = new PacketMap(p);
    for (const e of w.problems) addIssue(p, map.issue(e.severity, e.message, e.spec, e.from >> 3, Math.max(1, Math.ceil(e.to / 8) - (e.from >> 3))));
    if (!w.problems.length && w.frames < fpp) {
      addIssue(p, map.issue('warning', `Packet holds ${w.frames} frame${w.frames === 1 ? '' : 's'}; the header says ${fpp} per packet`, SPEC_OGG, w.end >> 3, 1));
    }
    for (const it of w.items) {
      if (it.kind === 'frame') { x.mix.frames++; bump(x.mix.nb, it.nb); bump(x.mix.wb, it.wb.length ? it.wb.join('+') : 'none'); }
      else if (it.kind === 'inband') bump(x.mix.inband, INBAND_NAME[it.code]);
    }
  }
  const g = checkGranules(s, firstPageAfter(s, i), pageSamples, unknown, {
    spec: SPEC_OGG, below: null, belowNote: ' (usually the encoder\'s lookahead)', trim: 'info', mismatch: 'warning', negative: 'warning',
  });
  x.lastGranule = g.lastGranule;
  x.startGranule = g.startGranule;
}

export function speexDuration(s) {
  const x = s.speex;
  return x?.head ? granuleDuration(x.lastGranule, x.startGranule, x.head.rate) : null;
}

export function speexPacketSamples(bytes, s, p) {
  const h = s.speex?.head;
  if (!h || p.index < s.speex.audioStart || !p.complete) return 0;
  return h.framesPerPacket * h.frameSize;
}

export function speexPacketChildren(bytes, s, p) {
  const d = packetData(bytes, p);
  const map = new PacketMap(p);
  if (p.kind === KINDS[0]) return parseSpeexHeader(d, map).nodes;
  if (p.kind === KINDS[1]) return parseSpeexComment(d, map).nodes;
  if (p.kind === EXTRA_KIND || p.index < (s.speex?.audioStart ?? 0)) return d.length ? [map.node('opaque', `Extra header data · ${fmtInt(d.length)} B`, 0, d.length)] : [];
  if (!p.complete) return [map.node('unparsed', `Incomplete packet · ${fmtInt(p.length)} B`, 0, p.length)];
  return frameNodes(d, map, walkFrames(d, s.speex?.head?.framesPerPacket ?? 1));
}

export function speexPacketSummary(bytes, s, p) {
  if (p.index < (s.speex?.audioStart ?? 0) || !p.complete || !p.length) return '';
  const w = walkFrames(packetData(bytes, p), s.speex?.head?.framesPerPacket ?? 1);
  const f = w.items.find(it => it.kind === 'frame');
  if (!f) return '';
  const modes = `NB ${f.nb}${f.wb.map((m, k) => ` ${k ? 'UWB' : 'WB'} ${m}`).join('')}`;
  return w.frames > 1 ? `${w.frames} frames · ${modes}` : modes;
}

export function speexStreamSummary(s) {
  const h = s.speex?.head;
  if (!h) return '';
  const dur = speexDuration(s);
  return `${MODE_NAME[h.mode] ?? 'mode ?'} · ${h.channels} ch · ${fmtInt(h.rate)} Hz${dur !== null ? ` · ${dur.toFixed(3)} s` : ''}`;
}

export function speexDescribe(s) {
  const x = s.speex;
  if (!x) return null;
  return {
    audioPackets: Math.max(0, s.packets.length - x.audioStart),
    vendor: x.vendor, comments: x.comments,
    channels: x.head?.channels ?? null, rate: x.head?.rate ?? null,
    detail: x.head ? { ...x.head, modeName: MODE_NAME[x.head.mode] ?? 'unknown', mix: x.mix } : null,
    rows: x.head ? speexRows(x) : [],
    mix: x.mix.frames ? speexMix(x) : null,
  };
}

function speexRows(x) {
  const h = x.head;
  return [
    ['Mode', MODE_NAME[h.mode] ?? 'unknown'],
    ['Channels', String(h.channels)],
    ['Sample rate', `${fmtInt(h.rate)} Hz`],
    ['Bitrate', h.bitrate > 0 ? `${fmtInt(h.bitrate)} bit/s` : 'not given'],
    ['Frames', `${fmtInt(h.frameSize)} samples each, ${h.framesPerPacket} per packet`],
    ['VBR', h.vbr ? 'yes' : 'no'],
    ['Encoder', `Speex ${h.version}`],
    h.extraHeaders ? ['Extra headers', String(h.extraHeaders)] : null,
  ];
}

function speexMix(x) {
  const m = x.mix;
  const inband = Object.values(m.inband).reduce((a, b) => a + b, 0);
  return {
    title: 'Audio frames by mode',
    tables: [
      { title: 'Narrowband mode', counts: m.nb, total: m.frames, name: k => `NB mode ${k} (${(NB_BITRATE[k] / 1000).toFixed(2)} kbit/s)` },
      x.head.mode > 0 ? { title: 'Wideband layers', counts: m.wb, total: m.frames, name: k => (k === 'none' ? 'none' : `WB mode ${k.replace('+', ', UWB mode ')}`) } : null,
      inband ? { title: 'In-band messages', counts: m.inband, total: inband } : null,
    ].filter(Boolean),
  };
}
