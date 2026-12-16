// Builds synthetic Ogg pages for tests.

import { oggPageCrc } from '../assets/js/crc32.js';

export const CONTINUED = 1, BOS = 2, EOS = 4;

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function ascii(s) { return Uint8Array.from(s, c => c.charCodeAt(0)); }

export function filled(n, value = 0xaa) { return new Uint8Array(n).fill(value); }

/** Lacing values for a complete packet of `len` bytes. */
export function lacingFor(len) {
  const out = [];
  while (len >= 255) { out.push(255); len -= 255; }
  out.push(len);
  return out;
}

/**
 * One page. `lacing` defaults to complete packets for `packets`.
 * Pass `lacing` and `data` directly for packets that span pages.
 */
export function page({ flags = 0, granule = 0n, serial = 1, sequence = 0, packets = [], lacing, data, version = 0 } = {}) {
  lacing = lacing ?? packets.flatMap(p => lacingFor(p.length));
  data = data ?? concat(...packets);
  const out = new Uint8Array(27 + lacing.length + data.length);
  const dv = new DataView(out.buffer);
  out.set(ascii('OggS'), 0);
  out[4] = version;
  out[5] = flags;
  dv.setBigInt64(6, BigInt(granule), true);
  dv.setUint32(14, serial, true);
  dv.setUint32(18, sequence, true);
  out[26] = lacing.length;
  out.set(lacing, 27);
  out.set(data, 27 + lacing.length);
  dv.setUint32(22, oggPageCrc(out, 0, out.length), true);
  return out;
}

export const OPUS_HEAD = concat(ascii('OpusHead'), Uint8Array.of(1, 2, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0));
export const OPUS_TAGS = concat(ascii('OpusTags'), Uint8Array.of(4, 0, 0, 0), ascii('test'), Uint8Array.of(0, 0, 0, 0));
export const VORBIS_ID = concat(Uint8Array.of(1), ascii('vorbis'), filled(23, 0));

/** A minimal, valid single-stream Ogg Opus file with `audioPackets` 3-byte packets on one page. */
export function opusFile({ serial = 1, audioPackets = 3 } = {}) {
  const audio = Array.from({ length: audioPackets }, () => Uint8Array.of(0xfc, 0xff, 0xfe));
  return concat(
    page({ flags: BOS, serial, sequence: 0, packets: [OPUS_HEAD] }),
    page({ serial, sequence: 1, packets: [OPUS_TAGS] }),
    page({ flags: EOS, serial, sequence: 2, granule: 960n * BigInt(audioPackets), packets: audio }),
  );
}
