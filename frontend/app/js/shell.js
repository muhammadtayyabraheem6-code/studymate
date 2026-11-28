// The frame around every app page: the sidebar (or the bar on top when it is hidden), the phone menu,
// the AI status banner, work being made in the background, and the assistant in the corner.
import { api, auth, goLogin, tzOffset } from './api.js';
import { mountAssistant } from './assistant.js';
import { wordmark } from './icons.js';
import * as jobs from './jobs.js';
import { initMotion, reveal } from './motion.js';
import { $, badge, esc, icon, modal } from './ui.js';

export { reveal };

const NAV = [
  ['home', 'Home', './', 'home'],
  ['courses', 'Courses', 'courses.html', 'book'],
  ['studio', 'Studio', 'studio.html', 'layers'],
  ['review', 'Review', 'review.html', 'cards'],
  ['library', 'Library', 'library.html', 'shelf'],
  ['settings', 'Settings', 'settings.html', 'sliders'],
];

const state = { active: '', courseId: null, data: null };
let lastSide = '';
let lastTop = '';

// The last answer from /home is kept for this browser tab, so the next page draws its sidebar at once
// instead of flashing placeholders while a fresh answer loads.
const CACHE_KEY = 'studymate.shell';
const owner = () => (auth.token || '').slice(-16);
function cached() {
  try {
    const c = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
    return c && c.owner === owner() ? c.data : null;
  } catch { return null; }
}
function keep(data) {
  try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ owner: owner(), data })); } catch { /* full or blocked */ }
}
const save = (key, value) => { try { localStorage.setItem(key, value); } catch { /* private mode */ } };

/* ---------------- pieces ---------------- */

// Only admins see the Admin page in the list (the server checks again on every request).
const ADMIN_LINK = ['admin', 'Admin', 'admin.html', 'shield'];

function navHTML({ titles = false } = {}) {
  const due = state.data?.review?.due_now || 0;
  const links = state.data?.user?.is_admin || state.active === 'admin' ? [...NAV, ADMIN_LINK] : NAV;
  return links.map(([key, label, href, ic]) => {
    const on = key === state.active;
    // The pill sits behind the current page; between pages it glides (view-transition-name in app.css).
    return `
    <a href="${href}" class="nav-link" ${titles ? `title="${label}"` : ''} ${on ? 'aria-current="page"' : ''}>
      ${on ? '<span class="nav-pill" aria-hidden="true"></span>' : ''}
      ${icon(ic, 'size-[18px] flex-none')}<span class="nav-label">${label}</span>
      ${key === 'review' && due ? `<span class="count tnum" title="${due} cards due">${due > 99 ? '99+' : due}</span>` : ''}
    </a>`;
  }).join('');
}

/** Where a job is followed while it works: the topic's row, the course, or the Studio page. */
function jobHref(job) {
  if (job.status !== 'working') return jobs.hrefOf(job) || 'studio.html';
  if (job.kind === 'outline') return `course.html?id=${job.course_id}`;
  if (job.topic_id && job.course_id) return `course.html?id=${job.course_id}#topic-${job.topic_id}`;
  return `studio.html?job=${job.id}`;
}

// Clocks are left empty here and filled by jobs.js every second, so this HTML only changes when a job
// starts or finishes and the sidebar is not redrawn every second.
function jobsHTML() {
  const list = jobs.all();
  if (!list.length) return '';
  const what = (j) => (j.kind === 'outline' ? 'Outline' : 'Notes');
  return `
    <p class="mt-6 px-6 pb-1.5 text-[13px] text-dim">Being made</p>
    <ul class="flex flex-none flex-col px-3">${list.map((j) => `
      <li class="group relative">
        <a href="${jobHref(j)}" class="job-row pr-9" ${j.status === 'done' ? `data-job-open="${j.id}"` : ''}>
          ${j.status === 'working' ? '<span class="spinner"></span>' : `<span class="job-dot" ${j.status === 'failed' ? 'data-failed' : ''}></span>`}
          <span class="min-w-0 flex-1">
            <span class="block truncate">${esc(j.title)}</span>
            <span class="block text-[12px] leading-4 text-dim">${j.status === 'working'
              ? `${what(j)} · <span class="tnum" data-job-clock="${j.id}"></span>`
              : j.status === 'done' ? `${what(j)} ready · open` : 'Could not be made'}</span>
          </span>
        </a>
        ${j.status !== 'working' ? `<button type="button" class="icon-btn absolute top-1/2 right-1.5 size-7 -translate-y-1/2 opacity-60 group-hover:opacity-100" data-job-dismiss="${j.id}" aria-label="Dismiss" title="Dismiss">${icon('x', 'size-3.5')}</button>` : ''}
      </li>`).join('')}
    </ul>`;
}

