// Ogg FLAC codec layer (RFC 9639): the Ogg mapping header with its streaminfo block
// (§10.1, §8.2), one metadata block per header packet (§8), and the header of every audio
// frame (§9.1) with its CRC-8, plus each frame's CRC-16 (§9.3). Subframes are not decoded.
// Pure: no DOM.

import { fmtInt, hexN } from './bytes.js';
import { makeNode, addChild } from './node.js';
import { issue, addIssue, packetData, packetPrefix, PacketMap, be16, be24, be32, be64, decodeUtf8, clip } from './packet.js';
import { parseComments, PICTURE_TYPES, pictureSummary } from './comments.js';
import { checkGranules, checkHeaderGranules, checkHasData, checkFreshPage, checkAlone, firstPageAfter, granuleDuration } from './granule.js';

const SPEC_OGG = 'RFC 9639 §10.1';
const SPEC_META = 'RFC 9639 §8';
const SPEC_BLOCK = 'RFC 9639 §8.1';
const SPEC_STREAMINFO = 'RFC 9639 §8.2';
const SPEC_PADDING = 'RFC 9639 §8.3';
const SPEC_SEEKTABLE = 'RFC 9639 §8.5';
const SPEC_COMMENT = 'RFC 9639 §8.6';
const SPEC_CUESHEET = 'RFC 9639 §8.7';
const SPEC_PICTURE = 'RFC 9639 §8.8';
const SPEC_FRAME = 'RFC 9639 §9.1';
const SPEC_NUMBER = 'RFC 9639 §9.1.5';
const SPEC_UNCOMMON_SIZE = 'RFC 9639 §9.1.6';
const SPEC_CRC8 = 'RFC 9639 §9.1.8';
const SPEC_FOOTER = 'RFC 9639 §9.3';

export const BLOCK_TYPE_NAME = ['Streaminfo', 'Padding', 'Application', 'Seek table', 'Vorbis comment', 'Cuesheet', 'Picture'];
const blockName = t => BLOCK_TYPE_NAME[t] ?? (t === 127 ? 'Forbidden type 127' : `Reserved type ${t}`);
const HEADER_KIND = 'FLAC mapping header';

// ---------------------------------------------------------------- CRCs (§9.1.8, §9.3)

const CRC8 = new Uint8Array(256);
const CRC16 = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  CRC8[i] = c;
  let w = i << 8;
  for (let k = 0; k < 8; k++) w = w & 0x8000 ? ((w << 1) ^ 0x8005) & 0xffff : (w << 1) & 0xffff;
  CRC16[i] = w;
}

/** CRC-8 (polynomial x^8 + x^2 + x + 1, initial 0) of d[start, end). */
export function crc8(d, start, end) {
  let c = 0;
  for (let i = start; i < end; i++) c = CRC8[c ^ d[i]];
  return c;
}

/** CRC-16 (polynomial x^16 + x^15 + x^2 + 1, initial 0) of d[start, end). */
export function crc16(d, start, end) {
  let c = 0;
  for (let i = start; i < end; i++) c = ((c << 8) & 0xffff) ^ CRC16[(c >> 8) ^ d[i]];
  return c;
}

// ---------------------------------------------------------------- frame header (§9.1)

const BLOCK_SIZE = [0, 192, 576, 1152, 2304, 4608, -8, -16, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768];
const RATE = [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000, -1, -2, -3, -4];
const DEPTH = [0, 8, 12, -1, 16, 20, 24, 32];
const CHANNELS = [
  [1, 'mono'], [2, 'left, right'], [3, 'left, right, center'], [4, 'FL, FR, back left, back right'],
  [5, 'FL, FR, FC, back left, back right'], [6, 'FL, FR, FC, LFE, back left, back right'],
  [7, 'FL, FR, FC, LFE, back center, SL, SR'], [8, 'FL, FR, FC, LFE, back left, back right, SL, SR'],
  [2, 'left-side stereo'], [2, 'side-right stereo'], [2, 'mid-side stereo'],
];
/** Short name of a channel assignment, for labels and the summary. */
export function channelCoding(bits) {
  if (bits === 0) return 'mono';
  if (bits === 1) return 'stereo';
  if (bits >= 8 && bits <= 10) return ['left-side', 'side-right', 'mid-side'][bits - 8];
  return bits < 8 ? `${bits + 1} ch` : 'reserved';
}

/**
 * Reads a frame header and checks both CRCs. Offsets are relative to `d` (the packet).
 * Returns { problems: [{severity, message, spec, off, len}], fatal, strategy, blockBits, rateBits,
 * chanBits, depthBits, number, numberLen, blockSize, sizeLen, rate, rateLen, channels, depth,
 * crcOff, headerLen, crc16Ok }. With `footer` false the CRC-16 is not checked (crc16Ok stays
 * null), so `d` need only hold the frame's first HEADER_MAX bytes.
 */
// The longest frame header (4 fixed bytes, a 7-byte coded number, 2-byte uncommon block size and
// sample rate, CRC-8) plus the 2-byte footer: enough for every check but the CRC-16 to come out
// the same as on the whole frame.
const HEADER_MAX = 18;

