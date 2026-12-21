// Tap an explained term to read its explanation (D59).
//
// An <abbr title="…"> shows its title as a tooltip when a mouse hovers it,
// but phones and tablets have no hover, so touch users never see it. This
// module shows the title in a small pop-up when a term is tapped (touch or
// pen), or when a focusable term gets Enter or Space. Mouse clicks are left
// alone: hover already works, and a click may be selecting something.
//
// The pop-up closes on a second tap, a tap elsewhere, Escape, resizing, or
// scrolling whatever contains the term (other panes may scroll in response
// to the tap, and that shouldn't close it). While open, the term points to
// the pop-up with aria-describedby.
//
// No dependencies, no inline HTML styles (positions are set through the
// CSSOM), so it works under a strict Content-Security-Policy. Style it with
// the .abbr-tip class. Shared by Colour Dots and Oggrok.

/**
 * @param {object} [options]
 * @param {string} [options.focusable]  selector for <abbr> elements to make
 *   reachable with Tab (e.g. terms in running text). Leave out for terms
 *   inside widgets that manage their own focus.
 */
export function initAbbrTips({ focusable } = {}) {
  const tip = document.createElement('div');
  tip.className = 'abbr-tip';
  tip.id = 'abbr-tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);

  let current = null;
  let pointer = 'mouse';

  if (focusable) {
    for (const a of document.querySelectorAll(focusable)) {
      if (a.matches('abbr[title]') && !a.hasAttribute('tabindex')) a.tabIndex = 0;
    }
  }

  function hide() {
    if (!current) return;
    current.removeAttribute('aria-describedby');
    current = null;
    tip.hidden = true;
  }

  function show(a) {
    hide();
    current = a;
    tip.textContent = a.title;
    tip.hidden = false;
    a.setAttribute('aria-describedby', tip.id);
    place(a);
  }

  // Below the term, or above it if there's no room; always inside the window.
  function place(a) {
    const r = a.getBoundingClientRect();
    const m = 8;
    tip.style.left = '0px';
    tip.style.top = '0px';
    const w = tip.offsetWidth, h = tip.offsetHeight;
    const x = Math.max(m, Math.min(innerWidth - w - m, r.left + r.width / 2 - w / 2));
    let y = r.bottom + 6;
    if (y + h > innerHeight - m) y = Math.max(m, r.top - h - 6);
    tip.style.left = `${Math.round(x)}px`;
    tip.style.top = `${Math.round(y)}px`;
  }

  const toggle = a => (a === current ? hide() : show(a));

  document.addEventListener('pointerdown', e => { pointer = e.pointerType || 'mouse'; }, true);

  // Capture phase, so the pop-up works even where a widget handles the click.
  document.addEventListener('click', e => {
    const a = e.target.closest?.('abbr[title]');
    if (a && pointer !== 'mouse' && a.title) toggle(a);
    else if (!tip.contains(e.target)) hide();
  }, true);

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') hide();
    const a = document.activeElement;
    if ((e.key === 'Enter' || e.key === ' ') && a?.matches?.('abbr[title]')) {
      e.preventDefault();
      toggle(a);
    }
  });

  document.addEventListener('focusout', e => { if (e.target === current) hide(); });
  addEventListener('scroll', e => {
    const t = e.target;
    if (current && (t === document || t.contains?.(current))) hide();
  }, { capture: true, passive: true });
  addEventListener('resize', hide);
}