function coursesHTML() {
  const courses = state.data?.courses;
  if (!courses) return '<li class="px-3"><div class="skeleton h-8"></div></li><li class="px-3 pt-2"><div class="skeleton h-8"></div></li>';
  if (!courses.length) return `<li class="px-3 text-[14px] leading-5 text-dim">No courses yet. <a href="courses.html" class="text-haze underline underline-offset-2">Add one</a>.</li>`;
  const outlining = new Set(jobs.working().filter((j) => j.kind === 'outline').map((j) => j.course_id));
  return courses.map((c) => `
    <li><a href="course.html?id=${c.id}" class="side-course flex h-10 items-center gap-3 rounded-full px-3" ${c.id === state.courseId ? 'aria-current="page"' : ''}>
      ${badge(c)}<span class="wd-87 min-w-0 flex-1 truncate text-[15px]">${esc(c.name)}</span>
      ${outlining.has(c.id) ? '<span class="spinner size-3.5 text-accent" title="Outline being made"></span>' : `<span class="tnum text-[13px] text-dim">${c.topics_covered}/${c.topics_total}</span>`}
    </a></li>`).join('');
}

function userHTML() {
  const u = state.data?.user;
  if (!u) return '<div class="skeleton h-[74px]"></div>';
  const streak = state.data.activity?.streak_days || 0;
  return `
    <div class="flex items-start justify-between gap-2">
      <div class="min-w-0">
        <p class="truncate text-[15px] font-semibold">${esc(u.name)}</p>
        <p class="tnum text-[13px] text-haze">Level ${u.level} · ${u.xp.toLocaleString('en')} XP</p>
      </div>
      <button type="button" data-logout class="btn-quiet btn-xs -mr-1.5 -mt-0.5" title="Log out" aria-label="Log out">${icon('logout', 'size-4')}</button>
    </div>
    <div class="bar mt-3" style="--c:var(--color-haze)" title="${u.level_xp} of ${u.level_size} XP to level ${u.level + 1}"><span style="width:${(u.level_xp / u.level_size) * 100}%"></span></div>
    <p class="mt-2 text-[12px] text-dim">${streak ? `${streak}-day study streak` : `${u.level_size - u.level_xp} XP to level ${u.level + 1}`}</p>`;
}

function sideHTML() {
  return `
    <div class="side-brand flex h-[72px] flex-none items-center justify-between gap-2 pr-3 pl-4">
      <a href="./" class="flex min-w-0 items-center gap-2">${wordmark('size-9', 'text-[22px]')}</a>
      <button type="button" class="icon-btn" data-hide-side title="Hide the sidebar" aria-label="Hide the sidebar">${icon('panel', 'size-[18px]')}</button>
    </div>
    <nav class="flex flex-none flex-col gap-0.5 px-3" aria-label="Main">${navHTML()}</nav>
    <div class="side-scroll">
      ${jobsHTML()}
      <p class="mt-6 px-6 pb-2 text-[13px] text-dim">Courses</p>
      <ul class="flex flex-col px-3 pb-2">${coursesHTML()}</ul>
    </div>
    <div class="m-3 mt-1 flex-none rounded-[16px] border border-mist/8 p-4">${userHTML()}</div>
    <div class="side-grip" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Sidebar width. Use the arrow keys to change it, Enter to reset."
      aria-valuemin="${MIN_W}" aria-valuemax="${MAX_W}" aria-valuenow="${sideWidth()}" title="Drag to resize. Double-click to reset."></div>`;
}