export function parseFrameHeader(d, footer = true) {
  const r = {
    problems: [], fatal: false, strategy: 0, blockBits: 0, rateBits: 0, chanBits: 0, depthBits: 0,
    number: 0, numberLen: 0, blockSize: 0, sizeLen: 0, rate: 0, rateLen: 0, channels: 0, depth: 0,
    crcOff: -1, headerLen: 0, crc16Ok: null,
  };
  const bad = (message, off, len = 1, spec = SPEC_FRAME, severity = 'error') => r.problems.push({ severity, message, spec, off, len });
  const fatal = (message, off, len, spec) => { bad(message, off, len, spec); r.fatal = true; return r; };
  if (d.length < 6) return fatal(`Audio frame is ${d.length} byte(s): too short for a frame header and footer`, 0, Math.max(1, d.length));
  if (d[0] !== 0xff || (d[1] & 0xfe) !== 0xf8) {
    return fatal(`Audio frame does not start with the frame sync code (0xFFF8 or 0xFFF9): it starts 0x${hexN(be16(d, 0), 4)}`, 0, 2);
  }
  r.strategy = d[1] & 1;
  r.blockBits = d[2] >> 4;
  r.rateBits = d[2] & 15;
  r.chanBits = d[3] >> 4;
  r.depthBits = (d[3] >> 1) & 7;
  if (r.blockBits === 0) bad('Block size bits 0b0000 are reserved', 2, 1, 'RFC 9639 §9.1.1');
  if (r.rateBits === 15) bad('Sample rate bits 0b1111 are forbidden', 2, 1, 'RFC 9639 §9.1.2');
  if (r.chanBits > 10) bad(`Channel bits 0b${r.chanBits.toString(2)} are reserved`, 3, 1, 'RFC 9639 §9.1.3');
  else r.channels = CHANNELS[r.chanBits][0];
  if (r.depthBits === 3) bad('Bit depth bits 0b011 are reserved', 3, 1, 'RFC 9639 §9.1.4');
  else r.depth = DEPTH[r.depthBits];
  if (d[3] & 1) bad('The reserved bit after the bit depth must be 0', 3, 1, 'RFC 9639 §9.1.4');

  // Coded number: UTF-8-like, 1 to 7 bytes (§9.1.5).
  let p = 4;
  const b = d[p];
  let ones = 0;
  while (ones < 8 && (b << ones) & 0x80) ones++;
  if (ones === 1 || ones === 8) return fatal(`Coded number starts with 0x${hexN(b, 2)}, which is not a valid first byte`, p, 1, SPEC_NUMBER);
  const len = ones === 0 ? 1 : ones;
  if (p + len > d.length) return fatal('Frame ends inside its coded number', p, d.length - p, SPEC_NUMBER);
  let n = ones === 0 ? b : b & (0x7f >> ones);
  for (let k = 1; k < len; k++) {
    const c = d[p + k];
    if ((c & 0xc0) !== 0x80) return fatal(`Byte ${k + 1} of the coded number is 0x${hexN(c, 2)}; continuation bytes must be 0b10xxxxxx`, p + k, 1, SPEC_NUMBER);
    n = n * 64 + (c & 0x3f);
  }
  r.number = n;
  r.numberLen = len;
  if (r.strategy === 0 && n > 0x7fffffff) bad(`Frame number ${fmtInt(n)} does not fit in 31 bits`, p, len, SPEC_NUMBER);
  p += len;

  // Uncommon block size and sample rate (§9.1.6, §9.1.7).
  r.blockSize = BLOCK_SIZE[r.blockBits];
  if (r.blockSize < 0) {
    r.sizeLen = -r.blockSize / 8;
    if (p + r.sizeLen > d.length) return fatal('Frame ends inside its uncommon block size', p, d.length - p, SPEC_UNCOMMON_SIZE);
    const v = r.sizeLen === 1 ? d[p] : be16(d, p);
    r.blockSize = v + 1;
    if (v === 65535) bad('Uncommon block size 65536 is forbidden', p, 2, SPEC_UNCOMMON_SIZE);
    p += r.sizeLen;
  }
  r.rate = RATE[r.rateBits];
  if (r.rate < 0 && r.rateBits !== 15) {
    r.rateLen = r.rateBits === 12 ? 1 : 2;
    if (p + r.rateLen > d.length) return fatal('Frame ends inside its uncommon sample rate', p, d.length - p, 'RFC 9639 §9.1.7');
    r.rate = r.rateBits === 12 ? d[p] * 1000 : r.rateBits === 13 ? be16(d, p) : be16(d, p) * 10;
    p += r.rateLen;
  } else if (r.rate < 0) r.rate = 0;

  // CRC-8 of the header, CRC-16 of the frame.
  if (p + 3 > d.length) return fatal('Frame ends before its header CRC-8 and footer CRC-16', p, d.length - p, SPEC_CRC8);
  r.crcOff = p;
  r.headerLen = p + 1;
  const c8 = crc8(d, 0, p);
  if (c8 !== d[p]) bad(`Frame header CRC-8 mismatch: stored 0x${hexN(d[p], 2)}, computed 0x${hexN(c8, 2)}`, p, 1, SPEC_CRC8);
  if (!footer) return r;
  const c16 = crc16(d, 0, d.length - 2);
  r.crc16 = be16(d, d.length - 2);
  r.crc16Computed = c16;
  r.crc16Ok = c16 === r.crc16;
  if (!r.crc16Ok) bad(`Frame CRC-16 mismatch: stored 0x${hexN(r.crc16, 4)}, computed 0x${hexN(c16, 4)} (the frame data is damaged, or the packet holds more or less than one frame)`, d.length - 2, 2, SPEC_FOOTER);
  return r;
}

