// File summary (Phase 3, D36): duration, bitrates, codec parameters, tags, and page and
// packet counts, for the whole file, each chain link and each logical stream.
// Pure: no DOM. Takes a parseOgg result and its timeline (timeline.js).

import { streamDuration, firstAudioPage, hasTime } from './timeline.js';

/** Bitrates are measured over windows of at least this many seconds. */
export const PEAK_WINDOW = 1;

/**
 * Highest bitrate of a stream over any run of consecutive audio pages lasting at least
 * PEAK_WINDOW seconds, counting whole pages (headers included). Null if the stream is shorter.
 */
export function peakBitrate(tl, s) {
  const chunks = [];   // a page with a time, plus any earlier pages whose packet ends on it
  let acc = 0;
  for (let k = firstAudioPage(s); k < s.pages.length; k++) {
    const pg = s.pages[k];
    acc += pg.length;
    if (!hasTime(pg) || Number.isNaN(tl.end[pg.index])) continue;
    chunks.push({ bytes: acc, start: tl.start[pg.index], end: tl.end[pg.index] });
    acc = 0;
  }
  let best = null;
  let j = 0, sum = 0;   // window chunks[i..j), with `sum` bytes
  for (let i = 0; i < chunks.length; i++) {
    while (j < chunks.length && (j <= i || chunks[j - 1].end - chunks[i].start < PEAK_WINDOW)) sum += chunks[j++].bytes;
    const span = chunks[j - 1].end - chunks[i].start;
    if (span < PEAK_WINDOW) break;
    const rate = (sum * 8) / span;
    if (best === null || rate > best) best = rate;
    sum -= chunks[i].bytes;
  }
  return best;
}

function streamSummary(tl, s) {
  let bytes = 0;
  for (const p of s.pages) bytes += p.length;
  const duration = streamDuration(s);
  const out = {
    serial: s.serial, codec: s.codec, link: s.link,
    pages: s.pages.length, packets: s.packets.length, audioPackets: 0, bytes,
    duration, bitrate: duration > 0 ? (bytes * 8) / duration : null, peakBitrate: null,
    channels: null, rate: null, vendor: null, comments: [],
    opus: null, vorbis: null,
  };
  if (s.codec === 'Opus' && s.opus) {
    const o = s.opus, h = o.head;
    out.audioPackets = Math.max(0, s.packets.length - o.audioStart);
    out.vendor = o.vendor;
    out.comments = o.comments;
    if (h) {
      out.channels = h.channels;
      out.rate = 48000;
      out.opus = {
        version: h.version, inputRate: h.inputRate, preSkip: h.preSkip, gain: h.gain,
        family: h.family, streams: h.streams, coupled: h.coupled, mix: o.mix,
      };
    }
  } else if (s.codec === 'Vorbis' && s.vorbis) {
    const v = s.vorbis, id = v.id;
    out.audioPackets = Math.max(0, s.packets.length - v.audioStart);
    out.vendor = v.vendor;
    out.comments = v.comments;
    if (id) {
      out.channels = id.channels;
      out.rate = id.rate;
      out.vorbis = {
        bitrateNominal: id.bitrateNominal, bitrateMax: id.bitrateMax, bitrateMin: id.bitrateMin,
        blocksize0: id.blocksize0, blocksize1: id.blocksize1, codebooks: v.codebooks,
      };
    }
  }
  if (duration > 0) out.peakBitrate = peakBitrate(tl, s);
  return out;
}

/**
 * Returns {
 *   bytes, duration, bitrate, pages, packets, chained,
 *   links: [{ index, start, duration, bytes, bitrate, streams: [stream summary] }],
 *   streams: [stream summary]   // same objects, in BOS order
 * }
 */
export function summarize(result, tl) {
  const streams = result.streams.map(s => streamSummary(tl, s));
  const links = tl.links.map(l => {
    const ss = streams.filter(x => x.link === l.index);
    const bytes = ss.reduce((n, x) => n + x.bytes, 0);
    return { index: l.index, start: l.start, duration: l.duration, bytes, bitrate: l.duration > 0 ? (bytes * 8) / l.duration : null, streams: ss };
  });
  const bytes = result.bytes.length;
  return {
    bytes, duration: tl.total, bitrate: tl.total > 0 ? (bytes * 8) / tl.total : null,
    pages: result.pages.length,
    packets: result.streams.reduce((n, s) => n + s.packets.length, 0),
    chained: links.length > 1,
    links, streams,
  };
}