/** The bar on top: on phones a Menu button; on a wide screen with the sidebar hidden, the links themselves. */
function topHTML() {
  const u = state.data?.user;
  const busy = jobs.working();
  const first = busy[0];
  return `
    <a href="./" class="flex flex-none items-center gap-2.5">${wordmark('size-8', 'text-[21px]')}</a>
    <nav class="topnav" aria-label="Main">${navHTML({ titles: true })}</nav>
    <div class="flex flex-none items-center gap-1.5">
      ${first ? `<a href="${jobHref(first)}" class="chip top-jobs h-9 gap-2 text-[13px]" title="${esc(busy.map((j) => j.title).join(', '))}"><span class="spinner size-3.5 text-accent"></span><span class="chip-words">${busy.length === 1 ? 'Being made' : `${busy.length} being made`}</span><span class="tnum text-dim" data-job-clock="${first.id}"></span></a>` : ''}
      ${u ? `<a href="settings.html" class="top-user h-9 items-center gap-2 rounded-full pr-3 pl-1 text-[13px] hover:bg-mist/8" title="${esc(u.name)}, level ${u.level}">
        <span class="grid size-7 place-items-center rounded-full bg-mist/10 text-[13px] font-semibold">${esc((u.name || '?').trim()[0]?.toUpperCase() || '?')}</span><span class="tnum text-haze">Level ${u.level}</span></a>` : ''}
      <button type="button" class="icon-btn" data-show-side title="Show the sidebar" aria-label="Show the sidebar">${icon('panel', 'size-[18px]')}</button>
      <button type="button" class="btn-ghost btn-sm" data-nav-menu>${icon('menu', 'size-4')}Menu</button>
    </div>`;
}

function render() {
  const side = $('#sidebar');
  if (side) {
    // Drawn again only when something in it changed, so hover states and the pill stay put.
    const html = sideHTML();
    if (html !== lastSide) {
      const scroll = side.querySelector('.side-scroll')?.scrollTop || 0;
      side.innerHTML = html;
      lastSide = html;
      const list = side.querySelector('.side-scroll');
      if (list) list.scrollTop = scroll;
    }
  }
  const top = $('#topbar');
  if (top) {
    const html = topHTML();
    if (html !== lastTop) { top.innerHTML = html; lastTop = html; watchTop(top); fitTop(); }
  }
  jobs.startClocks();
}

// The bar on top holds the links, work being made and the account. When they do not all fit (a narrow
// window, the Admin link, work being made), it tightens: first smaller gaps and a chip without words,
// then icons only, the current page keeping its name. Checked again whenever the bar changes size.
function fitTop() {
  const bar = $('#topbar');
  const nav = bar?.querySelector('.topnav');
  if (!nav || !nav.offsetParent) return;
  bar.classList.remove('snug', 'tight');
  const fits = () => nav.scrollWidth <= nav.clientWidth + 1;
  if (fits()) return;
  bar.classList.add('snug');
  if (!fits()) bar.classList.add('tight');
}
let fitting = 0;
const refit = () => { cancelAnimationFrame(fitting); fitting = requestAnimationFrame(fitTop); };
// The links' room changes with the window and with the parts beside them (the clock of work being made
// ticks wider), so the bar and its links are both watched. Redrawing the bar makes new links to watch.
const sizes = 'ResizeObserver' in window ? new ResizeObserver(refit) : null;
function watchTop(bar) {
  if (!sizes) return;
  sizes.disconnect();
  sizes.observe(bar);
  const nav = bar.querySelector('.topnav');
  if (nav) sizes.observe(nav);
}
addEventListener('resize', refit);
document.fonts?.ready.then(refit);