function frameNodes(d, map, r, info) {
  const out = [];
  // Without the sync code (or room for a header) nothing after it is a frame header field:
  // show the first two bytes and leave the rest unparsed, rather than fields read from noise.
  if (d.length < 6 || d[0] !== 0xff || (d[1] & 0xfe) !== 0xf8) {
    let from = 0;
    if (d.length >= 2 && (d[0] !== 0xff || (d[1] & 0xfe) !== 0xf8)) {
      out.push(map.node('field', 'Sync code', 0, 2, { value: be16(d, 0), display: `0x${hexN(be16(d, 0), 4)} · not a frame sync code (0xFFF8 or 0xFFF9)` }));
      from = 2;
    }
    if (d.length > from) out.push(map.node('unparsed', `Unparsed data · ${fmtInt(d.length - from)} B`, from, d.length - from));
    return out;
  }
  const hdr = map.node('frameHeader', `Frame header · ${r.headerLen || 4} B`, 0, r.headerLen || Math.min(4, d.length));
  out.push(hdr);
  const f = (label, off, len, value, display, extra) => addChild(hdr, map.node('field', label, off, len, { value, display, ...extra }));
  f('Sync code, blocking strategy', 0, 2, be16(d, 0), `0x${hexN(be16(d, 0), 4)} · ${r.strategy ? 'variable' : 'fixed'} block size`, {
    bits: [
      { name: 'sync code', msb: 15, lsb: 1, value: be16(d, 0) >> 1, meaning: (be16(d, 0) >> 1) === 0x7ffc ? 'frame sync code' : 'must be 0b111111111111100' },
      { name: 'blocking strategy', msb: 0, lsb: 0, value: r.strategy, meaning: r.strategy ? 'variable block size: the coded number is a sample number' : 'fixed block size: the coded number is a frame number' },
    ],
  });
  const sizeMeaning = r.blockBits === 6 || r.blockBits === 7 ? `uncommon, stored as ${r.blockBits === 6 ? 8 : 16} bits after the coded number` : r.blockBits === 0 ? 'reserved' : `${fmtInt(BLOCK_SIZE[r.blockBits])} samples`;
  const rateMeaning = r.rateBits === 0 ? 'from the streaminfo block' : r.rateBits === 15 ? 'forbidden'
    : r.rateBits >= 12 ? `uncommon, stored after the ${r.blockBits === 6 || r.blockBits === 7 ? 'block size' : 'coded number'}` : `${fmtInt(RATE[r.rateBits])} Hz`;
  f('Block size, sample rate', 2, 1, d[2], `${fmtInt(r.blockSize)} samples · ${r.rate ? `${fmtInt(r.rate)} Hz` : 'rate from streaminfo'}`, {
    bits: [
      { name: 'block size', msb: 7, lsb: 4, value: r.blockBits, meaning: sizeMeaning },
      { name: 'sample rate', msb: 3, lsb: 0, value: r.rateBits, meaning: rateMeaning },
    ],
  });
  const ch = CHANNELS[r.chanBits];
  f('Channels, bit depth', 3, 1, d[3], `${ch ? `${ch[0]} ch (${ch[1]})` : 'reserved'} · ${r.depth ? `${r.depth}-bit` : r.depthBits === 3 ? 'reserved depth' : `${info?.bps ?? '?'}-bit (from streaminfo)`}`, {
    bits: [
      { name: 'channels', msb: 7, lsb: 4, value: r.chanBits, meaning: ch ? `${ch[0]} channel${ch[0] === 1 ? '' : 's'}: ${ch[1]}` : 'reserved' },
      { name: 'bit depth', msb: 3, lsb: 1, value: r.depthBits, meaning: r.depthBits === 0 ? 'from the streaminfo block' : r.depthBits === 3 ? 'reserved' : `${DEPTH[r.depthBits]} bits per sample` },
      { name: 'reserved', msb: 0, lsb: 0, value: d[3] & 1, meaning: d[3] & 1 ? 'must be 0' : 'zero, as required' },
    ],
  });
  if (r.numberLen) {
    f(r.strategy ? 'Sample number' : 'Frame number', 4, r.numberLen, r.number,
      `${fmtInt(r.number)} (coded in ${r.numberLen} byte${r.numberLen === 1 ? '' : 's'})`);
  }
  let p = 4 + r.numberLen;
  if (r.sizeLen) { f('Uncommon block size', p, r.sizeLen, r.blockSize, `${fmtInt(r.blockSize)} samples (stored as ${fmtInt(r.blockSize - 1)})`); p += r.sizeLen; }
  if (r.rateLen) { f('Uncommon sample rate', p, r.rateLen, r.rate, `${fmtInt(r.rate)} Hz`); p += r.rateLen; }
  if (r.crcOff >= 0) {
    const c = crc8(d, 0, r.crcOff);
    f('CRC-8', r.crcOff, 1, d[r.crcOff], `0x${hexN(d[r.crcOff], 2)} · ${c === d[r.crcOff] ? 'valid' : `mismatch, computed 0x${hexN(c, 2)}`}`);
    const sub = d.length - 2 - r.headerLen;
    if (sub > 0) out.push(map.node('opaque', `Subframes (not decoded) · ${fmtInt(sub)} B`, r.headerLen, sub));
    out.push(map.node('field', 'CRC-16', d.length - 2, 2, {
      value: r.crc16, display: `0x${hexN(r.crc16, 4)} · ${r.crc16Ok ? 'valid' : `mismatch, computed 0x${hexN(r.crc16Computed, 4)}`}`,
    }));
  } else if (d.length > (r.headerLen || 4)) {
    out.push(map.node('unparsed', `Unparsed data · ${fmtInt(d.length - 4)} B`, 4, d.length - 4));
  }
  return out;
}

// ---------------------------------------------------------------- metadata blocks (§8)

/**
 * The 51-byte first packet: mapping signature and version, header packet count, "fLaC",
 * and the streaminfo block. Returns { info, nodes, issues }.
 */
export function parseMappingHeader(d, map) {
  const nodes = [];
  const issues = [];
  const err = (sev, msg, off, len = 1, spec = SPEC_OGG) => issues.push(map.issue(sev, msg, spec, off, len));
  nodes.push(map.node('field', 'Signature', 0, 5, { value: '\x7fFLAC', display: '0x7F "FLAC"' }));
  if (d.length < 13) {
    err('error', `The first FLAC packet is ${d.length} bytes; it needs 51`, 0, d.length);
    return { info: null, nodes, issues };
  }
  const major = d[5], minor = d[6];
  nodes.push(map.node('field', 'Mapping version', 5, 2, { value: `${major}.${minor}`, display: `${major}.${minor}` }));
  if (major !== 1) err('error', `Mapping version ${major}.${minor}: only version 1.0 is defined`, 5, 2);
  else if (minor !== 0) err('info', `Mapping version 1.${minor}: version 1.0 is the one defined`, 5, 2);
  const headerCount = be16(d, 7);
  nodes.push(map.node('field', 'Header packets', 7, 2, {
    value: headerCount, display: headerCount ? `${headerCount} more header packet${headerCount === 1 ? ' follows' : 's follow'}` : '0 (number of header packets not given)',
  }));
  const sig = String.fromCharCode(d[9], d[10], d[11], d[12]);
  nodes.push(map.node('field', 'Native FLAC signature', 9, 4, { value: sig, display: `"${sig}"` }));
  if (sig !== 'fLaC') err('error', `Expected the "fLaC" signature, not "${sig}"`, 9, 4);
  const blk = parseBlock(d, map, 13, true);
  nodes.push(...blk.nodes);
  issues.push(...blk.issues);
  if (blk.type !== 0) err('error', `The first metadata block must be streaminfo, not ${blockName(blk.type)}`, 13, 1, SPEC_META);
  if (blk.end < d.length) {
    nodes.push(map.node('extra', `Extra data · ${fmtInt(d.length - blk.end)} B`, blk.end, d.length - blk.end));
    err('error', `${fmtInt(d.length - blk.end)} byte(s) after the streaminfo block: the first packet must be 51 bytes`, blk.end, d.length - blk.end);
  }
  const info = blk.streaminfo ? { major, minor, headerCount, last: blk.last, ...blk.streaminfo } : null;
  return { info, nodes, issues };
}

/**
 * One metadata block at `off` (its 4-byte header). Returns { type, last, end, nodes, issues }
 * and, by type: streaminfo, comment ({vendor, comments}), picture, seekPoints.
 */
