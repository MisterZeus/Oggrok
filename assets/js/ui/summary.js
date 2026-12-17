// File summary in the details pane (D36): shown when the file, a chain link or a
// logical stream is selected.

import { escapeHtml, fmtInt, hexN } from '../bytes.js';
import { abbrHtml } from '../abbr.js';
import { formatTime } from '../search.js';
import { BANDWIDTH_NAME } from '../opus.js';
import { parsePictureBlock, pictureSummary } from '../comments.js';

const MAX_STREAM_ROWS = 200;
const MAX_TAG_VALUE = 200;

const kbps = b => (b === null || b === undefined ? '–' : `${(b / 1000).toFixed(1)} kbit/s`);
const pct = (n, total) => (total ? `${((100 * n) / total).toFixed(1)}%` : '');
const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);
const durText = d => (d === null || d === undefined ? '–' : `${formatTime(d)} (${d.toFixed(3)} s)`);

function kv(rows) {
  return '<table class="kv">' + rows.filter(Boolean).map(([k, v]) => `<tr><th>${abbrHtml(k)}</th><td>${v}</td></tr>`).join('') + '</table>';
}

/** A table of counts with percentages, most frequent first. */
function mixTable(title, counts, total, name = k => k) {
  const rows = Object.entries(counts).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (!rows.length) return '';
  return `<tr><th colspan="3" class="mix-title">${title}</th></tr>`
    + rows.map(([k, n]) => `<tr><td>${abbrHtml(name(k))}</td><td class="num">${fmtInt(n)}</td><td class="num">${pct(n, total)}</td></tr>`).join('');
}

function opusRows(s) {
  const o = s.opus;
  if (!o) return [];
  const family = { 0: '0 (mono or stereo)', 1: '1 (Vorbis channel order)', 2: '2 (ambisonics)', 3: '3 (ambisonics, demixing matrix)', 255: '255 (unidentified)' }[o.family] ?? String(o.family);
  return [
    ['Channels', String(s.channels)],
    ['Sample rate', `48,000 Hz decoded${o.inputRate ? ` · input ${fmtInt(o.inputRate)} Hz` : ''}`],
    ['Pre-skip', `${fmtInt(o.preSkip)} samples (${(o.preSkip / 48).toFixed(2)} ms)`],
    ['Output gain', `${(o.gain / 256).toFixed(2)} dB`],
    ['Mapping family', escapeHtml(family)],
    o.family !== 0 ? ['Opus streams', `${o.streams} (${o.coupled} coupled)`] : null,
  ];
}

function vorbisRows(s) {
  const v = s.vorbis;
  if (!v) return [];
  const br = x => (x > 0 ? `${fmtInt(x)} bit/s` : 'not set');
  return [
    ['Channels', String(s.channels)],
    ['Sample rate', `${fmtInt(s.rate)} Hz`],
    ['Nominal bitrate', br(v.bitrateNominal)],
    v.bitrateMax > 0 || v.bitrateMin > 0 ? ['Bitrate range', `${br(v.bitrateMin)} to ${br(v.bitrateMax)}`] : null,
    ['Block sizes', `${fmtInt(v.blocksize0)} and ${fmtInt(v.blocksize1)} samples`],
    ['Codebooks', fmtInt(v.codebooks)],
  ];
}

function tagsHtml(s) {
  if (s.vendor === null && !s.comments.length) return '';
  let html = '<h4>Tags</h4>';
  if (s.vendor !== null) html += kv([['Vendor', escapeHtml(clip(s.vendor, MAX_TAG_VALUE))]]);
  if (s.comments.length) {
    html += '<table class="kv tags">' + s.comments.map(({ key, value }) => {
      let v = escapeHtml(clip(value, MAX_TAG_VALUE));
      if (key.toUpperCase() === 'METADATA_BLOCK_PICTURE') {
        const pic = parsePictureBlock(value);
        v = pic.error ? `<span class="muted">picture (unreadable: ${escapeHtml(pic.error)})</span>` : `picture: ${escapeHtml(pictureSummary(pic))}`;
      }
      return `<tr><th>${escapeHtml(clip(key, 60))}</th><td>${v}</td></tr>`;
    }).join('') + '</table>';
  }
  return html;
}

