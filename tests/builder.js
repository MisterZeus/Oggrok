// Builds synthetic Ogg pages for tests.

import { oggPageCrc } from '../assets/js/crc32.js';
import { crc8, crc16 } from '../assets/js/flac.js';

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
/** A valid Vorbis identification header: 2 channels, 44.1 kHz, 128 kbit/s nominal, block sizes 256 and 2048. */
export const VORBIS_ID = concat(Uint8Array.of(1), ascii('vorbis'),
  Uint8Array.of(0, 0, 0, 0, 2, 0x44, 0xac, 0, 0, 0, 0, 0, 0, 0x00, 0xf4, 0x01, 0x00, 0, 0, 0, 0, 0xb8, 1));
export const VORBIS_COMMENT = concat(Uint8Array.of(3), ascii('vorbis'), Uint8Array.of(4, 0, 0, 0), ascii('test'), Uint8Array.of(0, 0, 0, 0, 1));
/** The start of a setup header: 1 codebook, then the codebook sync pattern "BCV" and some filler. */
export const VORBIS_SETUP = concat(Uint8Array.of(5), ascii('vorbis'), Uint8Array.of(0), ascii('BCV'), filled(8, 0));

/** Little-endian u32 bytes. */
export function le32(n) { return Uint8Array.of(n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255); }

/** An OpusTags packet with the given vendor and comment strings. */
export function opusTags(vendor = 'test', comments = []) {
  const parts = [ascii('OpusTags'), le32(vendor.length), ascii(vendor), le32(comments.length)];
  for (const c of comments) { const b = new TextEncoder().encode(c); parts.push(le32(b.length), b); }
  return concat(...parts);
}

/** An OpusHead packet. `table` is the channel mapping table (stream count, coupled count, mapping) for families other than 0. */
export function opusHead({ version = 1, channels = 2, preSkip = 312, rate = 48000, gain = 0, family = 0, table = [] } = {}) {
  return concat(ascii('OpusHead'), Uint8Array.of(version, channels, preSkip & 255, preSkip >> 8),
    le32(rate), Uint8Array.of(gain & 255, (gain >> 8) & 255, family), Uint8Array.from(table));
}

/** A single-stream Opus file: header pages, then one page per entry of `audio` ({packets, granule, flags}). */
export function opusStream({ serial = 1, head = OPUS_HEAD, tags = OPUS_TAGS, audio = [] } = {}) {
  return concat(
    page({ flags: BOS, serial, sequence: 0, packets: [head] }),
    page({ serial, sequence: 1, packets: [tags] }),
    ...audio.map((a, i) => page({ serial, sequence: 2 + i, granule: a.granule, flags: a.flags ?? (i === audio.length - 1 ? EOS : 0), packets: a.packets })),
  );
}

/** A minimal, valid single-stream Ogg Opus file with `audioPackets` 3-byte packets on one page. */
export function opusFile({ serial = 1, audioPackets = 3 } = {}) {
  const audio = Array.from({ length: audioPackets }, () => Uint8Array.of(0xfc, 0xff, 0xfe));
  return concat(
    page({ flags: BOS, serial, sequence: 0, packets: [OPUS_HEAD] }),
    page({ serial, sequence: 1, packets: [OPUS_TAGS] }),
    page({ flags: EOS, serial, sequence: 2, granule: 960n * BigInt(audioPackets), packets: audio }),
  );
}

// ---------------------------------------------------------------- FLAC, Theora, Speex (D41)

/** Big-endian bytes of `n` in `len` bytes. */
export function be(n, len) {
  const out = new Uint8Array(len);
  let v = BigInt(n);
  for (let i = len - 1; i >= 0; i--) { out[i] = Number(v & 255n); v >>= 8n; }
  return out;
}

/** A FLAC metadata block: header (last flag, type, length) and body. */
export function flacBlock(type, body, last = false) {
  return concat(Uint8Array.of((last ? 0x80 : 0) | type), be(body.length, 3), body);
}

/** The 34-byte streaminfo block body. */
export function streaminfo({ minBlock = 4096, maxBlock = 4096, minFrame = 0, maxFrame = 0, rate = 44100, channels = 2, bps = 16, total = 0 } = {}) {
  const packed = BigInt(rate) << 44n | BigInt(channels - 1) << 41n | BigInt(bps - 1) << 36n | BigInt(total);
  return concat(be(minBlock, 2), be(maxBlock, 2), be(minFrame, 3), be(maxFrame, 3), be(packed, 8), filled(16, 0));
}

/** The first Ogg FLAC packet: mapping header, "fLaC" and the streaminfo block. */
export function flacFirst({ headers = 1, info = {}, last = false } = {}) {
  return concat(Uint8Array.of(0x7f), ascii('FLAC'), Uint8Array.of(1, 0), be(headers, 2), ascii('fLaC'), flacBlock(0, streaminfo(info), last));
}