export function parseBlock(d, map, off, nested = false) {
  const nodes = [];
  const issues = [];
  const out = { type: -1, last: false, end: d.length, nodes, issues };
  const err = (sev, msg, o, len = 1, spec = SPEC_BLOCK) => issues.push(map.issue(sev, msg, spec, o, len));
  if (off + 4 > d.length) {
    err('error', 'Packet ends inside the metadata block header', off, d.length - off);
    return out;
  }
  const h = be32(d, off);
  const last = h >>> 31, type = (h >>> 24) & 0x7f, length = h & 0xffffff;
  Object.assign(out, { type, last: !!last });
  const header = map.node('field', 'Metadata block header', off, 4, {
    value: h, display: `${blockName(type)}, ${fmtInt(length)} bytes${last ? ', last block' : ''}`,
    bits: [
      { name: 'last', msb: 31, lsb: 31, value: last, meaning: last ? 'last metadata block' : 'more metadata blocks follow' },
      { name: 'type', msb: 30, lsb: 24, value: type, meaning: blockName(type) },
      { name: 'length', msb: 23, lsb: 0, value: length, meaning: `${fmtInt(length)} bytes after this header` },
    ],
  });
  const start = off + 4;
  let end = start + length;
  if (end > d.length) {
    err('error', `Block length ${fmtInt(length)} runs past the end of the packet (${fmtInt(d.length - start)} bytes left)`, off + 1, 3);
    end = d.length;
  } else if (!nested && end < d.length) {
    err('warning', `${fmtInt(d.length - end)} byte(s) after the metadata block: each header packet holds one block`, end, d.length - end, SPEC_OGG);
  }
  out.end = end;
  const content = [];
  const body = d.subarray(0, end);
  if (type === 127) err('error', 'Metadata block type 127 is forbidden', off, 1);
  else if (type > 6) err('info', `Reserved metadata block type ${type}: its content is not known`, off, 1);
  const decoders = [streaminfoNodes, paddingNodes, applicationNodes, seektableNodes, commentNodes, cuesheetNodes, pictureNodes];
  if (decoders[type]) decoders[type](body, map, start, content, issues, out);
  else if (length) content.push(map.node('opaque', `Block data · ${fmtInt(end - start)} B`, start, end - start));

  if (nested) {
    const blockNode = map.node('flacBlock', `${blockName(type)} block · ${fmtInt(4 + length)} B`, off, end - off);
    addChild(blockNode, header);
    for (const c of content) addChild(blockNode, c);
    nodes.push(blockNode);
  } else {
    nodes.push(header, ...content);
  }
  return out;
}

function streaminfoNodes(d, map, s, nodes, issues, out) {
  const err = (sev, msg, o, len) => issues.push(map.issue(sev, msg, SPEC_STREAMINFO, o, len));
  if (d.length - s < 34) {
    err('error', `Streaminfo block is ${d.length - s} bytes; it needs 34`, s, Math.max(1, d.length - s));
    return;
  }
  const f = (label, off, len, value, display, extra) => { const n = map.node('field', label, off, len, { value, display, ...extra }); nodes.push(n); return n; };
  const minBlock = be16(d, s), maxBlock = be16(d, s + 2), minFrame = be24(d, s + 4), maxFrame = be24(d, s + 7);
  const packed = be64(d, s + 10);
  const rate = Number(packed >> 44n), channels = Number((packed >> 41n) & 7n) + 1, bps = Number((packed >> 36n) & 31n) + 1;
  const totalSamples = Number(packed & 0xfffffffffn);
  const md5 = Array.from(d.subarray(s + 18, s + 34), x => hexN(x, 2)).join('').toLowerCase();
  const frame = v => (v ? `${fmtInt(v)} bytes` : '0 (not known)');
  f('Minimum block size', s, 2, minBlock, `${fmtInt(minBlock)} samples`);
  f('Maximum block size', s + 2, 2, maxBlock, `${fmtInt(maxBlock)} samples`);
  f('Minimum frame size', s + 4, 3, minFrame, frame(minFrame));
  f('Maximum frame size', s + 7, 3, maxFrame, frame(maxFrame));
  const pk = f('Sample rate, channels, bit depth, total samples', s + 10, 8, packed,
    `${fmtInt(rate)} Hz, ${channels} ch, ${bps}-bit, ${totalSamples ? fmtInt(totalSamples) : 'unknown'} samples`, {
      bits: [
        { name: 'sample rate', msb: 63, lsb: 44, value: rate, meaning: `${fmtInt(rate)} Hz` },
        { name: 'channels − 1', msb: 43, lsb: 41, value: channels - 1, meaning: `${channels} channel${channels === 1 ? '' : 's'}` },
        { name: 'bits per sample − 1', msb: 40, lsb: 36, value: bps - 1, meaning: `${bps} bits per sample` },
        { name: 'total samples', msb: 35, lsb: 0, value: totalSamples, meaning: totalSamples ? `${fmtInt(totalSamples)} interchannel samples` : 'not known' },
      ],
    });
  addChild(pk, map.node('field', 'Sample rate', s + 10, 3, { value: rate, display: `${fmtInt(rate)} Hz (20 bits)` }));
  addChild(pk, map.node('field', 'Channels', s + 12, 1, { value: channels, display: `${channels} (3 bits, stored as ${channels - 1})` }));
  addChild(pk, map.node('field', 'Bits per sample', s + 12, 2, { value: bps, display: `${bps} (5 bits, stored as ${bps - 1})` }));
  addChild(pk, map.node('field', 'Total samples', s + 13, 5, { value: totalSamples, display: totalSamples ? `${fmtInt(totalSamples)} (36 bits)` : '0: not known' }));
  f('MD5 checksum', s + 18, 16, md5, /^0+$/.test(md5) ? 'all zero: not known' : md5);

  if (minBlock < 16 || maxBlock < 16) err('error', `Block sizes must be 16 to 65535, not ${fmtInt(minBlock)} and ${fmtInt(maxBlock)}`, s, 4);
  else if (minBlock > maxBlock) err('error', `Minimum block size ${fmtInt(minBlock)} is larger than the maximum, ${fmtInt(maxBlock)}`, s, 4);
  if (minFrame && maxFrame && minFrame > maxFrame) err('warning', `Minimum frame size ${fmtInt(minFrame)} is larger than the maximum, ${fmtInt(maxFrame)}`, s + 4, 6);
  if (!rate) err('warning', 'Sample rate is 0: allowed only when the stream holds no audio', s + 10, 3);
  if (bps < 4) err('error', `${bps} bits per sample: FLAC supports 4 to 32`, s + 12, 2);
  out.streaminfo = { minBlock, maxBlock, minFrame, maxFrame, rate, channels, bps, totalSamples, md5 };
}

