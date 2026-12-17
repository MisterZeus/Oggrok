// Playback times of pages and packets, for the summary, the audio sync and "go to time"
// (Phase 3, D37). Pure: no DOM.
//
// A stream's times come from its granule positions: Opus (granule − start − pre-skip) / 48000,
// Vorbis granule / sample rate. In a chained file, each link starts where the previous
// link ended; a link lasts as long as its longest stream.

import { isNegativeGranule } from './packet.js';
import { opusDuration, opusPacketSamples } from './opus.js';
import { vorbisDuration } from './vorbis.js';

const OPUS_RATE = 48000;

/** True if the stream has the headers needed to turn granules into time. */
export function isTimed(s) {
  return (s.codec === 'Opus' && !!s.opus?.head) || (s.codec === 'Vorbis' && s.vorbis?.id?.rate > 0);
}

/** Duration in seconds of a stream, or null if it cannot be told. */
export function streamDuration(s) {
  if (s.codec === 'Opus') return opusDuration(s);
  if (s.codec === 'Vorbis') return vorbisDuration(s);
  return null;
}

/** Index (in s.pages) of the stream's first page after its header packets. */
export function firstAudioPage(s) {
  const n = s.codec === 'Opus' ? s.opus?.audioStart ?? 1 : s.vorbis?.audioStart ?? 0;
  const lastHeader = s.packets[n - 1];
  return lastHeader ? lastHeader.lastPage.streamIndex + 1 : 0;
}

/** True if the page's granule position is a usable sample position. */
export function hasTime(page) {
  return page.completesPacket && page.granule !== -1n && !isNegativeGranule(page.granule);
}

function granuleSeconds(s, g) {
  if (s.codec === 'Opus') return Math.max(0, Number(g - s.opus.startGranule) - s.opus.head.preSkip) / OPUS_RATE;
  return Number(g) / s.vorbis.id.rate;
}

/**
 * Works out a start and end time for every audio page of every timed stream.
 * Returns {
 *   links: [{ index, start, duration, streams }],
 *   total,                 // seconds, all links
 *   start, end,            // Float64Array by physical page index; NaN for pages without a time
 *   order, orderEnd,       // pages of each link's first timed stream, in file order, for time → page
 * }
 * A page on which no packet ends gets the times of the page where its packet ends.
 */
export function buildTimeline(result) {
  const { pages, streams } = result;
  const start = new Float64Array(pages.length).fill(NaN);
  const end = new Float64Array(pages.length).fill(NaN);

  const links = [];
  for (const s of streams) {
    const l = links[s.link] ??= { index: s.link, start: 0, duration: 0, streams: [] };
    l.streams.push(s);
  }
  let t = 0;
  for (const l of links) {
    if (!l) continue;
    l.start = t;
    l.duration = Math.max(0, ...l.streams.map(s => streamDuration(s) ?? 0));
    t += l.duration;
  }

  const order = [];
  for (const l of links) {
    if (!l) continue;
    let primary = true;
    for (const s of l.streams) {
      if (!isTimed(s)) continue;
      const first = firstAudioPage(s);
      let prevEnd = null;
      let waiting = [];
      for (let k = first; k < s.pages.length; k++) {
        const pg = s.pages[k];
        waiting.push(pg.index);
        if (!hasTime(pg)) continue;
        const e = l.start + granuleSeconds(s, pg.granule);
        let st = prevEnd;
        if (st === null) {
          // First audio page: it starts its own samples before its granule.
          const samples = s.codec === 'Opus' ? s.opus.pageSamples?.[k] ?? 0 : 0;
          st = s.codec === 'Opus' ? Math.max(l.start, e - samples / OPUS_RATE) : l.start;
        }
        st = Math.min(st, e);   // a granule that goes backwards gives an empty span
        for (const i of waiting) { start[i] = st; end[i] = e; }
        waiting = [];
        prevEnd = e;
      }
      const tail = prevEnd ?? l.start;
      for (const i of waiting) { start[i] = tail; end[i] = tail; }
      if (primary) {
        for (let k = first; k < s.pages.length; k++) order.push(s.pages[k].index);
        primary = false;
      }
    }
  }
  order.sort((a, b) => a - b);
  // Running maximum, so that a binary search works even if a granule goes backwards.
  const orderEnd = new Float64Array(order.length);
  let max = -Infinity;
  order.forEach((i, k) => { max = Math.max(max, end[i]); orderEnd[k] = max; });

  return { links: links.filter(Boolean), total: t, start, end, order: Int32Array.from(order), orderEnd };
}

/** Physical index of the page that plays at `t` seconds, or -1 if no page has a time. */
export function pageAtTime(tl, t) {
  const n = tl.order.length;
  if (!n) return -1;
  let lo = 0, hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tl.orderEnd[mid] > t) hi = mid; else lo = mid + 1;
  }
  return tl.order[lo];
}

/** Start time of a page, or NaN (header page, or a stream without a time base). */
export function pageTime(tl, page) { return tl.start[page.index]; }

/**
 * Start time of a packet's audio, or NaN for header packets. Opus counts back from the
 * granule of the page where the packet ends, using the durations of the packets that end
 * there (RFC 7845 §4). Vorbis packet durations need the setup header (D17), so the page's
 * time span is shared evenly between the packets that end on it.
 */
export function packetTime(result, tl, packet) {
  const s = packet.stream;
  if (!isTimed(s)) return NaN;
  const audioStart = s.codec === 'Opus' ? s.opus.audioStart : s.vorbis.audioStart;
  if (packet.index < audioStart) return NaN;
  const lp = packet.lastPage;
  const st = tl.start[lp.index], e = tl.end[lp.index];
  if (Number.isNaN(st)) return NaN;
  const ending = lp.packets.filter(q => q.lastPage === lp);
  const k = ending.indexOf(packet);
  if (k < 0 || !hasTime(lp)) return st;
  if (s.codec === 'Opus') {
    let samples = 0;
    for (let i = k; i < ending.length; i++) samples += opusPacketSamples(result.bytes, s, ending[i]);
    const link = tl.links.find(l => l.index === s.link);
    return Math.max(link ? link.start : 0, e - samples / OPUS_RATE);
  }
  return st + (e - st) * (k / ending.length);
}

/**
 * Pages to go to for a granule position: in each stream, the first page whose granule
 * is at least `g`. In file order.
 */
export function pagesAtGranule(result, g) {
  const out = [];
  for (const s of result.streams) {
    const pg = s.pages.find(p => hasTime(p) && p.granule >= g);
    if (pg) out.push(pg);
  }
  return out.sort((a, b) => a.offset - b.offset);
}
