// Wraps the RFC 6716 / RFC 8251 Opus conformance bitstreams (testvectorNN.bit, from
// https://opus-codec.org/docs/opus_testvectors-rfc8251.tar.gz) in Ogg Opus files (RFC 7845).
//
//   node tests/vectors/make-opus-vectors.mjs <folder with testvectorNN.bit> [out folder]
//
// A .bit file is opus_demo output: per packet, a big-endian u32 length, a big-endian u32
// final range coder state, then the packet. The packets are copied unchanged.
// Page layout follows libogg: a page closes once it holds at least 4096 bytes of body or
// 255 lacing values, so long packets continue onto the next page. A page's granule is the
// end of the last packet that completes on it, or -1 if none does (RFC 7845 §4).
// Output is deterministic: the same input always gives the same bytes.

import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { page, opusHead, opusTags, concat, BOS, EOS } from '../builder.js';
import { parseOpusPacket } from '../../assets/js/opus.js';

const PRE_SKIP = 312;     // libopus encoder lookahead at 48 kHz
const BODY_TARGET = 4096; // libogg's nominal page body size

function readBit(buf) {
  const packets = [];
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let o = 0; o + 8 <= buf.length;) {
    const len = dv.getUint32(o);
    packets.push(buf.subarray(o + 8, o + 8 + len));
    o += 8 + len;
  }
  return packets;
}

function mux(packets, serial, name) {
  const stereo = packets.some(p => p[0] & 4);
  const pages = [
    page({ flags: BOS, serial, sequence: 0, packets: [opusHead({ channels: stereo ? 2 : 1, preSkip: PRE_SKIP })] }),
    page({ serial, sequence: 1, packets: [opusTags('Oggrok test vector muxer', [`TITLE=${name}`, 'SOURCE=RFC 6716 / RFC 8251 Opus test vectors'])] }),
  ];
  let lacing = [], body = [], bodyLen = 0, granule = -1n, total = 0n, continued = false;
  const flush = (last, nextContinued) => {
    pages.push(page({
      serial, sequence: pages.length, granule, lacing, data: concat(...body),
      flags: (continued ? 1 : 0) | (last ? EOS : 0),
    }));
    lacing = []; body = []; bodyLen = 0; granule = -1n; continued = nextContinued;
  };
  packets.forEach((p, i) => {
    const pp = parseOpusPacket(p, 0, p.length);
    if (pp.error) throw new Error(`${name} packet ${i}: ${pp.error.message}`);
    total += BigInt(pp.samples);
    let off = 0;
    for (;;) {
      const seg = Math.min(255, p.length - off);
      lacing.push(seg); body.push(p.subarray(off, off + seg)); bodyLen += seg; off += seg;
      const done = seg < 255;
      if (done) granule = total;
      const lastSegment = done && i === packets.length - 1;
      if (lastSegment) { flush(true, false); return; }
      if (lacing.length === 255 || bodyLen >= BODY_TARGET) flush(false, !done);
      if (done) return;
    }
  });
  return concat(...pages);
}

const [src, out = dirname(fileURLToPath(import.meta.url))] = process.argv.slice(2);
if (!src) { console.error('usage: node make-opus-vectors.mjs <folder with testvectorNN.bit> [out folder]'); process.exit(1); }
for (const f of readdirSync(src).filter(f => /^testvector\d+\.bit$/.test(f)).sort()) {
  const name = f.replace('.bit', '');
  const n = Number(name.slice(10));
  const bytes = mux(readBit(readFileSync(join(src, f))), 0x6f707573 + n, name);
  writeFileSync(join(out, `${name}.opus`), bytes);
  console.log(`${name}.opus  ${bytes.length} bytes`);
}
