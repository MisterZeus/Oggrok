// Vorbis comment block (Vorbis I spec §5, xiph.org "Ogg Vorbis I format
// specification: comment field and header specification"), shared by the Opus
// comment header (RFC 7845 §5.2) and the Vorbis comment header (type 3).
// Pure: no DOM.

import { makeNode, addChild } from './node.js';
import { u32, decodeUtf8, clip } from './packet.js';
import { fmtInt } from './bytes.js';

const SPEC_COMMENT = 'Vorbis I spec §5.2';
const SPEC_OPUS_TAGS = 'RFC 7845 §5.2';
const SPEC_R128 = 'RFC 7845 §5.2.1';
const SPEC_PICTURE = 'FLAC METADATA_BLOCK_PICTURE';

/** Picture types, as in the FLAC PICTURE block (the same list as ID3v2 APIC). */
export const PICTURE_TYPES = [
  'other', '32×32 file icon (PNG)', 'other file icon', 'front cover', 'back cover', 'leaflet page',
  'media (label side of CD)', 'lead artist / performer', 'artist / performer', 'conductor', 'band / orchestra',
  'composer', 'lyricist / text writer', 'recording location', 'during recording', 'during performance',
  'movie / video screen capture', 'a bright coloured fish', 'illustration', 'band / artist logotype',
  'publisher / studio logotype',
];

/** True if `key` is a valid field name: ASCII 0x20–0x7D (0x7E for FLAC), '=' excluded, not empty. */
export function validFieldName(key, max = 0x7d) {
  if (!key.length) return false;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    if (c < 0x20 || c > max || c === 0x3d) return false;
  }
  return true;
}

const be32 = (d, o) => (d[o] << 24 | d[o + 1] << 16 | d[o + 2] << 8 | d[o + 3]) >>> 0;

/**
 * Reads the header of a base64 METADATA_BLOCK_PICTURE value (a FLAC PICTURE block).
 * Returns { type, mime, description, width, height, depth, colours, dataLength } or { error }.
 */
export function parsePictureBlock(b64) {
  const clean = b64.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4) return { error: 'the value is not valid base64' };
  const total = clean.length / 4 * 3 - (clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0);
  // The fixed fields and strings come first; 16 KiB of base64 is enough for any sane header.
  const head = Uint8Array.from(atob(clean.slice(0, Math.min(clean.length, 16384))), c => c.charCodeAt(0));
  let p = 0;
  const need = n => p + n <= head.length;
  if (!need(8)) return { error: 'the picture block is too short' };
  const type = be32(head, 0), mimeLen = be32(head, 4); p = 8;
  if (!need(mimeLen + 4)) return { error: 'the MIME type length runs past the picture block' };
  const mime = String.fromCharCode(...head.subarray(p, p + mimeLen)); p += mimeLen;
  const descLen = be32(head, p); p += 4;
  if (!need(descLen + 20)) return { error: 'the description length runs past the picture block' };
  const description = decodeUtf8(head.subarray(p, p + descLen)).text; p += descLen;
  const width = be32(head, p), height = be32(head, p + 4), depth = be32(head, p + 8), colours = be32(head, p + 12);
  const dataLength = be32(head, p + 16); p += 20;
  if (p + dataLength > total) return { error: `the picture data length (${fmtInt(dataLength)} bytes) runs past the block (${fmtInt(total - p)} bytes left)` };
  return { type, mime, description, width, height, depth, colours, dataLength, extra: total - p - dataLength };
}

export function pictureSummary(pic) {
  const typeName = PICTURE_TYPES[pic.type] ?? `reserved type ${pic.type}`;
  const size = pic.width || pic.height ? `, ${pic.width}×${pic.height}` : '';
  const desc = pic.description ? `, "${clip(pic.description, 60)}"` : '';
  return `${typeName}, ${pic.mime ? `"${clip(pic.mime, 60)}"` : 'no MIME type'}${size}, ${fmtInt(pic.dataLength)} bytes of image data${desc}`;
}

/**
 * Parses the comment block at packet offset `pos` of `d` (the packet bytes).
 * `map` is the packet's PacketMap. Options: `opus` (RFC 7845 tag checks), `framing` (Vorbis framing bit),
 * `spec` (the reference for messages) and `nameMax` (highest field name character: 0x7E for FLAC, RFC 9639 §8.6).
 * Returns { nodes, issues, vendor, comments: [{key, value}], end, truncated }.
 */
