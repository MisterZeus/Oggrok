// Draggable splitters between the panes (D49). Sizes are kept as fractions of
// the layout (columns) or of their column (Files, Details), so they scale with
// the window, and are saved in localStorage.

const STORAGE_KEY = 'oggrok.layout';
const KEY_STEP = 16;        // px per arrow key press (Shift: 4×)
const MIN_SIDE = 180;       // px, matches the minmax() in oggrok.css
const MIN_RIGHT = 200;
const MIN_HEX = 240;        // px the hex column keeps when a side column grows
const MIN_PANE = 60;        // px for any pane inside a side column

/**
 * The four splitters. For each: the element whose size changes, the container
 * the size is a fraction of, the CSS variable that carries it, the axis, and
 * whether dragging towards the end of the axis makes it smaller.
 */
function specs(layout) {
  const q = s => layout.querySelector(s);
  return {
    left: { target: q('.col-left'), box: layout, cssVar: '--left-w', axis: 'x', invert: false, min: MIN_SIDE,
      max: () => layout.clientWidth - q('.col-right').offsetWidth - MIN_HEX },
    right: { target: q('.col-right'), box: layout, cssVar: '--right-w', axis: 'x', invert: true, min: MIN_RIGHT,
      max: () => layout.clientWidth - q('.col-left').offsetWidth - MIN_HEX },
    files: { target: q('.files'), box: q('.col-left'), cssVar: '--files-h', axis: 'y', invert: false, min: MIN_PANE,
      max: () => q('.col-left').clientHeight - MIN_PANE },
    details: { target: q('.details'), box: q('.col-right'), cssVar: '--details-h', axis: 'y', invert: false, min: MIN_PANE,
      max: () => q('.col-right').clientHeight - MIN_PANE },
  };
}

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return v && typeof v === 'object' ? v : {};
  } catch { return {}; }
}

function save(sizes) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(sizes)); } catch { /* storage unavailable: keep in memory only */ }
}

/** Wires every `.splitter[data-split]` inside `layout`. */
export function initSplitters(layout) {
  const all = specs(layout);
  const sizes = load();

  const apply = (name, frac) => {
    const s = all[name];
    if (frac == null || !(frac > 0 && frac < 1)) {
      delete sizes[name];
      (s.axis === 'x' ? layout : s.target).style.removeProperty(s.cssVar);
      s.target.classList.remove('sized');
      return;
    }
    sizes[name] = frac;
    // Column widths go on the grid; pane heights on the pane itself.
    (s.axis === 'x' ? layout : s.target).style.setProperty(s.cssVar, `${(frac * 100).toFixed(3)}%`);
    s.target.classList.add('sized');
  };

  const extent = (el, axis) => (axis === 'x' ? el.offsetWidth : el.offsetHeight);

  /** Sets a splitter's size in px, clamped, and stores it as a fraction. */
  const resize = (name, px) => {
    const s = all[name];
    const boxSize = s.axis === 'x' ? s.box.clientWidth : s.box.clientHeight;
    if (!boxSize) return;
    const clamped = Math.max(s.min, Math.min(px, s.max()));
    apply(name, clamped / boxSize);
  };

  for (const name of Object.keys(all)) if (sizes[name] != null) apply(name, sizes[name]);

  const handles = [...layout.querySelectorAll('.splitter[data-split]')].filter(h => all[h.dataset.split]?.target);

  /**
   * A focusable separator must give its position (ARIA window splitter): the pane's size as a
   * percentage of its column or of the layout, with the limits the drag allows. All four are
   * refreshed together, since resizing one column moves the others' limits.
   */
  const updateAria = () => {
    for (const h of handles) {
      const s = all[h.dataset.split];
      const boxSize = s.axis === 'x' ? s.box.clientWidth : s.box.clientHeight;
      if (!boxSize) continue;
      const pct = px => String(Math.round((px / boxSize) * 100));
      const now = extent(s.target, s.axis);
      h.setAttribute('aria-valuenow', pct(now));
      h.setAttribute('aria-valuemin', pct(Math.min(s.min, now)));
      h.setAttribute('aria-valuemax', pct(Math.max(s.max(), now)));
      h.setAttribute('aria-valuetext', `${pct(now)}% (${Math.round(now)} pixels)`);
    }
  };
  updateAria();
  new ResizeObserver(updateAria).observe(layout);

  for (const handle of handles) {
    const name = handle.dataset.split;
    const s = all[name];
    const bodyClass = s.axis === 'x' ? 'resizing-v' : 'resizing-h';
    const sign = s.invert ? -1 : 1;

    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      const start = s.axis === 'x' ? e.clientX : e.clientY;
      const startSize = extent(s.target, s.axis);
      handle.classList.add('dragging');
      document.body.classList.add(bodyClass);
      const move = ev => resize(name, startSize + sign * ((s.axis === 'x' ? ev.clientX : ev.clientY) - start));
      const end = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', end);
        handle.removeEventListener('pointercancel', end);
        handle.classList.remove('dragging');
        document.body.classList.remove(bodyClass);
        save(sizes);
        updateAria();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    });

    const reset = () => { apply(name, null); save(sizes); updateAria(); };
    handle.addEventListener('dblclick', reset);

    // Arrow keys resize; Home and End go to the smallest and largest size; Enter resets
    // (the keyboard twin of a double-click).
    handle.addEventListener('keydown', e => {
      const back = s.axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
      const fwd = s.axis === 'x' ? 'ArrowRight' : 'ArrowDown';
      let px;
      if (e.key === back || e.key === fwd) px = extent(s.target, s.axis) + (e.shiftKey ? 4 : 1) * KEY_STEP * (e.key === fwd ? 1 : -1) * sign;
      else if (e.key === 'Home') px = s.min;
      else if (e.key === 'End') px = s.max();
      else if (e.key === 'Enter') { e.preventDefault(); reset(); return; }
      else return;
      e.preventDefault();
      resize(name, px);
      save(sizes);
      updateAria();
    });
  }
}
