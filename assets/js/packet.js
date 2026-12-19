// Shared helpers for the codec layer: issues, packet bytes, and the mapping from
// packet-relative offsets to file byte ranges (a packet can span several pages).
// Pure: no DOM.

import { makeNode, mergeRanges } from './node.js';

export const FLAG_CONTINUED = 1, FLAG_BOS = 2, FLAG_EOS = 4;

export function issue(severity, message, spec, offset, length = 1, field = undefined) {
  return { severity, message, spec, offset, length, field };
}

// Most packets have no issues: share one frozen empty list rather than allocate one each.
export const NO_ISSUES = Object.freeze([]);

/** True for a granule position below 0 other than -1 ("no packet completes on this page"). */
export const isNegativeGranule = g => g < -1n;

/** The 64-bit field as stored, for showing a negative granule position: "0xFFFFFFFFF248F1FF". */
export const granuleHex = g => `0x${BigInt.asUintN(64, g).toString(16).toUpperCase().padStart(16, '0')}`;

export function addIssue(obj, i) {
  if (obj.issues === NO_ISSUES) obj.issues = [];
  obj.issues.push(i);
}

/** A packet's bytes as one Uint8Array: a view when it sits in one piece, otherwise a copy. */
export function packetData(bytes, packet) {
  const rs = packet.ranges;
  if (rs.length === 1) return bytes.subarray(rs[0][0], rs[0][0] + rs[0][1]);
  const out = new Uint8Array(packet.length);
  let k = 0;
  for (const [o, l] of rs) { out.set(bytes.subarray(o, o + l), k); k += l; }
  return out;
}

/**
 * The first `n` bytes of a packet (fewer if it is shorter): a view when they sit in its first
 * piece, otherwise a small copy. For reading a header without copying a large packet.
 */
export function packetPrefix(bytes, packet, n) {
  n = Math.min(n, packet.length);
  const rs = packet.ranges;
  if (!rs.length || rs[0][1] >= n) return rs.length ? bytes.subarray(rs[0][0], rs[0][0] + n) : new Uint8Array(0);
  const out = new Uint8Array(n);
  let k = 0;
  for (const [o, l] of rs) {
    const take = Math.min(l, n - k);
    out.set(bytes.subarray(o, o + take), k);
    k += take;
    if (k === n) break;
  }
  return out;
}

/** Maps offsets inside a packet to file offsets. */
export class PacketMap {
  constructor(packet) {
    this.packet = packet;
    this.pieces = packet.ranges;   // [[fileOffset, length], ...] in packet order
  }

  /** File ranges covering packet bytes [off, off + len). */
  ranges(off, len) {
    const out = [];
    let start = 0;
    for (const [o, l] of this.pieces) {
      const end = start + l;
      const a = Math.max(off, start), b = Math.min(off + len, end);
      if (a < b) out.push([o + a - start, b - a]);
      start = end;
      if (start >= off + len) break;
    }
    return mergeRanges(out);
  }

  /** File offset of packet byte `off` (or of the packet's end, if `off` is past it). */
  at(off) {
    let start = 0;
    for (const [o, l] of this.pieces) {
      if (off < start + l) return o + off - start;
      start += l;
    }
    const last = this.pieces.at(-1);
    return last ? last[0] + last[1] : this.packet.firstPage.offset;
  }

  /**
   * An issue on packet bytes [off, off + len). Its file span is clipped to the first
   * piece, so that it lands on a node that covers it and a click on it selects that node.
   */
  issue(severity, message, spec, off, len = 1) {
    const r = this.ranges(off, Math.max(1, len));
    if (!r.length) return issue(severity, message, spec, this.at(off), 1);
    return issue(severity, message, spec, r[0][0], r[0][1]);
  }

  /** A node over packet bytes [off, off + len). */
  node(type, label, off, len, extra = {}) {
    return makeNode(type, label, this.ranges(off, len), extra);
  }
}

// Little-endian reads at an explicit position. Callers check bounds first.
export const u16 = (d, o) => d[o] | d[o + 1] << 8;
export const i16 = (d, o) => (u16(d, o) << 16) >> 16;
export const u32 = (d, o) => (d[o] | d[o + 1] << 8 | d[o + 2] << 16 | d[o + 3] << 24) >>> 0;
export const i32 = (d, o) => d[o] | d[o + 1] << 8 | d[o + 2] << 16 | d[o + 3] << 24;
// Big-endian reads (FLAC, Theora).
export const be16 = (d, o) => d[o] << 8 | d[o + 1];
export const be24 = (d, o) => d[o] << 16 | d[o + 1] << 8 | d[o + 2];
export const be32 = (d, o) => (d[o] << 24 | d[o + 1] << 16 | d[o + 2] << 8 | d[o + 3]) >>> 0;
export const be64 = (d, o) => BigInt(be32(d, o)) << 32n | BigInt(be32(d, o + 4));

/** Reads bits most significant first (FLAC, Theora and Speex pack their bits this way). */
export class BitReader {
  constructor(d, byteStart = 0, byteEnd = d.length) {
    this.d = d;
    this.pos = byteStart * 8;   // in bits
    this.end = byteEnd * 8;
  }

  get remaining() { return this.end - this.pos; }

  /** The next `n` bits (n ≤ 32) as an unsigned number. Reads past the end give 0 bits; check `remaining` first. */
  read(n) {
    let v = 0;
    for (let i = 0; i < n; i++, this.pos++) {
      const p = this.pos;
      v = v * 2 + (p < this.end ? (this.d[p >> 3] >> (7 - (p & 7))) & 1 : 0);
    }
    return v;
  }

  peek(n) { const p = this.pos; const v = this.read(n); this.pos = p; return v; }
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
const utf8Lenient = new TextDecoder('utf-8');

/** Decodes UTF-8; `ok` is false (and bad sequences become U+FFFD) if it is not valid UTF-8. */
export function decodeUtf8(d) {
  try { return { text: utf8.decode(d), ok: true }; }
  catch { return { text: utf8Lenient.decode(d), ok: false }; }
}

/** Shortens long text for display. */
export function clip(s, max = 200) {
  return s.length > max ? `${s.slice(0, max)}… (${s.length.toLocaleString('en-US')} characters)` : s;
}