function openMenu() {
  const d = modal({ title: 'Menu', body: '<div data-sheet class="-mx-3 flex flex-col"></div>' });
  d.dataset.sheet = '';
  d.classList.add('ml-0!', 'mr-auto!', 'my-0!', 'h-dvh', 'max-h-none!', 'rounded-l-none');
  d.querySelector('div[data-sheet]').innerHTML = `
    <nav class="flex flex-col gap-0.5" aria-label="Main">${navHTML()}</nav>
    <div class="-mx-3">${jobsHTML()}</div>
    <p class="mt-6 px-3 pb-2 text-[13px] text-dim">Courses</p>
    <ul class="flex flex-col">${coursesHTML()}</ul>
    <div class="mt-4 rounded-[16px] border border-mist/8 p-4">${userHTML()}</div>`;
  jobs.startClocks();
}

/* ---------------- sidebar width and hiding ---------------- */

const MIN_W = 220;
const MAX_W = 400;
const DEFAULT_W = 272;
const root = document.documentElement;
function sideWidth() {
  const w = parseInt(getComputedStyle(root).getPropertyValue('--side-w'), 10);
  return Number.isFinite(w) ? w : DEFAULT_W;
}
function setWidth(w, { store = true } = {}) {
  w = Math.round(Math.max(MIN_W, Math.min(MAX_W, w)));
  root.style.setProperty('--side-w', `${w}px`);
  $('#sidebar .side-grip')?.setAttribute('aria-valuenow', w);
  if (store) save('studymate.sidebar', w);
  window.dispatchEvent(new Event('resize')); // charts and the map fit themselves to the new width
}

function setNav(mode) {
  const swap = () => {
    if (mode === 'top') root.dataset.nav = 'top';
    else delete root.dataset.nav;
    save('studymate.nav', mode);
    window.dispatchEvent(new Event('resize'));
  };
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(swap);
  else swap();
  requestAnimationFrame(() => $(mode === 'top' ? '#topbar [data-show-side]' : '#sidebar [data-hide-side]')?.focus());
}

let drag = null;
document.addEventListener('pointerdown', (e) => {
  const grip = e.target.closest('.side-grip');
  if (!grip || e.button !== 0) return;
  e.preventDefault();
  grip.setPointerCapture(e.pointerId);
  const left = $('#sidebar').getBoundingClientRect().left;
  drag = { grip, left, offset: e.clientX - (left + sideWidth() - 12) };
  root.classList.add('resizing');
});
document.addEventListener('pointermove', (e) => {
  if (!drag) return;
  setWidth(e.clientX - drag.offset - drag.left + 12, { store: false });
});
const endDrag = () => {
  if (!drag) return;
  drag = null;
  root.classList.remove('resizing');
  setWidth(sideWidth());
};
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);
document.addEventListener('dblclick', (e) => { if (e.target.closest('.side-grip')) setWidth(DEFAULT_W); });
document.addEventListener('keydown', (e) => {
  if (!e.target.closest?.('.side-grip')) return;
  const step = e.shiftKey ? 48 : 16;
  const w = { ArrowLeft: sideWidth() - step, ArrowRight: sideWidth() + step, Home: MIN_W, End: MAX_W, Enter: DEFAULT_W }[e.key];
  if (w === undefined) return;
  e.preventDefault();
  setWidth(w);
});

/* ---------------- clicks ---------------- */

export function logout() {
  try { sessionStorage.removeItem(CACHE_KEY); } catch { /* ignore */ }
  auth.clear();
  location.href = 'login.html';
}

document.addEventListener('click', (e) => {
  const t = e.target;
  if (t.closest('[data-logout]')) logout();
  else if (t.closest('[data-nav-menu]')) openMenu();
  else if (t.closest('[data-hide-side]')) setNav('top');
  else if (t.closest('[data-show-side]')) setNav('side');
  else if (t.closest('[data-job-dismiss]')) {
    e.preventDefault();
    jobs.dismiss(Number(t.closest('[data-job-dismiss]').dataset.jobDismiss));
  } else if (t.closest('[data-job-open]')) {
    jobs.dismiss(Number(t.closest('[data-job-open]').dataset.jobOpen)); // the link still opens the result
  }
});

