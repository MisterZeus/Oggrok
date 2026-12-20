// Ogg Theora codec layer (Theora I specification, Xiph.Org, RFCs/Theora_spec.pdf): the
// identification, comment and setup headers (§6), the frame header of each video packet
// (§7.1), and the Ogg mapping: header placement and the split keyframe granule position
// (Appendix A). The setup header and the frame data are not decoded.
// Pure: no DOM.

import { fmtInt, hexN } from './bytes.js';
import { issue, addIssue, packetData, packetPrefix, PacketMap, be16, be24, be32, BitReader, isNegativeGranule, granuleHex } from './packet.js';
import { parseComments } from './comments.js';
import { checkHeaderGranules, checkHasData, checkFreshPage, checkAlone, checkSecondPage, firstPageAfter } from './granule.js';

const SPEC_COMMON = 'Theora spec §6.1';
const SPEC_ID = 'Theora spec §6.2';
const SPEC_COMMENT = 'Theora spec §6.3';
const SPEC_SETUP = 'Theora spec §6.4';
const SPEC_FRAME = 'Theora spec §7.1';
const SPEC_HEADERS = 'Theora spec §A.2.1';
const SPEC_DATA = 'Theora spec §A.2.2';
const SPEC_GRANULE = 'Theora spec §A.2.3';

const KINDS = ['Theora ID header', 'Theora comment header', 'Theora setup header'];
const EXTRA_KIND = 'Theora extra header';
const COLOUR_SPACE = ['undefined', 'Rec. 470M', 'Rec. 470BG'];
const PIXEL_FORMAT = ['4:2:0', 'reserved', '4:2:2', '4:4:4'];

/** Header type of a packet that starts with a Theora common header (0x80 to 0xFF, then "theora"), or -1. */
function headerType(d) {
  if (d.length < 7 || !(d[0] & 0x80)) return -1;
  for (let i = 0; i < 6; i++) if (d[1 + i] !== 'theora'.charCodeAt(i)) return -1;
  return d[0];
}

function commonHeader(d, map, nodes) {
  const t = d[0];
  const name = { 0x80: 'identification header', 0x81: 'comment header', 0x82: 'setup header' }[t] ?? 'reserved header type';
  nodes.push(map.node('field', 'Header type', 0, 1, {
    value: t, display: `0x${hexN(t, 2)} · ${name}`,
    bits: [
      { name: 'header', msb: 7, lsb: 7, value: t >> 7, meaning: t & 0x80 ? 'header packet' : 'data packet' },
      { name: 'type', msb: 6, lsb: 0, value: t & 0x7f, meaning: name },
    ],
  }));
  nodes.push(map.node('field', 'Magic', 1, 6, { value: 'theora', display: '"theora"' }));
}

/**
 * Parses the identification header. Returns { info, nodes, issues }; info holds VMAJ, VMIN,
 * VREV, the frame and picture geometry, frame rate, aspect ratio, colour space, nominal
 * bitrate, quality, KFGSHIFT and pixel format.
 */
