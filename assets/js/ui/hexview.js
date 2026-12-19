// Virtualised hex + ASCII pane, with byte colouring by Ogg region and
// highlighting of the selected node's byte ranges.

import { VirtualList } from './vlist.js';
import { hex2, hexN, asciiChar, escapeHtml, fmtOffset } from '../bytes.js';
import { nodeStart } from '../node.js';

export const HEX_WIDTHS = [1, 2, 4, 8, 16, 32, 64];
export const DEFAULT_HEX_WIDTH = 8;
const WIDTH_KEY = 'oggrok.hexWidth';
const ROW_HEIGHT = 20;

/** Selection colour family for a node type (C4). */
export function colourFamily(node) {
  switch (node.type) {
    case 'pageHeader': return 'header';
    case 'field': case 'toc': case 'mappingTable': case 'channelMapping': case 'demixing': return 'header';
    case 'segmentTable': case 'lacing': return 'segment';
    case 'packet': case 'packetPiece': case 'frame': case 'opusStream': case 'comment': case 'comments': case 'opaque': return 'packet';
    case 'junk': case 'unparsed': return 'junk';
    default: return 'neutral';
  }
}

export function loadHexWidth() {
  try {
    const w = Number(localStorage.getItem(WIDTH_KEY));
    return HEX_WIDTHS.includes(w) ? w : DEFAULT_HEX_WIDTH;
  } catch { return DEFAULT_HEX_WIDTH; }
}

function saveHexWidth(w) {
  try { localStorage.setItem(WIDTH_KEY, String(w)); } catch { /* storage unavailable: keep in memory only */ }
}

/** Index of the last range whose start is <= offset (ranges sorted by start), or -1. */
function lastStartingAtOrBefore(ranges, offset) {
  let lo = 0, hi = ranges.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid][0] <= offset) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

const sameRange = (a, b) => a === b || (!!a && !!b && a[0] === b[0] && a[1] === b[1]);

export class HexView {
  constructor(el, { widthSelect, status, onSelectOffset }) {
    this.el = el;
    this.status = status;
    this.onSelectOffset = onSelectOffset;
    this.bytes = new Uint8Array(0);
    this.regions = [];      // sorted [offset, length, headerLen, segLen | -1 for junk]
    this.selRanges = [];
    this.match = null;      // [offset, length] of the last search match
    this.play = null;       // [offset, length] of the page at the audio play position
    this.width = loadHexWidth();
    this.list = new VirtualList(el, { rowHeight: ROW_HEIGHT, renderRows: (a, b) => this.renderRows(a, b) });

    widthSelect.innerHTML = HEX_WIDTHS.map(w => `<option value="${w}">${w}</option>`).join('');
    widthSelect.value = String(this.width);
    widthSelect.addEventListener('change', () => this.setWidth(Number(widthSelect.value)));

    el.addEventListener('click', e => {
      const b = e.target.closest('[data-o]');
      if (b) this.onSelectOffset(Number(b.dataset.o));
    });
    el.addEventListener('mouseover', e => {
      const b = e.target.closest('[data-o]');
      if (b) this.showStatus(Number(b.dataset.o));
    });
  }

  setData(result) {
    this.bytes = result ? result.bytes : new Uint8Array(0);
    this.regions = [];
    if (result) {
      for (const p of result.pages) this.regions.push([p.offset, p.length, 27, p.headerLength]);
      for (const j of result.junk) this.regions.push([j.offset, j.length, -1, -1]);
      this.regions.sort((a, b) => a[0] - b[0]);
    }
    this.selRanges = [];
    this.match = null;
    this.play = null;
    this.status.textContent = '';
    this.list.el.scrollTop = 0;
    this.list.setCount(Math.ceil(this.bytes.length / this.width));
  }

  setWidth(w) {
    if (!HEX_WIDTHS.includes(w) || w === this.width) return;
    const topByte = Math.floor(this.list.topRow()) * this.width;
    this.width = w;
    saveHexWidth(w);
    this.list.setCount(Math.ceil(this.bytes.length / w));
    this.list.scrollToRow(Math.floor(topByte / w), 'top');
  }

