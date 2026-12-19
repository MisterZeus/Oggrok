// Search and go-to (Phase 3, D38): parsing of offsets, numbers, times, and hex or text
// patterns, and a byte search that scales to 100 MB files. Pure: no DOM.

/**
 * A non-negative integer as a BigInt: decimal ("6699", "6,699"), or hex with a "0x" prefix
 * or an "h" suffix ("0x1A2B", "1A2Bh"). Returns null if the text is not one.
 */
export function parseInteger(text) {
  const t = text.trim().replace(/[_,\s]/g, '');
  if (/^0x[0-9a-f]+$/i.test(t)) return BigInt(t);
  if (/^[0-9a-f]+h$/i.test(t)) return BigInt('0x' + t.slice(0, -1));
  if (/^\d+$/.test(t)) return BigInt(t);
  return null;
}

/** Seconds from "83.5", "83.5s", "1:23.5" or "1:02:03.25". Returns null if invalid. */
export function parseTime(text) {
  const t = text.trim().replace(/s$/i, '');
  if (!/^(\d+:){0,2}\d+(\.\d*)?$|^(\d+:){0,2}\.\d+$/.test(t)) return null;
  const parts = t.split(':');
  // The leading part may be any size ("90" or "125:00"); minutes and seconds after a colon
  // must be below 60, so "1:75" is rejected rather than read as 2:15.
  if (parts.slice(1).some(part => Number(part || 0) >= 60)) return null;
  return parts.reduce((acc, part) => acc * 60 + Number(part || 0), 0);
}

/** "1:23.456" (or "1:02:03.456"), from seconds. */
export function formatTime(sec) {
  if (sec === null || !Number.isFinite(sec)) return '–';
  const ms = Math.round(sec * 1000);
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = (ms % 60000) / 1000;
  const ss = s.toFixed(3).padStart(6, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/**
 * A hex byte pattern such as "4F 67 67 53", "4f676753" or "0x4F, 0x67"; "??" matches any byte.
 * Returns { bytes, mask } (mask[i] is 0 for a wildcard) or { error }.
 */
export function parseHexPattern(text) {
  const t = text.replace(/0x/gi, ' ').replace(/[,;]/g, ' ').trim();
  if (!t) return { error: 'Type some hex bytes, such as 4F 67 67 53' };
  const digits = [];
  for (const tok of t.split(/\s+/)) {
    if (!/^[0-9a-f?]+$/i.test(tok)) return { error: `"${tok}" is not hex` };
    // A lone digit is a byte with a leading zero ("A" → 0A); otherwise digits pair up.
    if (tok.length === 1) { digits.push('0' + tok); continue; }
    if (tok.length % 2) return { error: `"${tok}" has an odd number of hex digits` };
    for (let i = 0; i < tok.length; i += 2) digits.push(tok.slice(i, i + 2));
  }
  const bytes = new Uint8Array(digits.length), mask = new Uint8Array(digits.length);
  for (let i = 0; i < digits.length; i++) {
    const d = digits[i];
    if (d === '??') continue;
    if (d.includes('?')) return { error: `"${d}": use ?? for a whole byte; half-byte wildcards are not supported` };
    bytes[i] = parseInt(d, 16);
    mask[i] = 1;
  }
  if (!mask.some(Boolean)) return { error: 'The pattern needs at least one byte that is not ??' };
  return { bytes, mask };
}

/** A text pattern, as UTF-8 bytes. */
export function textPattern(text) {
  return { bytes: new TextEncoder().encode(text), mask: null };
}

const isUpper = b => b >= 0x41 && b <= 0x5a;
const isLower = b => b >= 0x61 && b <= 0x7a;
const lower = b => (isUpper(b) ? b + 32 : b);

function matchAt(bytes, pos, pat, mask, fold) {
  for (let i = 0; i < pat.length; i++) {
    if (mask && !mask[i]) continue;
    const b = bytes[pos + i];
    if (b !== pat[i] && !(fold && lower(b) === pat[i])) return false;
  }
  return true;
}

/**
 * Offset of the first match of `pattern` ({ bytes, mask }) that starts at or after `from`
 * (or, with `backward`, at or before `from`), or -1. `ignoreCase` folds ASCII letters.
 * No wrap-around: the caller retries from the other end.
 */
export function findBytes(bytes, pattern, { from = 0, backward = false, ignoreCase = false } = {}) {
  const mask = pattern.mask;
  const pat = ignoreCase ? pattern.bytes.map(lower) : pattern.bytes;
  const n = pat.length, last = bytes.length - n;
  if (n === 0 || last < 0) return -1;
  // Anchor on the first byte that must match, using the native indexOf / lastIndexOf; a
  // case-folded letter is looked for in both cases.
  let k = 0;
  while (mask && !mask[k]) k++;
  const a = pat[k];
  const anchors = ignoreCase && isLower(a) ? [a, a - 32] : [a];
  if (!backward) {
    const next = anchors.map(c => bytes.indexOf(c, Math.max(0, from) + k));
    for (;;) {
      let i = 0;
      for (let j = 1; j < next.length; j++) if (next[j] >= 0 && (next[i] < 0 || next[j] < next[i])) i = j;
      const q = next[i];
      if (q < 0 || q - k > last) return -1;
      if (matchAt(bytes, q - k, pat, mask, ignoreCase)) return q - k;
      next[i] = bytes.indexOf(anchors[i], q + 1);
    }
  }
  const p = Math.min(last, from);
  if (p < 0) return -1;
  // lastIndexOf with a negative start counts from the end, so stop at 0 explicitly.
  const before = (c, q) => (q >= 0 ? bytes.lastIndexOf(c, q) : -1);
  const prev = anchors.map(c => before(c, p + k));
  for (;;) {
    let i = 0;
    for (let j = 1; j < prev.length; j++) if (prev[j] > prev[i]) i = j;
    const q = prev[i];
    if (q < k) return -1;
    if (matchAt(bytes, q - k, pat, mask, ignoreCase)) return q - k;
    prev[i] = before(anchors[i], q - 1);
  }
}

/**
 * Searches from `from` in one direction, then wraps around once.
 * Returns { offset, wrapped } or null when nothing matches.
 */
export function findWrapping(bytes, pattern, { from, backward = false, ignoreCase = false }) {
  let at = findBytes(bytes, pattern, { from, backward, ignoreCase });
  if (at >= 0) return { offset: at, wrapped: false };
  at = findBytes(bytes, pattern, { from: backward ? bytes.length : 0, backward, ignoreCase });
  return at >= 0 ? { offset: at, wrapped: true } : null;
}