export function parseTheoraId(d, map) {
  const nodes = [];
  const issues = [];
  const err = (sev, msg, off, len = 1) => issues.push(map.issue(sev, msg, SPEC_ID, off, len));
  const f = (label, off, len, value, display, extra) => nodes.push(map.node('field', label, off, len, { value, display, ...extra }));
  commonHeader(d, map, nodes);
  if (d.length < 42) {
    err('error', `Identification header is ${d.length} bytes; it needs 42`, 0, d.length);
    if (d.length > 7) nodes.push(map.node('unparsed', 'Truncated header fields', 7, d.length - 7));
    return { info: null, nodes, issues };
  }
  const info = {
    vmaj: d[7], vmin: d[8], vrev: d[9], fmbw: be16(d, 10), fmbh: be16(d, 12),
    picw: be24(d, 14), pich: be24(d, 17), picx: d[20], picy: d[21],
    frn: be32(d, 22), frd: be32(d, 26), parn: be24(d, 30), pard: be24(d, 33), cs: d[36], nombr: be24(d, 37),
  };
  const last = be16(d, 40);
  Object.assign(info, { qual: last >> 10, kfgshift: (last >> 5) & 31, pf: (last >> 3) & 3, reserved: last & 7 });
  info.fps = info.frd ? info.frn / info.frd : 0;
  f('Version', 7, 3, `${info.vmaj}.${info.vmin}.${info.vrev}`, `${info.vmaj}.${info.vmin}.${info.vrev}`);
  if (info.vmaj !== 3 || info.vmin !== 2) err('error', `Version ${info.vmaj}.${info.vmin}.${info.vrev}: this specification decodes 3.2.x only`, 7, 2);
  else if (info.vrev > 1) err('info', `Version revision ${info.vrev} may use features newer than this specification (3.2.1)`, 9);
  const W = info.fmbw * 16, H = info.fmbh * 16;
  f('Frame width', 10, 2, info.fmbw, `${info.fmbw} macro blocks (${fmtInt(W)} px)`);
  f('Frame height', 12, 2, info.fmbh, `${info.fmbh} macro blocks (${fmtInt(H)} px)`);
  f('Picture width', 14, 3, info.picw, `${fmtInt(info.picw)} px`);
  f('Picture height', 17, 3, info.pich, `${fmtInt(info.pich)} px`);
  f('Picture X offset', 20, 1, info.picx, `${info.picx} px`);
  f('Picture Y offset', 21, 1, info.picy, `${info.picy} px (from the bottom)`);
  f('Frame rate numerator', 22, 4, info.frn, fmtInt(info.frn));
  f('Frame rate denominator', 26, 4, info.frd, `${fmtInt(info.frd)}${info.fps ? ` · ${+info.fps.toFixed(3)} frames per second` : ''}`);
  f('Pixel aspect numerator', 30, 3, info.parn, fmtInt(info.parn));
  f('Pixel aspect denominator', 33, 3, info.pard, info.parn && info.pard ? `${fmtInt(info.pard)} · ${info.parn}:${info.pard}` : `${fmtInt(info.pard)} · not given (1:1 may be assumed)`);
  f('Colour space', 36, 1, info.cs, `${info.cs} · ${COLOUR_SPACE[info.cs] ?? 'reserved'}`);
  f('Nominal bitrate', 37, 3, info.nombr, info.nombr ? `${fmtInt(info.nombr)} bit/s` : '0 (not given)');
  f('Quality, keyframe shift, pixel format', 40, 2, last, `quality ${info.qual}, KFGSHIFT ${info.kfgshift}, ${PIXEL_FORMAT[info.pf]}`, {
    bits: [
      { name: 'QUAL', msb: 15, lsb: 10, value: info.qual, meaning: `quality hint ${info.qual} of 63` },
      { name: 'KFGSHIFT', msb: 9, lsb: 5, value: info.kfgshift, meaning: `the low ${info.kfgshift} granule bits count frames since the last keyframe` },
      { name: 'PF', msb: 4, lsb: 3, value: info.pf, meaning: `pixel format ${PIXEL_FORMAT[info.pf]}` },
      { name: 'reserved', msb: 2, lsb: 0, value: info.reserved, meaning: info.reserved ? 'must be 0' : 'zero, as required' },
    ],
  });
  if (!info.fmbw || !info.fmbh) err('error', 'Frame width and height in macro blocks must be greater than 0', 10, 4);
  if (info.picw > W || info.pich > H) err('error', `Picture ${info.picw}×${info.pich} is larger than the frame (${W}×${H})`, 14, 6);
  else if (info.picx + info.picw > W || info.picy + info.pich > H) err('error', `Picture region at (${info.picx}, ${info.picy}) runs outside the ${W}×${H} frame`, 20, 2);
  if (!info.frn || !info.frd) err('error', 'Frame rate numerator and denominator must be greater than 0', 22, 8);
  if (info.cs > 2) err('warning', `Colour space ${info.cs} is reserved`, 36);
  if (info.pf === 1) err('error', 'Pixel format 1 is reserved: the stream is not decodable', 41);
  if (info.reserved) err('error', 'The 3 reserved bits after the pixel format must be 0', 41);
  if (d.length > 42) {
    nodes.push(map.node('extra', `Extra data · ${fmtInt(d.length - 42)} B`, 42, d.length - 42));
    err('warning', `${fmtInt(d.length - 42)} unexpected byte(s) after the identification header`, 42, d.length - 42);
  }
  return { info, nodes, issues };
}

