// Small shared helpers: escaping, course colours, toasts, dialogs, dates.
import { icon } from './icons.js';

export { icon };
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export const params = new URLSearchParams(location.search);
export const idParam = (name = 'id') => {
  const n = Number(params.get(name));
  return Number.isInteger(n) && n > 0 ? n : null;
};

/* ---------------- course colours (the line palette) ----------------
   Six lines at the same lightness, so no course shouts louder than another.
   The same values are --color-blue ... --color-cyan in ../theme.css. */
export const COLORS = {
  blue: { hex: '#54a0fe', text: '#071226' },
  emerald: { hex: '#3add9e', text: '#03140c' },
  amber: { hex: '#ffa24d', text: '#1f0f00' },
  coral: { hex: '#fc7182', text: '#24050b' },
  violet: { hex: '#b58bf9', text: '#160a2c' },
  cyan: { hex: '#2fd4ec', text: '#03161a' },
};
export const colorOf = (course) => COLORS[course?.color] || COLORS.blue;

const SMALL_WORDS = new Set(['of', 'and', 'the', 'to', 'in', 'for', 'a', 'an', 'with', '&', '-', 'i', 'ii', 'iii']);
/** "Design & Analysis of Algorithms" -> "DAA", "Calculus" -> "CAL". */
export function initials(name) {
  const words = String(name || '').split(/[\s/]+/).filter((w) => w && !SMALL_WORDS.has(w.toLowerCase()));
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words.slice(0, 3).map((w) => w[0]).join('').toUpperCase();
}

/** A course's short name, tinted with its line colour. */
export function badge(course, extra = '') {
  if (!course) return `<span class="badge ${extra}">—</span>`;
  return `<span class="badge ${extra}" style="--c:${colorOf(course).hex}">${esc(initials(course.name))}</span>`;
}

/* ---------------- words and dates ---------------- */
export const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

export function fmtDate(iso, opts = { day: 'numeric', month: 'short' }) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-GB', opts);
}

export function timeAgo(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 2 * 86400) return 'yesterday';
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} days ago`;
  return fmtDate(iso, { day: 'numeric', month: 'short', year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

export function greeting(date = new Date()) {
  const h = date.getHours();
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export const SOURCE = {
  topic: { label: 'From the course outline', icon: 'outline' },
  text: { label: 'Pasted text', icon: 'text' },
  file: { label: 'File', icon: 'file' },
  image: { label: 'Photo', icon: 'image' },
  youtube: { label: 'YouTube video', icon: 'play' },
  audio: { label: 'Audio recording', icon: 'wave' },
  lecture: { label: 'Lecture recording', icon: 'mic' },
};

/** "Notes and flashcards done. Quiz next." from a lesson's progress. */
export function nextStep(progress) {
  const { notes, cards, quiz } = progress;
  const done = [notes && 'notes', cards && 'flashcards', quiz && 'quiz'].filter(Boolean);
  const next = !notes ? 'notes' : !cards ? 'flashcards' : !quiz ? 'quiz' : null;
  const doneText = done.length ? `${done.join(' and ').replace(/^./, (c) => c.toUpperCase())} done.` : 'Not started yet.';
  return { text: next ? `${doneText} ${next[0].toUpperCase() + next.slice(1)} next.` : 'All three steps done.', next };
}

/* ---------------- feedback ---------------- */
/**
 * A short message in the corner. action = { label, href } or { label, onClick } adds a link or button,
 * e.g. "Open" on "Your notes are ready".
 */
export function toast(message, kind = 'info', timeout = 4500, action = null) {
  let box = document.getElementById('toasts');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toasts';
    box.className = 'pointer-events-none fixed right-4 z-50 flex flex-col items-end gap-2 max-sm:inset-x-3 max-sm:items-stretch';
    box.setAttribute('aria-live', 'polite');
    document.body.append(box);
  }
  const el = document.createElement('div');
  el.className = 'toast glass';
  el.dataset.kind = kind;
  el.append(Object.assign(document.createElement('p'), { textContent: message }));
  // It slides away instead of vanishing.
  const leave = () => {
    if (el.dataset.leaving !== undefined) return;
    el.dataset.leaving = '';
    el.addEventListener('animationend', () => el.remove(), { once: true });
    setTimeout(() => el.remove(), 600);
  };
  if (action) {
    const a = document.createElement(action.href ? 'a' : 'button');
    a.className = 'toast-act';
    a.textContent = action.label;
    if (action.href) a.href = action.href;
    else {
      a.type = 'button';
      a.addEventListener('click', () => { action.onClick?.(); leave(); });
    }
    el.append(a);
  }
  box.append(el);
  setTimeout(leave, timeout);
  return el;
}

export function busy(button, on, label) {
  if (!button) return;
  if (on) {
    button.dataset.idle = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span>${label ? `<span>${esc(label)}</span>` : ''}`;
  } else {
    button.disabled = false;
    if (button.dataset.idle !== undefined) button.innerHTML = button.dataset.idle;
  }
}