function paddingNodes(d, map, s, nodes, issues) {
  const n = d.length - s;
  if (!n) return;
  nodes.push(map.node('padding', `Padding · ${fmtInt(n)} B`, s, n));
  for (let i = s; i < d.length; i++) {
    if (d[i]) { issues.push(map.issue('error', `Padding must be zero bits; byte ${fmtInt(i - s)} is 0x${hexN(d[i], 2)}`, SPEC_PADDING, i, 1)); break; }
  }
}

function applicationNodes(d, map, s, nodes, issues) {
  if (d.length - s < 4) {
    issues.push(map.issue('error', 'Application block is shorter than its 4-byte application ID', 'RFC 9639 §8.4', s, Math.max(1, d.length - s)));
    return;
  }
  const id = be32(d, s);
  const text = String.fromCharCode(...d.subarray(s, s + 4));
  const printable = /^[\x20-\x7e]{4}$/.test(text);
  nodes.push(map.node('field', 'Application ID', s, 4, { value: id, display: `0x${hexN(id)}${printable ? ` ("${text}")` : ''}` }));
  if (d.length > s + 4) nodes.push(map.node('opaque', `Application data · ${fmtInt(d.length - s - 4)} B`, s + 4, d.length - s - 4));
}

function seektableNodes(d, map, s, nodes, issues, out) {
  const len = d.length - s;
  const count = Math.floor(len / 18);
  if (len % 18) issues.push(map.issue('error', `Seek table length ${fmtInt(len)} is not a multiple of 18 bytes`, SPEC_SEEKTABLE, s, len));
  const PLACEHOLDER = 0xffffffffffffffffn;
  const list = map.node('seekTable', `Seek points (${fmtInt(count)})`, s, count * 18);
  nodes.push(list);
  let prev = -1n, placeholder = false, reported = false;
  for (let i = 0; i < count; i++) {
    const o = s + i * 18;
    const sample = be64(d, o), offset = be64(d, o + 8), samples = be16(d, o + 16);
    const isPh = sample === PLACEHOLDER;
    const pt = map.node('seekPoint', isPh ? `Seek point ${i} · placeholder` : `Seek point ${i} · sample ${sample}`, o, 18, {
      value: sample, display: isPh ? 'placeholder (ignored by decoders)' : `sample ${sample} → frame at byte ${offset} of the native stream, ${fmtInt(samples)} samples`,
    });
    addChild(pt, map.node('field', 'Sample number', o, 8, { value: sample, display: isPh ? '0xFFFFFFFFFFFFFFFF (placeholder)' : String(sample) }));
    addChild(pt, map.node('field', 'Byte offset', o + 8, 8, { value: offset, display: `${offset} (from the first frame header of the unmuxed stream)` }));
    addChild(pt, map.node('field', 'Frame samples', o + 16, 2, { value: samples, display: fmtInt(samples) }));
    addChild(list, pt);
    if (reported) continue;
    if (isPh) placeholder = true;
    else if (placeholder) { issues.push(map.issue('error', `Seek point ${i} follows a placeholder: placeholders must all come at the end`, SPEC_SEEKTABLE, o, 8)); reported = true; }
    else if (sample <= prev) { issues.push(map.issue('error', `Seek point ${i} (sample ${sample}) is not above the previous one (${prev}): points must be sorted and unique`, SPEC_SEEKTABLE, o, 8)); reported = true; }
    if (!isPh) prev = sample;
  }
  out.seekPoints = count;
}

function commentNodes(d, map, s, nodes, issues, out) {
  const c = parseComments(d, s, map, { spec: SPEC_COMMENT, nameMax: 0x7e });
  nodes.push(...c.nodes);
  issues.push(...c.issues);
  if (!c.truncated && c.end < d.length) {
    nodes.push(map.node('extra', `Extra data · ${fmtInt(d.length - c.end)} B`, c.end, d.length - c.end));
    issues.push(map.issue('warning', `${fmtInt(d.length - c.end)} byte(s) after the last comment, inside the block`, SPEC_COMMENT, c.end, d.length - c.end));
  }
  out.comment = { vendor: c.vendor, comments: c.comments };
}

function cuesheetNodes(d, map, s, nodes, issues) {
  const err = (sev, msg, o, len = 1) => issues.push(map.issue(sev, msg, SPEC_CUESHEET, o, len));
  if (d.length - s < 396) { err('error', `Cuesheet block is ${fmtInt(d.length - s)} bytes; its fixed part needs 396`, s, Math.max(1, d.length - s)); return; }
  const f = (parent, label, off, len, value, display) => { const n = map.node('field', label, off, len, { value, display }); if (parent) addChild(parent, n); else nodes.push(n); return n; };
  const ascii = (o, n) => String.fromCharCode(...d.subarray(o, o + n)).replace(/\0+$/, '');
  const catalog = ascii(s, 128);
  f(null, 'Media catalog number', s, 128, catalog, catalog ? `"${clip(catalog, 140)}"` : '(empty)');
  const leadIn = be64(d, s + 128);
  f(null, 'Lead-in samples', s + 128, 8, leadIn, String(leadIn));
  const cd = d[s + 136] >> 7;
  f(null, 'CD-DA flag', s + 136, 1, cd, cd ? '1 · corresponds to a Compact Disc' : '0 · not a CD-DA cuesheet');
  if ((d[s + 136] & 0x7f) || d.subarray(s + 137, s + 395).some(x => x)) err('error', 'Reserved bits after the CD-DA flag must be zero', s + 136, 259);
  const trackCount = d[s + 395];
  f(null, 'Number of tracks', s + 395, 1, trackCount, String(trackCount));
  if (!trackCount) err('error', 'A cuesheet needs at least one track (the lead-out track)', s + 395);
  const list = makeNode('cueTracks', `Tracks (${trackCount})`, []);
  let p = s + 396;
  for (let t = 0; t < trackCount; t++) {
    if (p + 36 > d.length) { err('error', `Block ends inside track ${t + 1} of ${trackCount}`, p, Math.max(1, d.length - p)); break; }
    const num = d[p + 8];
    const isrc = ascii(p + 9, 12);
    const flags = d[p + 21];
    const indexCount = d[p + 35];
    const size = 36 + indexCount * 12;
    const leadOut = t === trackCount - 1;
    const tn = map.node('cueTrack', `Track ${num}${leadOut ? ' (lead-out)' : ''} · ${indexCount} index point${indexCount === 1 ? '' : 's'}`, p, Math.min(size, d.length - p));
    f(tn, 'Track offset', p, 8, be64(d, p), `${be64(d, p)} samples`);
    f(tn, 'Track number', p + 8, 1, num, String(num));
    f(tn, 'ISRC', p + 9, 12, isrc, isrc ? `"${isrc}"` : '(none)');
    f(tn, 'Track type, pre-emphasis', p + 21, 1, flags, `${flags & 0x80 ? 'non-audio' : 'audio'}, ${flags & 0x40 ? 'pre-emphasis' : 'no pre-emphasis'}`);
    f(tn, 'Number of index points', p + 35, 1, indexCount, String(indexCount));
    if (num === 0) err('error', 'Track number 0 is not allowed', p + 8);
    if (leadOut && num !== (cd ? 170 : 255)) err('error', `The lead-out track number must be ${cd ? '170 (CD-DA)' : '255'}, not ${num}`, p + 8);
    if (leadOut && indexCount) err('error', 'The lead-out track must have no index points', p + 35);
    if (!leadOut && !indexCount) err('error', `Track ${num} has no index points; every track but the lead-out needs one`, p + 35);
    if ((flags & 0x3f) || d.subarray(p + 22, p + 35).some(x => x)) err('error', `Reserved bits of track ${num} must be zero`, p + 21, 14);
    for (let k = 0; k < indexCount; k++) {
      const o = p + 36 + k * 12;
      if (o + 12 > d.length) { err('error', `Block ends inside index point ${k} of track ${num}`, o, Math.max(1, d.length - o)); break; }
      f(tn, `Index point ${d[o + 8]}`, o, 12, be64(d, o), `${be64(d, o)} samples from the track offset`);
    }
    addChild(list, tn);
    p += size;
  }
  list.ranges = map.ranges(s + 396, Math.min(p, d.length) - s - 396);
  nodes.push(list);
}

