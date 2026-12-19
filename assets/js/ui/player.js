// Audio sync (D37): the <audio> element's position is mapped to the Ogg page that plays
// at that time, which the tree and hex views mark. Clicking a page or packet seeks to it,
// and "Follow" selects each page as playback reaches it.

import { formatTime } from '../search.js';
import { fmtInt } from '../bytes.js';

const SEEK_KEY = 'oggrok.seekOnClick';
const FOLLOW_KEY = 'oggrok.followPlayback';

function loadFlag(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch { return fallback; }
}

function saveFlag(key, on) {
  try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* storage unavailable: keep in memory only */ }
}

export class PlayerSync {
  /**
   * @param {{audio: HTMLAudioElement, status: HTMLElement, seekBox: HTMLInputElement,
   *   followBox: HTMLInputElement, onPlaying: (page|null) => void, onFollow: (page) => void,
   *   pageAtTime: (timeline, t) => index}} opts
   * `pageAtTime` comes from timeline.js, which main.js loads lazily (D47).
   */
  constructor({ audio, status, errorBox, seekBox, followBox, onPlaying, onFollow, pageAtTime }) {
    Object.assign(this, { audio, status, errorBox, seekBox, followBox, onPlaying, onFollow, pageAtTime });
    this.result = null;
    this.tl = null;
    this.playing = -1;      // physical index of the page at the play position
    this.active = false;    // true once the audio has been played or sought

    seekBox.checked = loadFlag(SEEK_KEY, true);
    followBox.checked = loadFlag(FOLLOW_KEY, false);
    seekBox.addEventListener('change', () => saveFlag(SEEK_KEY, seekBox.checked));
    followBox.addEventListener('change', () => saveFlag(FOLLOW_KEY, followBox.checked));

    const wake = () => { this.active = true; this.update(); };
    audio.addEventListener('play', wake);
    audio.addEventListener('seeked', wake);
    audio.addEventListener('timeupdate', () => { if (this.active) this.update(); });
    audio.addEventListener('emptied', () => this.reset());
    // A file Oggrok reads is not always one the browser can play (Theora video, Speex, or Ogg
    // FLAC in some browsers): say so instead of leaving a player that does nothing (D55).
    audio.addEventListener('error', () => {
      if (!audio.getAttribute('src') || !audio.error) return;   // the source was just removed
      const code = audio.error.code;
      errorBox.textContent = code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED ? 'This browser cannot play this file.'
        : code === MediaError.MEDIA_ERR_DECODE ? 'Playback stopped: the browser could not decode the audio.'
          : 'Playback failed.';
    });
  }

  get seekOnClick() { return this.seekBox.checked; }

  /** A new file (or none): forget the play position. */
  setFile(result, tl) {
    this.result = result;
    this.tl = tl;
    this.reset();
  }

  reset() {
    this.active = false;
    this.errorBox.textContent = '';
    if (this.playing !== -1) { this.playing = -1; this.onPlaying(null); }
    this.status.textContent = '';
  }

  /** Moves the play position to `t` seconds. The page there is marked, but not selected. */
  seek(t) {
    if (!this.tl || !Number.isFinite(t) || this.audio.hidden) return;
    try { this.audio.currentTime = Math.max(0, t); } catch { return; }
    this.active = true;
    this.update(t, false);
  }

  update(t = this.audio.currentTime, follow = true) {
    if (!this.tl) return;
    const idx = this.pageAtTime(this.tl, t);
    const page = idx >= 0 ? this.result.pages[idx] : null;
    this.status.textContent = page
      ? `${formatTime(t)} · page ${fmtInt(page.sequence)}${this.tl.links.length > 1 ? ` of chain link ${page.stream.link + 1}` : ''}`
      : formatTime(t);
    if (idx === this.playing) return;
    this.playing = idx;
    this.onPlaying(page);
    if (page && follow && this.followBox.checked && !this.audio.paused) this.onFollow(page);
  }
}
