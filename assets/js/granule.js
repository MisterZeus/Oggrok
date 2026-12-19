// Header placement and granule position checks shared by the codec layers (D55). Every
// codec uses the placement checks (first packet alone on page 0, comment header on page 1,
// headers finishing their page, header page granules, a stream with no data).
// `checkGranules` is for codecs whose granule counts samples (or frames) at the end of the
// last packet that completes on a page: FLAC (RFC 9639 §10.1) and Speex (Speex manual §7.3).
// Opus has its own granule rules (pre-skip, end trimming, RFC 7845 §4).
// Pure: no DOM.

import { issue, addIssue, isNegativeGranule, granuleHex } from './packet.js';

/**
 * Walks the audio pages of stream `s`, from stream page index `first`, and checks that each
 * page's granule is the previous one plus the units (`units[k]`, samples or frames) of the
 * packets that complete on page k. A page marked in `unknown` (a malformed or incomplete
 * packet ends on it), a sequence gap or a negative granule restarts the check.
 *
 * Options:
 *   spec         the spec reference for the messages
 *   unit         'samples' or 'frames'
 *   below        severity when the first audio page's granule is below its units (null: allowed, as info)
 *   belowNote    why that can happen, for the info message
 *   trim         severity when the last (EOS) page ends early (null: same as any mismatch)
 *   mismatch     severity of a continuity break
 *   negative     severity of a negative granule (D32)
 *
 * Returns { lastGranule, startGranule }: the last usable granule, and the position of the
 * first sample when the first page's granule exceeds its units (a cropped or live start).
 */
export function checkGranules(s, first, units, unknown, opts) {
  const { spec, unit = 'samples', below = 'warning', belowNote = '', trim = null, mismatch = 'warning', negative = 'warning' } = opts;
  let lastGranule = null, startGranule = 0n;
  let prev = null, firstSeen = false, broken = false;
  for (let i = first; i < s.pages.length; i++) {
    const pg = s.pages[i];
    if (i > 0 && pg.sequence !== ((s.pages[i - 1].sequence + 1) >>> 0)) broken = true;
    if (!pg.completesPacket || pg.granule === -1n) continue;
    const g = pg.granule;
    const field = (sev, msg) => pg.issues.push(issue(sev, msg, spec, pg.offset + 6, 8, 'granule'));
    if (isNegativeGranule(g)) {
      field(negative, `Granule position ${g} (stored as ${granuleHex(g)}) is negative, so it is not a ${unit === 'frames' ? 'frame count' : 'sample position'}`);
      broken = true;
      continue;
    }
    lastGranule = g;
    const n = BigInt(units[i]);
    if (unknown[i] || broken) { prev = g; firstSeen = true; broken = false; continue; }
    if (!firstSeen) {
      if (g > n) {
        startGranule = g - n;
        field('info', `Stream starts at ${unit === 'frames' ? 'frame' : 'sample'} ${g - n} (granule ${g} minus the ${n} ${unit} that complete on this page): the start was cropped, or a live stream was joined`);
      } else if (g < n) {
        if (below) field(below, `First audio page: granule position ${g} is smaller than the ${n} ${unit} that complete on it`);
        else field('info', `First audio page: granule position ${g} is ${n - g} ${unit} below the ${n} that complete on it${belowNote}`);
      }
    } else {
      const expected = prev + n;
      const eos = i === s.pages.length - 1;
      if (g !== expected) {
        if (eos && trim && g < expected) {
          field(trim, `End trimming: the last page's granule position ${g} is ${expected - g} ${unit} short of the ${n} that complete on it, so they are discarded`);
        } else {
          field(mismatch, `Granule position ${g} should be ${expected}: the previous granule (${prev}) plus the ${n} ${unit} that complete on this page`);
        }
      }
    }
    prev = g;
    firstSeen = true;
  }
  return { lastGranule, startGranule };
}

/** Index (in s.pages) of the first page after the header packets [0, audioStart). */
export function firstPageAfter(s, audioStart) {
  const last = s.packets[audioStart - 1];
  return last ? last.lastPage.streamIndex + 1 : 0;
}

/** Header pages (up to and including the last header packet's page) must have granule 0. */
export function checkHeaderGranules(s, audioStart, severity, spec) {
  const end = firstPageAfter(s, audioStart);
  for (let k = 0; k < end && k < s.pages.length; k++) {
    const p = s.pages[k];
    if (p.granule !== 0n && p.granule !== -1n) {
      p.issues.push(issue(severity, `Header page granule position must be 0, not ${p.granule}`, spec, p.offset + 6, 8, 'granule'));
    }
  }
}

/** A stream that ends after its headers has nothing to play (D32). */
export function checkHasData(s, audioStart, spec, what = 'audio data') {
  const pk = s.packets;
  if (pk.length === audioStart && pk.length > 0 && pk.at(-1).complete) {
    const last = s.pages.at(-1);
    s.issues.push(issue('warning', `No ${what}: the stream ends after its headers`, spec, last.offset, last.length));
  }
}

/**
 * The header packets [0, n) must finish their page: the first data packet starts a fresh page.
 * `name` is the last header packet's name in the message.
 */
export function checkFreshPage(s, n, spec, what = 'audio data', name = 'last header packet') {
  const pk = s.packets;
  const hdr = pk[n - 1];
  if (!hdr) return;
  const lp = hdr.lastPage;
  if (lp.packets.at(-1) !== hdr || pk[n]?.firstPage === lp) {
    lp.issues.push(issue('error', `The ${name} must finish its page: ${what} must start on a fresh page`, spec, lp.offset, lp.length));
  }
}

/** The second packet (the comment header) must begin the stream's second page. */
export function checkSecondPage(s, spec, name) {
  const p = s.packets[1];
  if (p && p.firstPage.streamIndex !== 1) {
    addIssue(p, issue('error', `The ${name} must begin on the second page of the stream`, spec, p.ranges[0]?.[0] ?? p.firstPage.offset, 1, 'packet'));
  }
}

/** The first packet must be alone on the first page, and complete on it. */
export function checkAlone(s, spec, name) {
  const page0 = s.pages[0], p0 = s.packets[0];
  if (!p0 || !page0) return;
  if (p0.firstPage !== page0 || p0.lastPage !== page0 || page0.packets.length !== 1 || s.packets[1]?.firstPage === page0) {
    page0.issues.push(issue('error', `The ${name} must be alone on the first page, and complete on it`, spec, page0.offset, page0.length));
  }
}

/** Duration in seconds from the last usable granule, a start offset and a rate (units per second). */
export function granuleDuration(lastGranule, startGranule, rate) {
  if (lastGranule === null || !(rate > 0)) return null;
  return Math.max(0, Number(lastGranule - startGranule)) / rate;
}