export function parseTheoraComment(d, map) {
  const nodes = [];
  commonHeader(d, map, nodes);
  const c = parseComments(d, 7, map, { spec: SPEC_COMMENT });
  nodes.push(...c.nodes);
  const issues = [...c.issues];
  if (!c.truncated && c.end < d.length) {
    nodes.push(map.node('extra', `Extra data · ${fmtInt(d.length - c.end)} B`, c.end, d.length - c.end));
    issues.push(map.issue('info', `${fmtInt(d.length - c.end)} byte(s) after the last comment`, SPEC_COMMENT, c.end, d.length - c.end));
  }
  return { vendor: c.vendor, comments: c.comments, nodes, issues };
}

function setupNodes(d, map) {
  const nodes = [];
  commonHeader(d, map, nodes);
  if (d.length > 7) nodes.push(map.node('opaque', `Loop filter limits, quantization parameters, Huffman tables (not decoded) · ${fmtInt(d.length - 7)} B`, 7, d.length - 7));
  return nodes;
}

// ---------------------------------------------------------------- frame header (§7.1)

/**
 * Reads a data packet's frame header. Returns { ftype, qis: [], bits: [{name, from, n, value}],
 * nbits, error } (bit positions from the start of the packet). An empty packet is a dropped
 * frame: the previous frame is shown again (ftype -1).
 */
// A frame header is at most 25 bits (Theora spec §7.1): its first 4 bytes are enough to read it.
const FRAME_HEADER_BYTES = 4;

export function parseFrameHeader(d) {
  const r = { ftype: -1, qis: [], fields: [], nbits: 0, error: null };
  if (!d.length) return r;
  const br = new BitReader(d);
  const read = (name, n) => {
    if (br.remaining < n) { r.error = r.error ?? `Packet ends inside the frame header (${name})`; return null; }
    const from = br.pos, value = br.read(n);
    r.fields.push({ name, from, n, value });
    return value;
  };
  if (read('data packet', 1) !== 0) { r.error = 'Packet has its header bit set'; r.nbits = br.pos; return r; }
  r.ftype = read('FTYPE', 1);
  r.qis.push(read('QIS[0]', 6));
  if (read('MOREQIS', 1)) {
    r.qis.push(read('QIS[1]', 6));
    if (read('MOREQIS', 1)) r.qis.push(read('QIS[2]', 6));
  }
  if (r.ftype === 0) {
    const res = read('reserved', 3);
    if (res) r.error = 'The 3 reserved bits of an intra frame header must be 0';
  }
  r.nbits = br.pos;
  return r;
}

function frameNodes(d, map, r) {
  if (!d.length) return [];
  const nbytes = Math.min(d.length, Math.ceil(r.nbits / 8) || 1);
  const top = nbytes * 8 - 1;
  const type = r.ftype === 0 ? 'intra (keyframe)' : r.ftype === 1 ? 'inter' : 'not a data packet';
  const out = [map.node('frameHeader', 'Frame header', 0, nbytes, {
    value: r.ftype, display: `${type}, qi ${r.qis.filter(q => q !== null).join(', ')}`,
    bits: r.fields.map(f => ({
      name: f.name, msb: top - f.from, lsb: top - f.from - f.n + 1, value: f.value,
      meaning: f.name === 'data packet' ? (f.value ? 'header packet' : 'data packet')
        : f.name === 'FTYPE' ? (f.value ? 'inter frame' : 'intra frame (keyframe)')
          : f.name === 'MOREQIS' ? (f.value ? 'another qi value follows' : 'no more qi values')
            : f.name === 'reserved' ? (f.value ? 'must be 0' : 'zero, as required') : `quantization index ${f.value}`,
    })),
  })];
  // The frame data starts inside the header's last byte: show it from that byte on.
  const from = r.nbits >> 3;
  if (r.ftype >= 0 && from < d.length) out.push(map.node('opaque', `Frame data (not decoded) · ${fmtInt(d.length - from)} B`, from, d.length - from));
  return out;
}

