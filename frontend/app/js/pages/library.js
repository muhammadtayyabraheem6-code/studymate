import { api } from '../api.js';
import { readPercent } from '../read.js';
import { fail, reveal, startShell } from '../shell.js';
import { $, SOURCE, badge, emptyState, esc, icon, pageTop, plural, timeAgo } from '../ui.js';

const page = $('#page');
const PAGE_SIZE = 30;
const state = { q: '', filter: 'all', sort: 'recent', lessons: [], total: 0, loading: false };
let courses = [];
let searchTimer = 0;
let freshList = true; // a new list rises in row by row; rows added by "Show more" just appear

function dots(p) {
  const dot = (on, label) => `<span class="dot-step" data-on="${on}" title="${label}${on ? ' done' : ' not yet'}"></span>`;
  return `<span class="flex gap-1.5" aria-label="${p.done} of 3 steps done">${dot(p.notes, 'Notes')}${dot(p.cards, 'Cards')}${dot(p.quiz, 'Quiz')}</span>`;
}

function row(l) {
  const src = SOURCE[l.source_type] || SOURCE.file;
  // How far into the notes you have read, from this browser (read.js). Read notes need no number.
  const pct = l.progress.notes ? 0 : readPercent(l.id);
  return `
    <li><a href="lesson.html?id=${l.id}" class="row-link group flex items-center gap-4 rounded-[16px] border border-transparent px-4 py-3.5 hover:border-mist/10 hover:bg-mist/[0.03] max-sm:gap-3 max-sm:px-2">
      <span class="row-icon grid size-10 flex-none place-items-center rounded-[12px] bg-mist/[0.05] text-haze" title="${src.label}">${icon(src.icon, 'size-5')}</span>
      <span class="min-w-0 flex-1">
        <span class="block truncate text-[16px] font-semibold">${esc(l.title)}</span>
        <span class="mt-0.5 flex min-w-0 items-center gap-2 text-[13px] text-haze">
          ${l.course ? badge(l.course, 'h-5 min-w-[34px] text-[11px]') : '<span class="rounded-[5px] border border-mist/15 px-1.5 text-[11px]">Unfiled</span>'}
          <span class="truncate">${l.course ? esc(l.course.name) : src.label}${l.topic && l.topic.title !== l.title ? ` › ${esc(l.topic.title)}` : ''}</span>
          <span class="flex-none text-dim">· ${timeAgo(l.created_at)}</span>
          ${pct ? `<span class="tnum flex-none text-snow/80">· ${pct}% read</span>` : ''}
        </span>
      </span>
      <span class="flex flex-none flex-col items-end gap-1.5">
        ${dots(l.progress)}
        <span class="tnum text-[12px] ${l.cards_due ? 'text-snow' : 'text-dim'}">${l.cards_due ? `${l.cards_due} due` : plural(l.cards_total, 'card')}</span>
      </span>
    </a></li>`;
}

function chips() {
  const chip = (value, label) => `<button type="button" class="chip" data-filter="${value}" aria-pressed="${String(state.filter) === String(value)}">${label}</button>`;
  return chip('all', 'All') + chip('none', 'Unfiled') + courses.map((c) => chip(c.id, `${badge(c, 'h-5 min-w-[30px] px-1 text-[10px]')}${esc(c.name)}`)).join('');
}

function listHTML() {
  if (!state.lessons.length) {
    return state.q || state.filter !== 'all'
      ? emptyState({ title: 'No lessons match.', text: 'Try other words, or show all lessons.', action: '<button type="button" class="btn-ghost btn-sm mt-1" data-reset>Show all lessons</button>' })
      : emptyState({ title: 'Your library is empty.', text: 'Every lesson you make, from a lecture, a file, a link or a course topic, is kept here.', action: '<a class="btn-light btn-sm mt-1" href="studio.html">Open the studio</a>' });
  }
  return `<div class="glass rounded-[22px] p-3 max-sm:p-2"><ul class="flex flex-col ${freshList ? 'stagger' : ''}">${state.lessons.map(row).join('')}</ul>
    ${state.lessons.length < state.total ? `<div class="mt-2 mb-2 flex justify-center"><button type="button" class="btn-ghost btn-sm" data-more>Show more · ${state.total - state.lessons.length} left</button></div>` : ''}</div>`;
}

function render() {
  page.innerHTML = `
    ${pageTop({ kicker: '<span id="count">&nbsp;</span>', title: 'Library', sub: 'Every lesson you made, from a lecture, a file, a link or a course topic, in English and Roman Urdu.' })}
    <div class="mt-[22px] flex flex-wrap items-center gap-3">
      <div class="relative min-w-[240px] flex-1">
        ${icon('search', 'pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-dim')}
        <label class="sr-only" for="q">Search lessons</label>
        <input id="q" type="search" class="field pl-11" placeholder="Search titles and notes" value="${esc(state.q)}" autocomplete="off">
      </div>
      <label class="sr-only" for="sort">Sort</label>
      <select id="sort" class="field w-auto">
        <option value="recent" ${state.sort === 'recent' ? 'selected' : ''}>Newest first</option>
        <option value="opened" ${state.sort === 'opened' ? 'selected' : ''}>Recently opened</option>
        <option value="title" ${state.sort === 'title' ? 'selected' : ''}>A to Z</option>
      </select>
    </div>
    <div id="chips" class="mt-4 flex flex-wrap gap-2">${chips()}</div>
    <div id="list" class="mt-5"></div>`;
  reveal();
}

async function load(append = false) {
  if (state.loading) return;
  state.loading = true;
  const q = new URLSearchParams({ sort: state.sort, limit: String(PAGE_SIZE), offset: String(append ? state.lessons.length : 0) });
  if (state.q) q.set('q', state.q);
  if (state.filter === 'none') q.set('unfiled', 'true');
  else if (state.filter !== 'all') q.set('course_id', String(state.filter));
  try {
    const res = await api(`/lessons?${q}`);
    state.lessons = append ? state.lessons.concat(res.lessons) : res.lessons;
    freshList = !append;
    state.total = res.total;
    $('#list').innerHTML = listHTML();
    $('#count').textContent = `${plural(res.total, 'lesson')}${state.q ? ` matching “${state.q}”` : ''}`.toLowerCase();
  } catch (err) {
    $('#list').innerHTML = `<p class="text-[15px] text-coral">${esc(err.message)}</p>`;
  } finally {
    state.loading = false;
  }
}

page.addEventListener('input', (e) => {
  if (e.target.id !== 'q') return;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.q = e.target.value.trim(); load(); }, 280);
});
page.addEventListener('change', (e) => { if (e.target.id === 'sort') { state.sort = e.target.value; load(); } });
page.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.filter !== undefined) {
    state.filter = ['all', 'none'].includes(t.dataset.filter) ? t.dataset.filter : Number(t.dataset.filter);
    $('#chips').innerHTML = chips();
    load();
  }
  if ('more' in t.dataset) load(true);
  if ('reset' in t.dataset) { state.q = ''; state.filter = 'all'; render(); load(); }
});

try {
  const home = await startShell('library');
  courses = home.courses;
  render();
  await load();
} catch (err) {
  if (err?.status !== 401) fail(err);
}