function pictureNodes(d, map, s, nodes, issues, out) {
  const err = (sev, msg, o, len = 4) => issues.push(map.issue(sev, msg, SPEC_PICTURE, o, len));
  const f = (label, off, len, value, display) => nodes.push(map.node('field', label, off, len, { value, display }));
  let p = s;
  const need = (n, what) => { if (p + n > d.length) { err('error', `Block ends inside the picture ${what}`, p, Math.max(1, d.length - p)); return false; } return true; };
  if (!need(8, 'type and media type length')) return;
  const type = be32(d, p);
  f('Picture type', p, 4, type, `${type} · ${PICTURE_TYPES[type] ?? 'reserved'}`);
  if (type > 20) err('warning', `Picture type ${type} is reserved`, p);
  const mimeLen = be32(d, p + 4);
  f('Media type length', p + 4, 4, mimeLen, `${fmtInt(mimeLen)} bytes`);
  p += 8;
  if (!need(mimeLen + 4, 'media type')) return;
  const mime = String.fromCharCode(...d.subarray(p, p + mimeLen));
  f('Media type', p, mimeLen, mime, mime === '-->' ? '"-->" (the data is a URI)' : `"${clip(mime, 100)}"`);
  if (!/^[\x20-\x7e]*$/.test(mime)) err('warning', 'Media type must be printable ASCII (0x20–0x7E)', p, mimeLen);
  p += mimeLen;
  const descLen = be32(d, p);
  f('Description length', p, 4, descLen, `${fmtInt(descLen)} bytes`);
  p += 4;
  if (!need(descLen + 20, 'description')) return;
  const desc = decodeUtf8(d.subarray(p, p + descLen));
  f('Description', p, descLen, desc.text, `"${clip(desc.text)}"`);
  if (!desc.ok) err('warning', 'Picture description is not valid UTF-8', p, descLen);
  p += descLen;
  const width = be32(d, p), height = be32(d, p + 4), depth = be32(d, p + 8), colours = be32(d, p + 12), dataLength = be32(d, p + 16);
  f('Width', p, 4, width, `${fmtInt(width)} px`);
  f('Height', p + 4, 4, height, `${fmtInt(height)} px`);
  f('Colour depth', p + 8, 4, depth, `${depth} bits per pixel`);
  f('Number of colours', p + 12, 4, colours, colours ? fmtInt(colours) : '0 (not indexed)');
  f('Picture data length', p + 16, 4, dataLength, `${fmtInt(dataLength)} bytes`);
  p += 20;
  const avail = d.length - p;
  if (dataLength > avail) err('error', `Picture data length (${fmtInt(dataLength)}) runs past the end of the block (${fmtInt(avail)} bytes left)`, p - 4);
  const n = Math.min(dataLength, avail);
  if (n) nodes.push(map.node('opaque', mime === '-->' ? `URI "${clip(String.fromCharCode(...d.subarray(p, p + Math.min(n, 200))), 100)}"` : `Picture data (not decoded) · ${fmtInt(n)} B`, p, n));
  if (dataLength < avail) err('warning', `${fmtInt(avail - dataLength)} byte(s) after the picture data, inside the block`, p + n, avail - dataLength);
  out.picture = { type, mime, description: desc.text, width, height, depth, colours, dataLength };
}

// ---------------------------------------------------------------- stream analysis

const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };
const isFrameStart = (bytes, p) => p.length >= 2 && bytes[p.ranges[0][0]] === 0xff && (packetHead2(bytes, p) & 0xfe) === 0xf8;
function packetHead2(bytes, p) {
  const [o, l] = p.ranges[0];
  return l >= 2 ? bytes[o + 1] : bytes[p.ranges[1][0]];
}

/**
 * Checks an Ogg FLAC stream once, at parse time: the mapping header, every header packet's
 * metadata block, page placement and granules, and the header and CRCs of every audio
 * frame. Sets `s.flac`.
 */