// ---------------------------------------------------------------- stream analysis

/** Number of frames that a granule position counts (Theora spec §A.2.3). */
export function theoraFrames(id, g) {
  const shift = BigInt(id.kfgshift);
  return (g >> shift) + (g & ((1n << shift) - 1n)) + (id.vrev < 1 ? 1n : 0n);
}

/**
 * Checks an Ogg Theora stream once, at parse time: the headers, their placement, the frame
 * header of each video packet, and the keyframe/offset granule positions. Sets `s.theora`.
 */
export function* analyzeTheora(bytes, s) {
  const pk = s.packets;
  const t = {
    id: null, vendor: null, comments: [], audioStart: 0, lastGranule: null, startFrames: 0n,
    pageFrames: null, mix: { key: 0, inter: 0, dropped: 0, frames: 0 }, extraHeaders: 0,
  };
  s.theora = t;
  if (!pk.length) return;
  const at = p => p.ranges[0]?.[0] ?? p.firstPage.offset;

  // Headers: identification, comment, setup, then any reserved-type headers (ignored).
  let i = 0;
  for (; i < pk.length; i++) {
    const p = pk[i];
    const d = packetData(bytes, p);
    const type = headerType(d);
    if (i < 3) {
      if (type !== 0x80 + i) {
        s.issues.push(issue('error', `Packet ${i} should be the ${KINDS[i]}${type >= 0 ? `, not header type 0x${hexN(type, 2)}` : ''}`, SPEC_COMMON, at(p), 1));
        break;
      }
      p.kind = KINDS[i];
      const map = new PacketMap(p);
      if (i === 0) { const r = parseTheoraId(d, map); t.id = r.info; for (const x of r.issues) addIssue(p, x); }
      if (i === 1) { const r = parseTheoraComment(d, map); t.vendor = r.vendor; t.comments = r.comments; for (const x of r.issues) addIssue(p, x); }
    } else {
      if (!(d.length && d[0] & 0x80)) break;
      p.kind = EXTRA_KIND;
      t.extraHeaders++;
      addIssue(p, issue('info', `Header type 0x${hexN(d[0], 2)} is reserved: decoders ignore it`, SPEC_COMMON, at(p), 1));
    }
  }
  t.audioStart = i;
  if (pk.length >= 3 && i < 3) return;   // header order is broken: do not read the rest as video

  checkAlone(s, SPEC_HEADERS, 'identification header');
  checkSecondPage(s, SPEC_HEADERS, 'comment header');
  checkFreshPage(s, i, SPEC_DATA, 'video data');
  checkHeaderGranules(s, i, 'error', SPEC_HEADERS);
  checkHasData(s, i, SPEC_DATA, 'video data');

  // Data packets: one frame each. Track frame numbers and keyframes per page.
  const n = s.pages.length;
  const pageFrames = new Float64Array(n);   // frames that complete on each page
  const frameAt = new Float64Array(n);      // frame count after the last frame that completes on the page
  const keyAt = new Float64Array(n);        // frame count at the last keyframe, as of that frame
  const unknown = new Uint8Array(n);
  t.pageFrames = pageFrames;
  const maxSince = t.id ? 2 ** t.id.kfgshift - 1 : Infinity;
  let frame = 0, key = 0, overflow = false;
  for (let k = i; k < pk.length; k++) {
    if (k % 256 === 0) yield k / pk.length;   // progress for parseOggAsync (D58)
    const p = pk[k];
    p.kind = null;
    const pageAt = p.lastPage.streamIndex;
    frame++;
    t.mix.frames++;
    if (!p.complete) { unknown[pageAt] = 1; continue; }
    const d = packetPrefix(bytes, p, FRAME_HEADER_BYTES);   // not the whole frame: no copy
    const r = parseFrameHeader(d);
    const map = new PacketMap(p);
    if (r.error === 'Packet has its header bit set') {
      addIssue(p, map.issue('error', 'Packet has its header bit set, but video data has already started: header packets must all come first', SPEC_COMMON, 0, 1));
    } else if (r.error) addIssue(p, map.issue('error', r.error, SPEC_FRAME, 0, Math.max(1, Math.ceil(r.nbits / 8))));
    if (r.ftype === 0) { key = frame; t.mix.key++; }
    else if (r.ftype === 1) t.mix.inter++;
    else if (!d.length) t.mix.dropped++;
    if (k === i && r.ftype !== 0) {
      addIssue(p, d.length ? map.issue('error', 'The first frame must be an intra frame (keyframe)', SPEC_FRAME, 0, 1)
        : issue('error', 'The first frame must be an intra frame (keyframe), not an empty (dropped) frame', SPEC_FRAME, p.lastPage.offset, 1));
    }
    if (!overflow && key && frame - key > maxSince) {
      overflow = true;
      addIssue(p, issue('error', `${fmtInt(frame - key)} frames since the last keyframe: KFGSHIFT ${t.id.kfgshift} allows at most ${fmtInt(maxSince)}, so the granule position cannot be written`, SPEC_GRANULE, at(p) ?? p.lastPage.offset, 1));
    }
    pageFrames[pageAt]++;
    frameAt[pageAt] = frame;
    keyAt[pageAt] = key;
  }

  // Granule positions: keyframe count in the high bits, frames since it in the low bits.
  if (!t.id) return;
  const id = t.id;
  const shift = BigInt(id.kfgshift);
  const keyOf = g => (g >> shift) + (id.vrev < 1 ? 1n : 0n);
  let offset = null, broken = false;
  for (let k = firstPageAfter(s, i); k < n; k++) {
    const pg = s.pages[k];
    if (k > 0 && pg.sequence !== ((s.pages[k - 1].sequence + 1) >>> 0)) broken = true;
    if (!pg.completesPacket || pg.granule === -1n) continue;
    const g = pg.granule;
    const field = (sev, msg) => pg.issues.push(issue(sev, msg, SPEC_GRANULE, pg.offset + 6, 8, 'granule'));
    if (isNegativeGranule(g)) {
      field('error', `Granule position ${g} (stored as ${granuleHex(g)}) is negative`);
      broken = true;
      continue;
    }
    t.lastGranule = g;
    const frames = theoraFrames(id, g), keyG = keyOf(g);
    const shown = `${g >> shift}|${g & ((1n << shift) - 1n)}`;
    const fAt = BigInt(frameAt[k]), kAt = BigInt(keyAt[k]);
    if (unknown[k] || broken) { offset = frames - fAt; broken = false; continue; }
    if (offset === null) {
      offset = frames - fAt;
      if (offset > 0n) { t.startFrames = offset; field('info', `Stream starts at frame ${offset} (granule ${shown} counts ${frames} frames; ${fAt} complete up to this page): the start was cropped, or a live stream was joined`); }
      else if (offset < 0n) { field('error', `Granule position ${shown} counts ${frames} frames, but ${fAt} frames complete up to this page`); offset = 0n; }
    } else if (frames !== fAt + offset) {
      field('error', `Granule position ${shown} counts ${frames} frames; ${fAt + offset} were expected (the frames that complete up to this page)`);
      offset = frames - fAt;
      continue;
    }
    if (kAt && keyG !== kAt + offset) {
      field('error', `Granule position ${shown} puts the last keyframe at frame ${keyG}, but it is frame ${kAt + offset}`);
    }
  }
}

