// Byte-level helpers: a cursor-based reader and hex/ASCII formatting.

/** Reads little-endian values from a Uint8Array, advancing its own cursor. */
export class ByteReader {
  constructor(bytes, pos = 0) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = pos;
  }

  get remaining() { return this.bytes.length - this.pos; }

  need(n) {
    if (this.pos + n > this.bytes.length) {
      throw new RangeError(`read of ${n} bytes at ${this.pos} runs past end (${this.bytes.length})`);
    }
  }

  u8()    { this.need(1); return this.bytes[this.pos++]; }
  u16le() { this.need(2); const v = this.view.getUint16(this.pos, true); this.pos += 2; return v; }
  i16le() { this.need(2); const v = this.view.getInt16(this.pos, true); this.pos += 2; return v; }
  u32le() { this.need(4); const v = this.view.getUint32(this.pos, true); this.pos += 4; return v; }
  i32le() { this.need(4); const v = this.view.getInt32(this.pos, true); this.pos += 4; return v; }
  u64le() { this.need(8); const v = this.view.getBigUint64(this.pos, true); this.pos += 8; return v; }
  i64le() { this.need(8); const v = this.view.getBigInt64(this.pos, true); this.pos += 8; return v; }

  /** Returns a view (not a copy) of the next n bytes. */
  bytesN(n) { this.need(n); const v = this.bytes.subarray(this.pos, this.pos + n); this.pos += n; return v; }

  ascii(n) { return latin1(this.bytesN(n)); }
}

const HEX = '0123456789ABCDEF';

export function hex2(b) { return HEX[b >> 4] + HEX[b & 15]; }

export function hexN(n, digits = 8) { return n.toString(16).toUpperCase().padStart(digits, '0'); }

/** "0x0000BEEF (48879)" style offset/number display. */
export function fmtOffset(n) { return `0x${hexN(n)} (${n.toLocaleString('en-US')})`; }

export function fmtInt(n) { return Number(n).toLocaleString('en-US'); }

/** Printable ASCII or a dot. */
export function asciiChar(b) { return b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.'; }

export function latin1(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

/** True if `bytes` at `pos` starts with the ASCII/latin1 string `s`. */
export function startsWith(bytes, pos, s) {
  if (pos + s.length > bytes.length) return false;
  for (let i = 0; i < s.length; i++) if (bytes[pos + i] !== s.charCodeAt(i)) return false;
  return true;
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