/** A Vorbis comment block body (little-endian lengths, no framing bit). */
export function commentBody(vendor = 'test', comments = []) {
  const parts = [le32(vendor.length), ascii(vendor), le32(comments.length)];
  for (const c of comments) { const b = new TextEncoder().encode(c); parts.push(le32(b.length), b); }
  return concat(...parts);
}

/** A FLAC frame number or sample number in its UTF-8-like coding (RFC 9639 §9.1.5). */
export function codedNumber(n) {
  if (n < 0x80) return Uint8Array.of(n);
  const len = n < 0x800 ? 2 : n < 0x10000 ? 3 : n < 0x200000 ? 4 : n < 0x4000000 ? 5 : n < 0x80000000 ? 6 : 7;
  const out = new Uint8Array(len);
  for (let i = len - 1; i > 0; i--) { out[i] = 0x80 | (n % 64); n = Math.floor(n / 64); }
  out[0] = ((0xff00 >> len) & 0xff) | n;
  return out;
}

/**
 * A FLAC frame with valid CRCs: header fields, `body` filler bytes for the subframes, CRC-16.
 * blockBits 12 = 4096 samples, rateBits 9 = 44.1 kHz, chanBits 1 = stereo, depthBits 4 = 16-bit.
 */
export function flacFrame({ number = 0, variable = false, blockBits = 12, rateBits = 9, chanBits = 1, depthBits = 4, extra = [], body = 8 } = {}) {
  const head = concat(Uint8Array.of(0xff, 0xf8 | (variable ? 1 : 0), blockBits << 4 | rateBits, chanBits << 4 | depthBits << 1), codedNumber(number), Uint8Array.from(extra));
  const withCrc8 = concat(head, Uint8Array.of(crc8(head, 0, head.length)), filled(body, 0x55));
  return concat(withCrc8, be(crc16(withCrc8, 0, withCrc8.length), 2));
}

/** A Theora identification header (42 bytes). */
export function theoraId({ vrev = 1, fmbw = 2, fmbh = 2, picw = 32, pich = 32, picx = 0, picy = 0, frn = 25, frd = 1, parn = 1, pard = 1, cs = 0, nombr = 0, qual = 32, kfgshift = 6, pf = 0, reserved = 0 } = {}) {
  return concat(Uint8Array.of(0x80), ascii('theora'), Uint8Array.of(3, 2, vrev), be(fmbw, 2), be(fmbh, 2), be(picw, 3), be(pich, 3),
    Uint8Array.of(picx, picy), be(frn, 4), be(frd, 4), be(parn, 3), be(pard, 3), Uint8Array.of(cs), be(nombr, 3),
    be(qual << 10 | kfgshift << 5 | pf << 3 | reserved, 2));
}
export const THEORA_COMMENT = concat(Uint8Array.of(0x81), ascii('theora'), commentBody());
export const THEORA_SETUP = concat(Uint8Array.of(0x82), ascii('theora'), filled(20, 0));
/** A Theora data packet: frame header (intra or inter, one qi value of 10) and filler. */
export const theoraFrame = (intra, len = 6) => concat(Uint8Array.of((intra ? 0 : 0x40) | 10, 0), filled(len - 2, 0x33));

/** The 80-byte Speex header. */
export function speexHeader({ rate = 8000, mode = 0, channels = 1, frameSize = 160, framesPerPacket = 1, extraHeaders = 0, versionId = 1, headerSize = 80, vbr = 0, bitrate = -1 } = {}) {
  const i32 = n => le32(n >>> 0);
  return concat(ascii('Speex   '), concat(ascii('1.2.1'), filled(15, 0)), i32(versionId), i32(headerSize), i32(rate), i32(mode), i32(4),
    i32(channels), i32(bitrate), i32(frameSize), i32(vbr), i32(framesPerPacket), i32(extraHeaders), i32(0), i32(0));
}

/** Packs bits most significant first; `fields` is [[value, nbits], ...]. Pads with 0 then 1 bits, as speex_bits_insert_terminator does. */
export function packBits(fields) {
  const bits = [];
  for (const [v, n] of fields) for (let i = n - 1; i >= 0; i--) bits.push(Math.floor(v / 2 ** i) % 2);
  if (bits.length % 8) { bits.push(0); while (bits.length % 8) bits.push(1); }
  const out = new Uint8Array(bits.length / 8);
  bits.forEach((b, i) => { out[i >> 3] |= b << (7 - (i & 7)); });
  return out;
}

/** Bits of a Speex narrowband frame of mode m (table 9.1), contents zero: [[0, 1], [m, 4], [0, rest]]. */
export const NB_FRAME_BITS = [5, 43, 119, 160, 220, 300, 364, 492, 79];
export const nbFrame = m => [[0, 1], [m, 4], [0, NB_FRAME_BITS[m] - 5]];