/** A modal dialog. Returns the <dialog>; it removes itself when closed. */
export function modal({ title, body, wide = false, onClose }) {
  const d = document.createElement('dialog');
  d.className = `glass m-auto max-h-[calc(100dvh-24px)] overflow-y-auto rounded-[24px] p-0 ${wide ? 'w-[min(780px,calc(100vw-24px))]' : 'w-[min(540px,calc(100vw-24px))]'}`;
  d.innerHTML = `
    <div class="flex items-start justify-between gap-4 px-6 pt-5 max-sm:px-5">
      <h2 class="text-[24px] leading-8 font-semibold tracking-[-0.026em]">${esc(title)}</h2>
      <button type="button" data-close class="btn-quiet btn-xs -mr-2 mt-0.5" aria-label="Close">${icon('x', 'size-4')}</button>
    </div>
    <div class="px-6 pt-3 pb-6 max-sm:px-5">${body}</div>`;
  document.body.append(d);
  d.querySelector('[data-close]').addEventListener('click', () => d.close());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  // Removed after its fade-out (see dialog in app.css), not in the middle of it.
  d.addEventListener('close', () => { onClose?.(); setTimeout(() => d.remove(), 260); });
  d.showModal();
  return d;
}

export function confirmBox({ title, message, confirm = 'Delete', danger = true }) {
  return new Promise((resolve) => {
    let answer = false;
    const d = modal({
      title,
      body: `<p class="text-[15px] leading-6 text-haze">${message}</p>
        <div class="mt-6 flex justify-end gap-2">
          <button type="button" class="btn-ghost btn-sm" data-no>Cancel</button>
          <button type="button" class="${danger ? 'btn-danger' : 'btn-light'} btn-sm" data-yes>${esc(confirm)}</button>
        </div>`,
      onClose: () => resolve(answer),
    });
    d.querySelector('[data-no]').onclick = () => d.close();
    d.querySelector('[data-yes]').onclick = () => { answer = true; d.close(); };
  });
}

export function emptyState({ title, text, action = '' }) {
  return `<div class="panel flex flex-col items-start gap-3 p-8 max-sm:p-5">
    <p class="text-[24px] leading-8 font-semibold tracking-[-0.026em]">${esc(title)}</p>
    <p class="max-w-[52ch] text-[15px] leading-6 text-haze">${text}</p>
    ${action}
  </div>`;
}

/**
 * The top of a page in the Night desk design: a small mono line, a big sans title, optional words
 * under it and buttons on the right. kicker, title and sub are HTML (escape what comes from the user).
 */
export function pageTop({ back = '', kicker = '', title, sub = '', actions = '', long = false }) {
  return `
    <header class="pg-top">
      <div class="min-w-0">
        ${back}
        ${kicker ? `<p class="pg-kicker">${kicker}</p>` : ''}
        <h1 class="pg-h1${long ? ' long' : ''}">${title}</h1>
        ${sub ? `<p class="pg-sub">${sub}</p>` : ''}
      </div>
      ${actions ? `<div class="pg-acts">${actions}</div>` : ''}
    </header>`;
}

/** The small way back above a page's title. label is plain text. */
export const backLink = (href, label) => `<a class="pg-back" href="${href}">${icon('back', 'size-3.5 flex-none')}<span class="truncate">${esc(label)}</span></a>`;

/** A course's state as a mono word, e.g. "outline written by studymate". */
export const lower = (s) => String(s || '').toLowerCase();
