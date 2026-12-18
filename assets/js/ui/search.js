// Search and go-to bar (D38): offset, page number, granule position, time, hex bytes, text.

import { parseInteger, parseTime, formatTime, parseHexPattern, textPattern, findWrapping } from '../search.js';
import { fmtInt, hexN } from '../bytes.js';

const MODE_KEY = 'oggrok.searchMode';

export const MODES = {
  offset: { label: 'Offset', placeholder: '0x1A2B, 1A2Bh or 6699' },
  page: { label: 'Page', placeholder: 'page sequence number' },
  granule: { label: 'Granule', placeholder: 'granule position' },
  time: { label: 'Time', placeholder: 'seconds, or m:ss.s' },
  hex: { label: 'Hex bytes', placeholder: '4F 67 67 53 (?? = any byte)' },
  text: { label: 'Text', placeholder: 'text (UTF-8)' },
};

export class SearchBar {
  /**
   * `host` gives the file and acts on results:
   *   result(), timeline(), cursor() → offset to search from,
   *   showMatch(offset, length), showPage(page, time | NaN, seek), showOffset(offset),
   *   pageAtTime(timeline, t), pagesAtGranule(result, g) (from timeline.js, loaded lazily: D47)
   */
  constructor({ form, mode, input, ignoreCase, prev, status }, host) {
    Object.assign(this, { form, modeEl: mode, input, ignoreCase, status, host });
    this.last = null;   // { key, at } where `at` is a match offset or a candidate index

    mode.innerHTML = Object.entries(MODES).map(([k, m]) => `<option value="${k}">${m.label}</option>`).join('');
    let saved = null;
    try { saved = localStorage.getItem(MODE_KEY); } catch { /* storage unavailable */ }
    mode.value = MODES[saved] ? saved : 'offset';
    this.onMode();
    mode.addEventListener('change', () => {
      try { localStorage.setItem(MODE_KEY, mode.value); } catch { /* storage unavailable */ }
      this.onMode();
      input.focus();
    });

    form.addEventListener('submit', e => { e.preventDefault(); this.run(false); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); this.run(true); }
      if (e.key === 'Escape') { input.blur(); this.say(''); }
    });
    input.addEventListener('input', () => this.say(''));
    prev.addEventListener('click', () => this.run(true));
    // `next` is the form's submit button: the submit handler runs it.
  }

  onMode() {
    this.input.placeholder = MODES[this.modeEl.value].placeholder;
    this.ignoreCase.closest('label').hidden = this.modeEl.value !== 'text';
    this.last = null;
    this.say('');
  }

  /** Focuses the input, optionally switching mode first. */
  focus(mode) {
    if (mode && MODES[mode] && this.modeEl.value !== mode) { this.modeEl.value = mode; this.onMode(); }
    this.input.focus();
    this.input.select();
  }

  /** Forgets the last match, so the next search starts from the selection. */
  forgetPosition() { this.last = null; }

  say(text, kind = '') {
    this.status.textContent = text;
    this.status.className = `search-status${kind ? ' ' + kind : ''}`;
  }

  run(backward) {
    const result = this.host.result();
    if (!result) return;
    const mode = this.modeEl.value;
    const text = this.input.value;
    if (!text.trim()) { this.say('Type something to look for.', 'bad'); return; }
    const key = `${mode}|${text}|${mode === 'text' && this.ignoreCase.checked}`;
    const again = this.last && this.last.key === key;
    try {
      this[mode](result, text, backward, again, key);
    } catch (err) {
      console.error(err);
      this.say(err.message, 'bad');
    }
  }

  offset(result, text) {
    const n = parseInteger(text);
    if (n === null) return this.say('Not a number: use decimal, 0x1A2B or 1A2Bh.', 'bad');
    if (n >= BigInt(result.bytes.length)) return this.say(`Past the end: the file has ${fmtInt(result.bytes.length)} bytes.`, 'bad');
    this.host.showOffset(Number(n));
    this.say(`Offset 0x${hexN(Number(n))}`);
  }

  /** Steps through `candidates` (pages) on repeated searches for the same thing. */
  cycle(candidates, backward, again, key, describe) {
    const n = candidates.length;
    const at = again ? (this.last.at + (backward ? n - 1 : 1)) % n : backward ? n - 1 : 0;
    this.last = { key, at };
    const page = candidates[at];
    this.host.showPage(page, NaN, false);
    this.say(`${describe(page)}${n > 1 ? ` · ${at + 1} of ${n} (Enter for the next)` : ''}`);
  }

  page(result, text, backward, again, key) {
    const n = parseInteger(text);
    if (n === null) return this.say('Not a page number.', 'bad');
    const pages = result.pages.filter(p => BigInt(p.sequence) === n);
    if (!pages.length) return this.say(`No page has sequence number ${n}.`, 'bad');
    const multi = new Set(result.pages.map(p => p.serial)).size > 1;
    this.cycle(pages, backward, again, key, p => `Page ${p.sequence}${multi ? ` of stream 0x${hexN(p.serial)}` : ''} at 0x${hexN(p.offset)}`);
  }

  granule(result, text, backward, again, key) {
    const g = parseInteger(text);
    if (g === null) return this.say('Not a granule position.', 'bad');
    const pages = this.host.pagesAtGranule(result, g);
    if (!pages.length) return this.say(`No page has a granule position of ${g} or more.`, 'bad');
    this.cycle(pages, backward, again, key, p => `Page ${p.sequence} · granule ${p.granule}${p.granule === g ? '' : ' (the first one past it)'}`);
  }

  time(result, text) {
    const t = parseTime(text);
    if (t === null) return this.say('Not a time: use seconds (83.5) or m:ss.s (1:23.5).', 'bad');
    const tl = this.host.timeline();
    const idx = this.host.pageAtTime(tl, t);
    if (idx < 0) return this.say('This file has no timed audio pages.', 'bad');
    const page = result.pages[idx];
    this.host.showPage(page, t, true);
    const past = t > tl.total ? ` (past the end, ${formatTime(tl.total)})` : '';
    this.say(`${formatTime(t)}${past} plays from page ${page.sequence} at 0x${hexN(page.offset)}`);
  }

  hex(result, text, backward, again, key) {
    const pat = parseHexPattern(text);
    if (pat.error) return this.say(pat.error, 'bad');
    this.find(result, pat, backward, again, key, false);
  }

  text(result, text, backward, again, key) {
    this.find(result, textPattern(text), backward, again, key, this.ignoreCase.checked);
  }

  find(result, pattern, backward, again, key, ignoreCase) {
    const bytes = result.bytes;
    const base = again ? this.last.at : this.host.cursor();
    const from = again ? base + (backward ? -1 : 1) : backward ? base - 1 : base;
    const t0 = performance.now();
    const hit = findWrapping(bytes, pattern, { from, backward, ignoreCase });
    const ms = performance.now() - t0;
    if (!hit) { this.last = null; return this.say(`Not found${ms > 200 ? ` (${Math.round(ms)} ms)` : ''}.`, 'bad'); }
    this.last = { key, at: hit.offset };
    this.host.showMatch(hit.offset, pattern.bytes.length);
    this.say(`Found at 0x${hexN(hit.offset)}${hit.wrapped ? ` · wrapped around the ${backward ? 'start' : 'end'}` : ''}`);
  }
}