/* ---------------- status ---------------- */

async function showAIStatus() {
  try {
    const health = await api('/health', { withAuth: false });
    const ai = health.ai;
    let text = '';
    if (ai.mode === 'mock') text = '<b class="font-semibold">Mock AI mode.</b> Answers are placeholders, not real AI. Remove <code class="font-mono text-[13px]">AI_MODE=mock</code> from backend/.env and restart to use Gemini.';
    else if (!ai.ready) text = '<b class="font-semibold">AI is not set up.</b> Add your key after <code class="font-mono text-[13px]">GEMINI_API_KEY=</code> (or a Groq key after <code class="font-mono text-[13px]">GROQ_API_KEY=</code>) in backend/.env and restart the server. Until then nothing new can be generated.';
    if (!text) return;
    $('#banner').innerHTML = `<div role="status" class="enter mb-6 flex items-start gap-3 rounded-[14px] border ${ai.mode === 'mock' ? 'border-amber/40' : 'border-coral/45'} bg-panel px-4 py-3 text-[14px] leading-6">${icon('bolt', `mt-0.5 size-[18px] flex-none ${ai.mode === 'mock' ? 'text-amber' : 'text-coral'}`)}<p>${text}</p></div>`;
  } catch { /* the page itself reports a dead server */ }
}

export function fail(err) {
  const page = $('#page');
  if (!page) return;
  page.innerHTML = `<div class="panel enter mt-6 flex flex-col items-start gap-3 p-8 max-sm:p-5">
    <p class="text-[26px] leading-8 font-semibold tracking-[-0.026em]">This page could not load.</p>
    <p class="max-w-[56ch] text-[15px] leading-6 text-haze">${esc(err?.message || 'Unknown error.')}</p>
    <button type="button" class="btn-light btn-sm" onclick="location.reload()">${icon('refresh', 'size-4')}Try again</button>
  </div>`;
}

/* ---------------- start ---------------- */

// When background work finishes the counts in the sidebar change (topics in a course, cards due).
let refreshing = 0;
jobs.onFinish(() => {
  clearTimeout(refreshing);
  refreshing = setTimeout(() => refreshShell().catch(() => {}), 400);
});
jobs.onChange(render);

/* ---------------- an old copy of the page ---------------- */

// The pages carry the version they were made for (<html data-build>). A browser can keep an old copy
// of a page from before an update, and old markup with the new styles looks broken. Such a page is
// fetched again from the server and reloaded, once.
const BUILD = '2026-11-25';
function stalePage() {
  if (document.documentElement.dataset.build === BUILD) return false;
  const key = `studymate.fresh.${location.pathname}`;
  try {
    if (sessionStorage.getItem(key) === BUILD) return false; // tried already: do not loop
    sessionStorage.setItem(key, BUILD);
  } catch { return false; }
  fetch(location.href, { cache: 'reload' }).catch(() => {}).finally(() => location.reload());
  return true;
}

/** Draw the frame, then load the data every page shares (user, courses, review counts, jobs). */
export async function startShell(active, { courseId = null } = {}) {
  if (stalePage()) return new Promise(() => {}); // the page reloads
  if (!auth.token) {
    goLogin();
    return new Promise(() => {}); // the browser is leaving this page
  }
  state.active = active;
  state.courseId = courseId;
  state.data = cached();
  render();
  initMotion();
  mountAssistant();
  showAIStatus();
  return refreshShell();
}

export async function refreshShell() {
  state.data = await api(`/home?tz_offset=${tzOffset()}`);
  keep(state.data);
  jobs.seed(state.data.jobs || []);
  render();
  return state.data;
}

export const shellData = () => state.data;