function mixHtml(s) {
  const m = s.opus?.mix;
  if (!m || !m.packets) return '';
  const frame = k => `${Number(k) / 48} ms`;
  return `<h4>${abbrHtml('Audio packets by TOC byte')}</h4><table class="mix">`
    + mixTable('Mode', m.mode, m.packets)
    + mixTable('Bandwidth', m.bandwidth, m.packets, k => BANDWIDTH_NAME[k] ?? k)
    + mixTable('Frame size', m.frameSamples, m.packets, frame)
    + mixTable('Coding', m.channels, m.packets)
    + '</table>';
}

/** Full summary of one logical stream. */
export function streamSummaryHtml(s, { heading = true } = {}) {
  let html = heading ? `<h4>Stream 0x${hexN(s.serial)} · ${escapeHtml(s.codec)}</h4>` : '';
  html += kv([
    ['Duration', durText(s.duration)],
    ['Average bitrate', `${kbps(s.bitrate)} <span class="muted">(all pages)</span>`],
    s.peakBitrate !== null ? ['Peak bitrate', `${kbps(s.peakBitrate)} <span class="muted">(over ≥ 1 s of pages)</span>`] : null,
    ...(s.codec === 'Opus' ? opusRows(s) : s.codec === 'Vorbis' ? vorbisRows(s) : []),
    ['Pages', fmtInt(s.pages)],
    ['Packets', `${fmtInt(s.packets)}${s.audioPackets ? ` (${fmtInt(s.audioPackets)} audio)` : ''}`],
    ['Bytes', fmtInt(s.bytes)],
  ]);
  return html + mixHtml(s) + tagsHtml(s);
}

function streamTable(streams, chained) {
  const shown = streams.slice(0, MAX_STREAM_ROWS);
  return '<table class="streams"><tr>' + (chained ? '<th>Link</th>' : '')
    + '<th>Serial</th><th>Codec</th><th>Channels</th><th>Duration</th><th>Bitrate</th></tr>'
    + shown.map(s => '<tr>' + (chained ? `<td class="num">${s.link + 1}</td>` : '')
      + `<td><code>${hexN(s.serial)}</code></td><td>${escapeHtml(s.codec)}</td><td class="num">${s.channels ?? '–'}</td>`
      + `<td class="num">${formatTime(s.duration)}</td><td class="num">${s.bitrate ? (s.bitrate / 1000).toFixed(1) : '–'}</td></tr>`).join('')
    + '</table>'
    + (streams.length > shown.length ? `<p class="muted">… and ${fmtInt(streams.length - shown.length)} more streams.</p>` : '');
}

/** Summary HTML for a selected node, or '' if the node has none. */
export function summaryHtml(node, summary) {
  if (!summary) return '';
  if (node.type === 'file') {
    const audio = summary.streams.filter(s => s.duration !== null);
    let html = '<h4>Summary</h4>' + kv([
      ['Duration', durText(summary.duration)],
      ['Average bitrate', `${kbps(summary.bitrate)} <span class="muted">(whole file)</span>`],
      summary.chained ? ['Chain links', fmtInt(summary.links.length)] : null,
      ['Logical streams', fmtInt(summary.streams.length)],
      ['Ogg pages', fmtInt(summary.pages)],
      ['Packets', fmtInt(summary.packets)],
    ]);
    // One audio stream: show it in full. Otherwise, a table with a row per stream.
    if (summary.streams.length === 1 || (audio.length === 1 && !summary.chained)) html += streamSummaryHtml(audio[0] ?? summary.streams[0]);
    else html += '<h4>Streams</h4>' + streamTable(summary.streams, summary.chained) + '<p class="muted">Select a stream in the tree for its details and tags.</p>';
    return html;
  }
  if (node.type === 'link') {
    const l = summary.links.find(x => x.index === node.link);
    if (!l) return '';
    return '<h4>Chain link</h4>' + kv([
      ['Starts at', durText(l.start)],
      ['Duration', durText(l.duration)],
      ['Average bitrate', kbps(l.bitrate)],
      ['Bytes', fmtInt(l.bytes)],
    ]) + l.streams.map(s => streamSummaryHtml(s)).join('');
  }
  if (node.type === 'stream' && node.stream) {
    const s = summary.streams.find(x => x.serial === node.stream.serial && x.link === node.stream.link);
    return s ? '<h4>Summary</h4>' + streamSummaryHtml(s, { heading: false }) : '';
  }
  return '';
}