export function* analyzeFlac(bytes, s) {
  const pk = s.packets;
  const f = {
    info: null, audioStart: 0, blocks: {}, vendor: null, comments: [], pictures: [],
    lastGranule: null, startGranule: 0n, pageSamples: null, samples: 0,
    mix: { blockSize: {}, coding: {}, frames: 0 }, strategy: null,
  };
  s.flac = f;
  if (!pk.length) return;

  const p0 = pk[0];
  p0.kind = HEADER_KIND;
  const r0 = parseMappingHeader(packetData(bytes, p0), new PacketMap(p0));
  f.info = r0.info;
  for (const x of r0.issues) addIssue(p0, x);
  checkAlone(s, SPEC_OGG, 'first FLAC packet (mapping header and streaminfo)');

  // Header packets: one metadata block each.
  const count = r0.info?.headerCount ?? 0;
  let lastFlag = r0.info?.last ?? false;
  let i = 1;
  const at = p => p.ranges[0]?.[0] ?? p.firstPage.offset;
  for (; i < pk.length; i++) {
    const p = pk[i];
    const frame = isFrameStart(bytes, p);
    if (count > 0 ? i > count : frame || lastFlag) break;
    if (frame) {
      s.issues.push(issue('error', `The mapping header announces ${count} header packets, but packet ${i} is an audio frame`, SPEC_OGG, at(p), 2));
      break;
    }
    if (lastFlag) addIssue(pk[i - 1], issue('warning', `The previous metadata block is marked as the last one, but header packet ${i} follows`, SPEC_BLOCK, at(pk[i - 1]), 1));
    if (!p.complete || !p.length) { lastFlag = false; continue; }
    const r = parseBlock(packetData(bytes, p), new PacketMap(p), 0);
    p.kind = `${blockName(r.type)} block`;
    for (const x of r.issues) addIssue(p, x);
    lastFlag = r.last;
    f.blocks[r.type] = (f.blocks[r.type] || 0) + 1;
    if (i === 1 && r.type !== 4) addIssue(p, issue('warning', `The first header packet after the streaminfo should be a Vorbis comment block, not ${blockName(r.type)}`, SPEC_OGG, at(p), 1));
    if (r.type === 0) addIssue(p, issue('error', 'A second streaminfo block: there must be only one', SPEC_STREAMINFO, at(p), 1));
    if (r.type === 4 && f.blocks[4] > 1) addIssue(p, issue('error', 'A second Vorbis comment block: a FLAC stream must not have more than one', SPEC_COMMENT, at(p), 1));
    if (r.type === 3 && f.blocks[3] > 1) addIssue(p, issue('error', 'A second seek table block: there must not be more than one', SPEC_SEEKTABLE, at(p), 1));
    if (r.comment && f.vendor === null) { f.vendor = r.comment.vendor; f.comments = r.comment.comments; }
    if (r.picture) f.pictures.push(r.picture);
  }
  f.audioStart = i;
  if (count > 0 && i <= count) {
    const last = s.pages.at(-1);
    s.issues.push(issue('error', `The mapping header announces ${count} header packets after it, but only ${i - 1} came before ${i < pk.length ? 'the audio' : 'the end of the stream'}`, SPEC_OGG, last.offset, last.length));
  } else if (i > 1 && !lastFlag && i < pk.length) {
    addIssue(pk[i - 1], issue('warning', 'The last header packet\'s metadata block is not marked as the last one', SPEC_BLOCK, at(pk[i - 1]), 1));
  }
  checkHeaderGranules(s, i, 'error', SPEC_OGG);
  checkFreshPage(s, i, SPEC_OGG);
  checkHasData(s, i, SPEC_OGG);

  // Audio frames.
  const n = s.pages.length;
  const pageSamples = new Float64Array(n);
  const unknown = new Uint8Array(n);
  f.pageSamples = pageSamples;
  const info = f.info;
  const once = new Map();   // first frame of each kind of repeated finding, with a count
  const note = (key, p, sev, msg, spec, off, len) => {
    const o = once.get(key);
    if (o) { o.n++; return; }
    const x = issue(sev, msg, spec, off, len);
    addIssue(p, x);
    once.set(key, { x, n: 1 });
  };
  let expect = null;   // expected coded number of the next frame
  let prevRate = info?.rate, prevCh = info?.channels, prevDepth = info?.bps;
  let anyUnknown = false;
  for (let k = i; k < pk.length; k++) {
    if (k % 256 === 0) yield k / pk.length;   // progress for parseOggAsync (D58)
    const p = pk[k];
    p.kind = null;
    const pageAt = p.lastPage.streamIndex;
    if (!p.complete) { unknown[pageAt] = 1; anyUnknown = true; expect = null; continue; }
    const map = new PacketMap(p);
    if (p.length === 0) {
      addIssue(p, issue('error', 'Audio packet is empty: each audio packet holds one FLAC frame', SPEC_OGG, p.lastPage.offset, 1));
      unknown[pageAt] = anyUnknown = 1;
      continue;
    }
    const d = packetData(bytes, p);
    const r = parseFrameHeader(d);
    for (const x of r.problems) addIssue(p, map.issue(x.severity, x.message, x.spec, x.off, x.len));
    if (r.fatal) { unknown[pageAt] = 1; anyUnknown = true; expect = null; continue; }
    const isLast = k === pk.length - 1;
    pageSamples[pageAt] += r.blockSize;
    f.samples += r.blockSize;
    f.mix.frames++;
    bump(f.mix.blockSize, r.blockSize);
    bump(f.mix.coding, channelCoding(r.chanBits));

    if (f.strategy === null) f.strategy = r.strategy;
    else if (r.strategy !== f.strategy) addIssue(p, map.issue('error', `Blocking strategy changes to ${r.strategy ? 'variable' : 'fixed'}: it must not change within a stream`, SPEC_FRAME, 1, 1));
    if (expect !== null && r.number !== expect) {
      addIssue(p, map.issue('warning', `${r.strategy ? 'Sample' : 'Frame'} number is ${fmtInt(r.number)}; ${fmtInt(expect)} was expected after the previous frame`, SPEC_NUMBER, 4, r.numberLen));
    }
    expect = r.number + (r.strategy ? r.blockSize : 1);
    if (info) {
      if (r.blockSize > info.maxBlock) note('max', p, 'error', `Block size ${fmtInt(r.blockSize)} is above the streaminfo maximum (${fmtInt(info.maxBlock)})`, SPEC_STREAMINFO, map.at(2), 1);
      else if (r.blockSize < info.minBlock && !isLast) note('min', p, 'warning', `Block size ${fmtInt(r.blockSize)} is below the streaminfo minimum (${fmtInt(info.minBlock)}), and this is not the last frame`, SPEC_STREAMINFO, map.at(2), 1);
      if (r.blockSize < 16 && !isLast) note('tiny', p, 'error', `Block size ${r.blockSize}: sizes below 16 are only allowed for the last frame`, SPEC_UNCOMMON_SIZE, map.at(2), 1);
      if (info.maxFrame && p.length > info.maxFrame) note('maxFrame', p, 'warning', `Frame is ${fmtInt(p.length)} bytes, above the streaminfo maximum frame size (${fmtInt(info.maxFrame)})`, SPEC_STREAMINFO, map.at(0), 1);
      else if (info.minFrame && p.length < info.minFrame) note('minFrame', p, 'warning', `Frame is ${fmtInt(p.length)} bytes, below the streaminfo minimum frame size (${fmtInt(info.minFrame)})`, SPEC_STREAMINFO, map.at(0), 1);
    }
    // Property changes: report where they change, not on every frame.
    const rate = r.rate || info?.rate, ch = r.channels, depth = r.depth || info?.bps;
    if (rate && prevRate !== undefined && rate !== prevRate) addIssue(p, map.issue('warning', `Sample rate changes from ${fmtInt(prevRate)} to ${fmtInt(rate)} Hz: a property change should start a new chain link`, SPEC_OGG, 2, 1));
    if (ch && prevCh !== undefined && ch !== prevCh) addIssue(p, map.issue('warning', `Channel count changes from ${prevCh} to ${ch}: a property change should start a new chain link`, SPEC_OGG, 3, 1));
    if (depth && prevDepth !== undefined && depth !== prevDepth) addIssue(p, map.issue('warning', `Bit depth changes from ${prevDepth} to ${depth}: a property change should start a new chain link`, SPEC_OGG, 3, 1));
    if (rate) prevRate = rate;
    if (ch) prevCh = ch;
    if (depth) prevDepth = depth;
  }
  for (const { x, n: c } of once.values()) if (c > 1) x.message += ` (and ${fmtInt(c - 1)} more frame${c === 2 ? '' : 's'} like it)`;

  const g = checkGranules(s, firstPageAfter(s, i), pageSamples, unknown, { spec: SPEC_OGG, mismatch: 'warning', below: 'warning', negative: 'error' });
  f.lastGranule = g.lastGranule;
  f.startGranule = g.startGranule;
  // Streaminfo's total sample count against the granules, for a complete, well-formed stream.
  if (info?.totalSamples && f.lastGranule !== null && !anyUnknown) {
    const span = Number(f.lastGranule - f.startGranule);
    if (span !== info.totalSamples && s.eos) {
      const last = s.pages.at(-1);
      s.issues.push(issue('warning', `Streaminfo gives ${fmtInt(info.totalSamples)} total samples, but the granule positions give ${fmtInt(span)}`, SPEC_STREAMINFO, last.offset + 6, 8));
    }
  }
}

