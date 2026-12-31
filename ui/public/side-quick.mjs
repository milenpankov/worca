const STRIP_H = 36;

export function quickStripShown({ scrollTop, menuBottom } = {}) {
  if (typeof scrollTop !== 'number' || typeof menuBottom !== 'number' || !Number.isFinite(scrollTop) || !Number.isFinite(menuBottom)) return false;
  return menuBottom <= scrollTop + STRIP_H;
}

export function mountSideQuick({ doc, strip, scroller, menu, mirrors = strip }) {
  // Why: offsetTop counts from <body> here, so with it the strip would show too late.
  const menuBottom = () => menu.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top - (scroller.clientTop || 0) + scroller.scrollTop;
  function paint() {
    if (!strip || !scroller || !menu) return;
    strip.hidden = !quickStripShown({ scrollTop: scroller.scrollTop, menuBottom: menuBottom() });
  }
  function sync() {
    if (!strip) return;
    for (const b of mirrors.querySelectorAll('[data-mirror]')) {
      const src = doc.getElementById(b.dataset.mirror);
      if (!src) continue;
      if (b.hidden !== src.hidden) b.hidden = src.hidden;
      if (b.textContent !== src.textContent) b.textContent = src.textContent;
    }
    for (const btn of strip.querySelectorAll('button[data-nav]')) {
      const row = menu ? menu.querySelector(`button[data-nav="${btn.dataset.nav}"]`) : null;
      if (!row) continue;
      for (const attr of ['aria-label', 'title']) {
        const v = row.getAttribute(attr);
        if (v == null) btn.removeAttribute(attr);
        else if (btn.getAttribute(attr) !== v) btn.setAttribute(attr, v);
      }
    }
  }
  return { paint, sync, destroy() {} };
}