/** Duration in seconds: frames counted by the last granule, minus a cropped start, / frame rate. */
export function theoraDuration(s) {
  const t = s.theora;
  if (!t?.id?.fps || t.lastGranule === null) return null;
  return Math.max(0, Number(theoraFrames(t.id, t.lastGranule) - t.startFrames)) / t.id.fps;
}

export function theoraPacketChildren(bytes, s, p) {
  const d = packetData(bytes, p);
  const map = new PacketMap(p);
  if (p.kind === KINDS[0]) return parseTheoraId(d, map).nodes;
  if (p.kind === KINDS[1]) return parseTheoraComment(d, map).nodes;
  if (p.kind === KINDS[2]) return setupNodes(d, map);
  if (p.kind === EXTRA_KIND) { const nodes = []; commonHeader(d, map, nodes); if (d.length > 7) nodes.push(map.node('opaque', `Header data · ${fmtInt(d.length - 7)} B`, 7, d.length - 7)); return nodes; }
  if (p.index < (s.theora?.audioStart ?? 0)) return [];
  return frameNodes(d, map, parseFrameHeader(d));
}

export function theoraPacketSummary(bytes, s, p) {
  if (p.index < (s.theora?.audioStart ?? 0) || !p.complete) return '';
  if (p.length === 0) return 'dropped frame';
  const r = parseFrameHeader(packetPrefix(bytes, p, FRAME_HEADER_BYTES));
  return r.ftype === 0 ? 'keyframe' : r.ftype === 1 ? 'inter frame' : '';
}

