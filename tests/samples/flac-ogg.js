// Wraps a native FLAC file (fLaC, metadata blocks, frames) in Ogg FLAC (RFC 9639 §10.1), for
// testing Ogg FLAC with third-party FLAC files (D41). Metadata blocks and frames are copied
// unchanged (but for the order, see flacToOgg): the first packet holds the mapping header and streaminfo, each other metadata
// block is one header packet, and each frame is one audio packet. Pages close at 4096 body
// bytes or 255 lacing values, as in libogg; header pages are flushed before the audio, whose
// first page is fresh. A page's granule is the sample count at the end of the last frame that
// completes on it, or -1 if none does.

import { page, concat, ascii, BOS, EOS } from '../builder.js';
import { parseFrameHeader, crc8, crc16 } from '../../assets/js/flac.js';

const BODY_TARGET = 4096;

/** Splits native FLAC into { blocks: [Uint8Array], frames: [{ data, samples }] }. */
export function splitNativeFlac(b) {
  if (String.fromCharCode(...b.subarray(0, 4)) !== 'fLaC') throw new Error('not a native FLAC file');
  const blocks = [];
  let pos = 4, last = false;
  while (!last) {
    last = !!(b[pos] & 0x80);
    const len = (b[pos + 1] << 16) | (b[pos + 2] << 8) | b[pos + 3];
    blocks.push(b.subarray(pos, pos + 4 + len));
    pos += 4 + len;
  }
  // A frame ends where the next valid frame header starts and the CRC-16 of the span matches.
  const isHeader = p => {
    if (b[p] !== 0xff || (b[p + 1] & 0xfe) !== 0xf8) return false;
    const h = b.subarray(p, Math.min(b.length, p + 32));
    const r = parseFrameHeader(h);
    return !r.fatal && r.crcOff >= 0 && crc8(h, 0, r.crcOff) === h[r.crcOff];
  };
  const frames = [];
  let start = pos;
  for (let p = start + 2; p <= b.length; p++) {
    if (p < b.length && !isHeader(p)) continue;
    if (p < b.length && crc16(b, start, p - 2) !== ((b[p - 2] << 8) | b[p - 1])) continue;
    const data = b.subarray(start, p);
    frames.push({ data, samples: parseFrameHeader(data).blockSize });
    start = p;
    if (p === b.length) break;
  }
  return { blocks, frames };
}

/** Lays packets out on pages; `granuleAfter(i)` gives the granule once packet i is complete. */
function paginate(packets, serial, firstSequence, granuleAfter, { flushAfter = -1, eosAtEnd = true } = {}) {
  const pages = [];
  let lacing = [], body = [], bodyLen = 0, granule = -1n, continued = false;
  const flush = (last, nextContinued) => {
    pages.push(page({ serial, sequence: firstSequence + pages.length, granule, lacing, data: concat(...body), flags: (continued ? 1 : 0) | (last ? EOS : 0) }));
    lacing = []; body = []; bodyLen = 0; granule = -1n; continued = nextContinued;
  };
  packets.forEach((p, i) => {
    let off = 0;
    for (;;) {
      const seg = Math.min(255, p.length - off);
      lacing.push(seg); body.push(p.subarray(off, off + seg)); bodyLen += seg; off += seg;
      const done = seg < 255;
      if (done) granule = granuleAfter(i);
      if (done && i === packets.length - 1) { flush(eosAtEnd, false); return; }
      if (done && i === flushAfter) { flush(false, false); return; }
      if (lacing.length === 255 || bodyLen >= BODY_TARGET) flush(false, !done);
      if (done) return;
    }
  });
  return pages;
}

export function flacToOgg(native, serial = 0x464c4143) {
  const { blocks: native_, frames } = splitNativeFlac(native);
  // The Vorbis comment block comes right after the streaminfo, as RFC 9639 §10.1 asks (libFLAC
  // does the same), and the last block keeps the "last" flag: blocks are otherwise unchanged.
  const comment = native_.findIndex(b => (b[0] & 0x7f) === 4);
  const blocks = comment > 1 ? [native_[0], native_[comment], ...native_.slice(1, comment), ...native_.slice(comment + 1)] : native_;
  if (blocks !== native_) {
    blocks.forEach((b, i) => { blocks[i] = b.slice(); blocks[i][0] = (b[0] & 0x7f) | (i === blocks.length - 1 ? 0x80 : 0); });
  }
  const first = concat(Uint8Array.of(0x7f), ascii('FLAC'), Uint8Array.of(1, 0, (blocks.length - 1) >> 8, (blocks.length - 1) & 255), ascii('fLaC'), blocks[0]);
  const pages = [page({ flags: BOS, serial, sequence: 0, packets: [first] })];
  if (blocks.length > 1) pages.push(...paginate(blocks.slice(1), serial, 1, () => 0n, { eosAtEnd: false }));
  const totals = [];
  let t = 0n;
  for (const f of frames) totals.push(t += BigInt(f.samples));
  pages.push(...paginate(frames.map(f => f.data), serial, pages.length, i => totals[i]));
  return concat(...pages);
}