  setSelection(node, reveal) {
    this.selRanges = node ? node.ranges : [];
    this.el.dataset.sel = node ? colourFamily(node) : '';
    if (reveal && node && node.ranges.length) this.reveal(nodeStart(node));
    else this.list.schedule();
  }

  // Selection, match and play-mark changes repaint on the next animation frame, so the several
  // changes that one selection makes (selection, then match, then reveal) cost one render.

  /** Outlines a search match (or clears it with null). */
  setMatch(range) {
    if (sameRange(range, this.match)) return;
    this.match = range;
    this.list.schedule();
  }

  /** Marks the bytes of the page at the play position (null clears it); with reveal, scrolls to it. */
  setPlaying(range, reveal = false) {
    if (!reveal && sameRange(range, this.play)) return;   // the play position moves within one page
    this.play = range;
    if (reveal && range) this.reveal(range[0]);
    else this.list.schedule();
  }

  /** Scrolls so the byte at `offset` is visible. */
  reveal(offset) {
    const row = Math.floor(offset / this.width);
    if (this.list.isRowVisible(row)) this.list.schedule();
    else this.list.scrollToRow(row, 'center');
  }

  regionClass(offset) {
    const i = lastStartingAtOrBefore(this.regions, offset);
    if (i < 0) return '';
    const [o, l, hdr, seg] = this.regions[i];
    if (offset >= o + l) return '';
    if (hdr < 0) return 'r-junk';
    const rel = offset - o;
    return rel < hdr ? 'r-hdr' : rel < seg ? 'r-seg' : 'r-data';
  }

  isSelected(offset, hint) {
    // `hint` caches the range index between consecutive offsets of one render.
    const rs = this.selRanges;
    if (!rs.length) return false;
    if (hint.i === undefined) hint.i = Math.max(0, lastStartingAtOrBefore(rs, offset));
    while (hint.i < rs.length && offset >= rs[hint.i][0] + rs[hint.i][1]) hint.i++;
    return hint.i < rs.length && offset >= rs[hint.i][0];
  }

  renderRows(first, last) {
    const w = this.width, bytes = this.bytes;
    const offDigits = Math.max(8, bytes.length.toString(16).length);
    const hint = {};
    const inside = (r, o) => r !== null && o >= r[0] && o < r[0] + r[1];
    let html = '';
    for (let r = first; r < last; r++) {
      const start = r * w;
      const end = Math.min(start + w, bytes.length);
      let hx = '', as = '';
      for (let o = start; o < end; o++) {
        const cls = this.regionClass(o) + (this.isSelected(o, hint) ? ' sel' : '') + ((o - start) % 8 === 7 ? ' g8' : '')
          + (inside(this.match, o) ? ' match' : '') + (inside(this.play, o) ? ' play' : '');
        const b = bytes[o];
        hx += `<span data-o="${o}" class="${cls}">${hex2(b)}</span>`;
        as += `<span data-o="${o}" class="${cls}">${escapeHtml(asciiChar(b))}</span>`;
      }
      for (let o = end; o < start + w; o++) {
        hx += `<span class="pad${(o - start) % 8 === 7 ? ' g8' : ''}">  </span>`;
        as += '<span class="pad"> </span>';
      }
      html += `<div class="hrow"><span class="off">${hexN(start, offDigits)}</span><span class="hx">${hx}</span><span class="as">${as}</span></div>`;
    }
    return html;
  }

  showStatus(offset) {
    const b = this.bytes[offset];
    const region = { 'r-hdr': 'page header', 'r-seg': 'segment table', 'r-data': 'page data', 'r-junk': 'non-Ogg data' }[this.regionClass(offset)] || '';
    this.status.textContent = `Offset ${fmtOffset(offset)} · byte 0x${hex2(b)} (${b})${region ? ' · ' + region : ''}`;
  }
}