export function parseComments(d, pos, map, { opus = false, framing = false, spec: specIn = null, nameMax = 0x7d } = {}) {
  const spec = specIn ?? (opus ? SPEC_OPUS_TAGS : SPEC_COMMENT);
  const nodes = [];
  const issues = [];
  const comments = [];
  const out = { nodes, issues, vendor: null, comments, end: pos, truncated: false };
  const fail = (msg, off, len = 1) => { issues.push(map.issue('error', msg, spec, off, len)); out.truncated = true; out.end = d.length; return out; };
  const field = (label, off, len, value, display, extra) => {
    const n = map.node('field', label, off, len, { value, display, ...extra });
    nodes.push(n);
    return n;
  };

  // Vendor
  if (pos + 4 > d.length) return fail('Packet ends before the vendor string length', pos, d.length - pos);
  const vendorLen = u32(d, pos);
  field('Vendor string length', pos, 4, vendorLen, `${fmtInt(vendorLen)} bytes`);
  pos += 4;
  if (vendorLen > d.length - pos) return fail(`Vendor string length (${fmtInt(vendorLen)}) is longer than the rest of the packet (${fmtInt(d.length - pos)} bytes)`, pos - 4, 4);
  const vendor = decodeUtf8(d.subarray(pos, pos + vendorLen));
  out.vendor = vendor.text;
  field('Vendor string', pos, vendorLen, vendor.text, `"${clip(vendor.text)}"`);
  if (!vendor.ok) issues.push(map.issue('warning', 'Vendor string is not valid UTF-8', spec, pos, vendorLen));
  pos += vendorLen;

  // Comment list
  if (pos + 4 > d.length) return fail('Packet ends before the user comment list length', pos, d.length - pos);
  const count = u32(d, pos);
  field('User comment list length', pos, 4, count, `${fmtInt(count)} comment${count === 1 ? '' : 's'}`);
  pos += 4;
  if (count > (d.length - pos) / 4) return fail(`Comment count (${fmtInt(count)}) needs more data than the rest of the packet holds (${fmtInt(d.length - pos)} bytes)`, pos - 4, 4);

  const listStart = pos;
  const list = makeNode('comments', `User comments (${fmtInt(count)})`, []);
  nodes.push(list);
  const seen = new Map();
  for (let i = 0; i < count; i++) {
    if (pos + 4 > d.length) { fail(`Packet ends before comment ${i}'s length`, pos, d.length - pos); break; }
    const len = u32(d, pos);
    if (len > d.length - pos - 4) { fail(`Comment ${i}'s length (${fmtInt(len)}) is longer than the rest of the packet (${fmtInt(d.length - pos - 4)} bytes)`, pos, 4); break; }
    const { text, ok } = decodeUtf8(d.subarray(pos + 4, pos + 4 + len));
    const eq = text.indexOf('=');
    const key = eq < 0 ? text : text.slice(0, eq);
    const value = eq < 0 ? '' : text.slice(eq + 1);
    const KEY = key.toUpperCase();
    comments.push({ key, value });

    const own = [];
    const warn = (sev, msg, sp = spec) => own.push(map.issue(sev, msg, sp, pos + 4, len));
    if (!ok) warn('warning', 'Comment is not valid UTF-8');
    if (eq < 0) warn('warning', 'Comment has no "=": it should be NAME=value');
    else if (!validFieldName(key, nameMax)) warn('warning', `Field name "${clip(key, 40)}" is not valid: it must be non-empty ASCII 0x20–0x${nameMax.toString(16).toUpperCase()} without "="`);

    let display = `${clip(key, 60)}=${clip(value, 160)}`;
    if (KEY === 'METADATA_BLOCK_PICTURE') {
      const pic = parsePictureBlock(value);
      if (pic.error) warn('warning', `Picture: ${pic.error}`, SPEC_PICTURE);
      else display = `picture: ${pictureSummary(pic)}`;
    }
    if (opus && (KEY === 'R128_TRACK_GAIN' || KEY === 'R128_ALBUM_GAIN')) {
      const n = Number(value);
      if (!/^[+-]?\d+$/.test(value) || value.length > 6 || n < -32768 || n > 32767) {
        warn('error', `${KEY} must be an integer from -32768 to 32767 in at most 6 characters, not "${clip(value, 20)}"`, SPEC_R128);
      } else display += ` (${(n / 256).toFixed(2)} dB)`;
      if (seen.has(KEY)) warn('error', `More than one ${KEY} tag`, SPEC_R128);
    }
    if (opus && /^REPLAYGAIN_(TRACK|ALBUM)_(GAIN|PEAK)$/.test(KEY)) {
      warn('info', `${KEY} should not be used in Opus comment headers (use R128_TRACK_GAIN / R128_ALBUM_GAIN)`, SPEC_R128);
    }
    seen.set(KEY, true);

    // A tag's name and value are file text: no glossary tooltips on them (`plain`, D55).
    const cn = map.node('comment', `${clip(key || '(no name)', 40)}`, pos, 4 + len, { value: text, display, plain: true });
    addChild(cn, map.node('field', 'Length', pos, 4, { value: len, display: `${fmtInt(len)} bytes` }));
    addChild(cn, map.node('field', 'String', pos + 4, len, { value: text, display: `"${clip(text)}"` }));
    issues.push(...own);
    addChild(list, cn);
    pos += 4 + len;
  }
  list.ranges = map.ranges(listStart, pos - listStart);
  if (out.truncated) return out;

  if (framing) {
    if (pos >= d.length) {
      fail('Packet ends before the framing bit', Math.max(0, d.length - 1));
      return out;
    }
    const set = d[pos] & 1;
    field('Framing bit', pos, 1, set, set ? '1 (set)' : '0 (not set)', {
      bits: [
        { name: 'unused', msb: 7, lsb: 1, value: d[pos] >> 1, meaning: 'not used' },
        { name: 'framing', msb: 0, lsb: 0, value: set, meaning: set ? 'set, as required' : 'must be 1' },
      ],
    });
    if (!set) issues.push(map.issue('error', 'Framing bit after the comments is not set', 'Vorbis I spec §5.2.1', pos, 1));
    pos += 1;
  }
  out.end = pos;
  return out;
}
