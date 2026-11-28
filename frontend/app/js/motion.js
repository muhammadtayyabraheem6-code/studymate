// Small motions shared by every page: the first reveal of a page, numbers that count up, the pill that
// slides between tabs, and switching the colour theme.
// The animations themselves are CSS (app.css); this file only starts them at the right moment.

export const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Restart a CSS animation class on an element, e.g. replay(panel, 'enter'). */
export function replay(el, cls = 'enter') {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth; // let the browser see the class go before it comes back
  el.classList.add(cls);
}

/* ---------------- numbers ---------------- */

/** Count every [data-count] inside root up from 0. The final number is already in the HTML. */
export function countUp(root = document) {
  if (reduced()) return;
  root.querySelectorAll('[data-count]').forEach((el) => {
    const end = Number(el.dataset.count);
    if (!Number.isFinite(end) || end <= 0) return;
    const suffix = el.dataset.suffix || '';
    const show = (n) => { el.textContent = `${Math.round(n).toLocaleString('en')}${suffix}`; };
    const duration = 900 + Math.min(500, end * 3);
    const start = performance.now() + Number(el.dataset.delay || 150);
    show(0);
    const step = (now) => {
      const t = Math.min(1, Math.max(0, (now - start) / duration));
      show(end * (1 - (1 - t) ** 3));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

/* ---------------- arriving on a page ---------------- */

let revealed = false;
/** The first time a page's content is drawn, its blocks rise in one after another (see [data-reveal]). */
export function reveal(el = document.getElementById('page')) {
  if (!el || revealed) return;
  revealed = true;
  if (reduced()) return;
  el.setAttribute('data-reveal', '');
  countUp(el);
  setTimeout(() => el.removeAttribute('data-reveal'), 1800);
}

/* ---------------- tabs ---------------- */

// [data-tabs] groups get one .tab-pill that slides behind the selected .tab. A group that is drawn
// again (a panel re-rendered) starts its pill where the last group with the same name left it.
const lastPill = new Map();

function placePill(group, slide) {
  const selected = group.querySelector('.tab[aria-selected="true"]');
  let pill = group.querySelector(':scope > .tab-pill');
  if (!selected || !selected.offsetWidth) { if (pill) pill.style.opacity = '0'; return; }
  const to = { x: selected.offsetLeft, y: selected.offsetTop, w: selected.offsetWidth, h: selected.offsetHeight };
  const key = group.dataset.tabs;
  const fresh = !pill;
  if (fresh) {
    pill = document.createElement('span');
    pill.className = 'tab-pill';
    pill.setAttribute('aria-hidden', 'true');
    group.prepend(pill);
    group.dataset.pill = '';
  }
  const set = (r) => {
    pill.style.transform = `translate(${r.x}px, ${r.y}px)`;
    pill.style.width = `${r.w}px`;
    pill.style.height = `${r.h}px`;
  };
  if (fresh || !slide) {
    const from = fresh && key && !reduced() ? lastPill.get(key) : null;
    pill.style.transition = 'none';
    set(from || to);
    void pill.offsetWidth;
    pill.style.transition = '';
  }
  pill.style.opacity = '';
  set(to);
  if (key) lastPill.set(key, to);
}

function findGroups(node) {
  if (node.nodeType !== 1) return [];
  const own = node.matches('[data-tabs]') ? [node] : [];
  return own.concat([...node.querySelectorAll('[data-tabs]')]);
}

/* ---------------- theme ---------------- */

export const THEMES = [
  { key: 'night', name: 'Night desk', text: 'Black desk, one lime light' },
  { key: 'lamplight', name: 'Lamplight', text: 'Indigo night, warm gold light' },
  { key: 'aurora', name: 'Aurora', text: 'Violet night, soft iris light' },
  { key: 'lagoon', name: 'Lagoon', text: 'Deep teal, cool mint light' },
  { key: 'rose', name: 'Rose', text: 'Plum night, rose pink light' },
];
const INK = { night: '#060807', lamplight: '#0b0c22', aurora: '#0a0920', lagoon: '#06131a', rose: '#150b1e' };

export const currentTheme = () => document.documentElement.dataset.theme || 'night';

/** Switch the colour theme. The new colours spread in a circle from `origin` (the click). */
export function setTheme(key, origin = null) {
  if (!INK[key]) return;
  const html = document.documentElement;
  const apply = () => {
    html.dataset.theme = key;
    try { localStorage.setItem('studymate.theme', key); } catch { /* storage blocked: this page only */ }
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', INK[key]);
  };
  if (!document.startViewTransition || reduced()) return apply();
  html.classList.add('theme-swap');
  const t = document.startViewTransition(apply);
  t.ready.then(() => {
    const x = origin?.x ?? innerWidth / 2;
    const y = origin?.y ?? innerHeight / 2;
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    html.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
      { duration: 750, easing: 'cubic-bezier(.22, 1, .36, 1)', pseudoElement: '::view-transition-new(root)' },
    );
  }).catch(() => {});
  t.finished.finally(() => html.classList.remove('theme-swap'));
}

/* ---------------- start ---------------- */

let started = false;
export function initMotion() {
  if (started) return;
  started = true;

  // Tab pills: new groups get one, a change of selection slides it.
  document.querySelectorAll('[data-tabs]').forEach((g) => placePill(g, false));
  new MutationObserver((records) => {
    const groups = new Set();
    const slide = new Set();
    for (const r of records) {
      if (r.type === 'attributes') {
        const g = r.target.closest('[data-tabs]');
        if (g) { groups.add(g); slide.add(g); }
      } else {
        r.addedNodes.forEach((n) => findGroups(n).forEach((g) => groups.add(g)));
      }
    }
    groups.forEach((g) => { if (g.isConnected) placePill(g, slide.has(g)); });
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-selected'] });

  const all = () => document.querySelectorAll('[data-tabs]').forEach((g) => placePill(g, false));
  let frame = 0;
  addEventListener('resize', () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(all); });
  document.fonts?.ready.then(all);
}