/** Duration in seconds: (last granule − start) / sample rate. */
export function flacDuration(s) {
  const f = s.flac;
  return f?.info ? granuleDuration(f.lastGranule, f.startGranule, f.info.rate) : null;
}

/** Samples in an audio packet (its frame's block size), or 0. */
export function flacPacketSamples(bytes, s, p) {
  if (p.index < (s.flac?.audioStart ?? 1) || !p.complete || p.length < 6) return 0;
  // Called for every packet when times are worked out: skip the frame-wide CRC-16 and the copy.
  const r = parseFrameHeader(packetPrefix(bytes, p, HEADER_MAX), false);
  return r.fatal ? 0 : r.blockSize;
}

export function flacPacketChildren(bytes, s, p) {
  if (p.length === 0) return [];
  const d = packetData(bytes, p);
  const map = new PacketMap(p);
  if (p.index === 0) return parseMappingHeader(d, map).nodes;
  if (p.index < (s.flac?.audioStart ?? 1)) return parseBlock(d, map, 0).nodes;
  if (!p.complete) return [map.node('unparsed', `Incomplete packet · ${fmtInt(p.length)} B`, 0, p.length)];
  return frameNodes(d, map, parseFrameHeader(d), s.flac?.info);
}

export function flacPacketSummary(bytes, s, p) {
  if (p.index < (s.flac?.audioStart ?? 1) || !p.complete || p.length < 6) return '';
  const r = parseFrameHeader(packetData(bytes, p));
  if (r.fatal) return '';
  return `${fmtInt(r.blockSize)} samples · ${channelCoding(r.chanBits)}${r.crc16Ok === false ? ' · bad CRC' : ''}`;
}

export function flacStreamSummary(s) {
  const info = s.flac?.info;
  if (!info) return '';
  const dur = flacDuration(s);
  return `${info.channels} ch · ${fmtInt(info.rate)} Hz · ${info.bps}-bit${dur !== null ? ` · ${dur.toFixed(3)} s` : ''}`;
}

/** Codec facts for the summary (summary.js). */
export function flacDescribe(s) {
  const f = s.flac, info = f?.info;
  if (!f) return null;
  return {
    audioPackets: Math.max(0, s.packets.length - f.audioStart),
    vendor: f.vendor, comments: f.comments,
    channels: info?.channels ?? null, rate: info?.rate ?? null,
    detail: info ? {
      bps: info.bps, minBlock: info.minBlock, maxBlock: info.maxBlock, minFrame: info.minFrame, maxFrame: info.maxFrame,
      totalSamples: info.totalSamples, md5: info.md5, version: `${info.major}.${info.minor}`,
      blocks: f.blocks, pictures: f.pictures, mix: f.mix, strategy: f.strategy,
    } : null,
    rows: info ? flacRows(f, info) : [],
    mix: f.mix.frames ? {
      title: 'Audio frames by frame header',
      tables: [
        { title: 'Block size', counts: f.mix.blockSize, total: f.mix.frames, name: k => `${fmtInt(Number(k))} samples` },
        { title: 'Channel coding', counts: f.mix.coding, total: f.mix.frames },
      ],
    } : null,
  };
}

function flacRows(f, info) {
  const range = (a, b, unit) => (a === b ? `${fmtInt(a)} ${unit}` : `${fmtInt(a)} to ${fmtInt(b)} ${unit}`);
  const blocks = Object.entries(f.blocks).map(([t, n]) => `${BLOCK_TYPE_NAME[t] ?? `type ${t}`}${n > 1 ? ` × ${n}` : ''}`).join(', ');
  return [
    ['Channels', String(info.channels)],
    ['Sample rate', `${fmtInt(info.rate)} Hz`],
    ['Bits per sample', String(info.bps)],
    ['Block size', `${range(info.minBlock, info.maxBlock, 'samples')}${f.strategy === null ? '' : f.strategy ? ' (variable)' : ' (fixed)'}`],
    info.minFrame || info.maxFrame ? ['Frame size', info.minFrame && info.maxFrame ? range(info.minFrame, info.maxFrame, 'bytes')
      : `${info.minFrame ? fmtInt(info.minFrame) : 'unknown'} to ${info.maxFrame ? fmtInt(info.maxFrame) : 'unknown'} bytes`] : null,
    ['Total samples', info.totalSamples ? fmtInt(info.totalSamples) : 'not given'],
    ['MD5', /^0+$/.test(info.md5) ? 'not given' : info.md5],
    ['Mapping version', `${info.major}.${info.minor}`],
    ['Metadata blocks', `Streaminfo${blocks ? `, ${blocks}` : ''}`],
    ...f.pictures.map(pic => ['Picture', pictureSummary(pic)]),
  ];
}