export function theoraStreamSummary(s) {
  const id = s.theora?.id;
  if (!id) return '';
  const dur = theoraDuration(s);
  return `${id.picw}×${id.pich} · ${+id.fps.toFixed(3)} fps${dur !== null ? ` · ${dur.toFixed(3)} s` : ''}`;
}

export function theoraDescribe(s) {
  const t = s.theora;
  if (!t) return null;
  return {
    audioPackets: Math.max(0, s.packets.length - t.audioStart),
    vendor: t.vendor, comments: t.comments, channels: null, rate: null,
    detail: t.id ? { ...t.id, colourSpace: COLOUR_SPACE[t.id.cs] ?? 'reserved', pixelFormat: PIXEL_FORMAT[t.id.pf], mix: t.mix, extraHeaders: t.extraHeaders } : null,
    rows: t.id ? theoraRows(t.id) : [],
    mix: t.mix.frames ? {
      title: 'Video frames',
      tables: [{ title: 'Frame type', counts: { keyframes: t.mix.key, 'inter frames': t.mix.inter, 'dropped (empty packet)': t.mix.dropped }, total: t.mix.frames }],
    } : null,
  };
}

function theoraRows(id) {
  return [
    ['Picture', `${fmtInt(id.picw)}×${fmtInt(id.pich)} px${id.picx || id.picy ? ` at (${id.picx}, ${id.picy})` : ''} in a ${fmtInt(id.fmbw * 16)}×${fmtInt(id.fmbh * 16)} frame`],
    ['Frame rate', `${+id.fps.toFixed(3)} fps (${fmtInt(id.frn)}/${fmtInt(id.frd)})`],
    ['Pixel aspect ratio', id.parn && id.pard ? `${id.parn}:${id.pard}` : 'not given'],
    ['Pixel format', PIXEL_FORMAT[id.pf]],
    ['Colour space', COLOUR_SPACE[id.cs] ?? 'reserved'],
    ['Nominal bitrate', id.nombr ? `${fmtInt(id.nombr)} bit/s` : 'not given'],
    ['Quality hint', `${id.qual} of 63`],
    ['Keyframe granule shift', String(id.kfgshift)],
    ['Version', `${id.vmaj}.${id.vmin}.${id.vrev}`],
  ];
}
