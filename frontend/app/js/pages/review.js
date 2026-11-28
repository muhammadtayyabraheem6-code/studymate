import { api, tzOffset } from '../api.js';
import { fail, refreshShell, reveal, startShell } from '../shell.js';
import { $, $$, badge, emptyState, esc, pageTop, params, plural, toast } from '../ui.js';

const page = $('#page');
const GRADES = [['again', 'Again', 'var(--color-coral)'], ['hard', 'Hard', 'var(--color-amber)'], ['good', 'Good', 'var(--color-blue)'], ['easy', 'Easy', 'var(--color-emerald)']];
// filter: 'all', 'none' (unfiled lessons) or a course id
const session = { cards: [], total: 0, index: 0, flipped: false, done: 0, xp: 0, again: 0, filter: Number(params.get('course_id')) || 'all', advanced: false };
let summary = null;

/* ---------------- side panel ---------------- */

function sidePanel() {
  const s = summary;
  const max = Math.max(1, ...s.upcoming.map((d) => d.count));
  const days = s.upcoming.map((d, i) => {
    const day = new Date(`${d.date}T00:00:00`);
    return `<div class="flex flex-1 flex-col items-center gap-1.5" title="${plural(d.count, 'card')} on ${day.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })}">
      <span class="tnum text-[11px] text-haze">${d.count || ''}</span>
      <div class="flex h-16 w-full items-end justify-center"><span class="col-bar w-[min(22px,70%)]" ${d.count ? '' : 'data-empty'} style="height:${d.count ? Math.max(5, (d.count / max) * 64) : 3}px;--i:${i}"></span></div>
      <span class="text-[11px] text-dim">${i === 0 ? 'Tmrw' : day.toLocaleDateString('en-GB', { weekday: 'short' })}</span></div>`;
  }).join('');
  const total = Math.max(1, s.total);
  const row = (label, n, color) => `<div><div class="flex justify-between text-[13px]"><span class="text-haze">${label}</span><span class="tnum">${n}</span></div><div class="bar mt-1.5" style="--c:${color}"><span style="width:${(n / total) * 100}%"></span></div></div>`;
  return `
    <div class="glass pg-sec">
      <p class="pg-label">today</p>
      <p class="tnum mt-2"><span class="pg-big text-[42px]" data-count="${s.due_now}">${s.due_now}</span> <span class="text-[16px] text-haze">due now</span></p>
      <p class="pg-label tnum mt-2">${s.reviewed_today} reviewed today / ${s.streak_days ? `${s.streak_days}-day streak` : 'no streak yet'}</p>
      <div class="mt-5 flex flex-col gap-3">${row('New', s.new, 'var(--color-haze)')}${row('Learning', s.learning, 'var(--color-blue)')}${row('Mastered', s.mastered, 'var(--color-emerald)')}</div>
      <p class="hint mt-3 leading-5">A card is mastered once its next review is a week or more away.</p>
    </div>
    <div class="glass pg-sec">
      <p class="pg-label">the next 7 days</p>
      <div class="mt-3 flex gap-1">${days}</div>
    </div>`;
}

/* ---------------- session ---------------- */

function filterChips() {
  const due = summary.by_course;
  if (!due.length) return '';
  const all = due.reduce((n, c) => n + c.due, 0);
  return `<div class="flex flex-wrap gap-2">
    <button type="button" class="chip" data-course="all" aria-pressed="${session.filter === 'all'}">All <span class="tnum opacity-70">${all}</span></button>
    ${due.map((c) => `<button type="button" class="chip" data-course="${c.course_id ?? 'none'}" aria-pressed="${session.filter === (c.course_id ?? 'none')}">
      ${c.course_id ? esc(c.name) : 'Unfiled'} <span class="tnum opacity-70">${c.due}</span></button>`).join('')}
  </div>`;
}

function sessionView() {
  if (session.index >= session.cards.length) {
    if (!session.done) {
      const next = summary.upcoming.find((d) => d.count);
      return emptyState({
        title: summary.total ? 'Nothing is due right now.' : 'No flashcards yet.',
        text: summary.total
          ? `Every card is resting until its next review.${next ? ` The next ${plural(next.count, 'card')} come back on ${new Date(`${next.date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long' })}.` : ''}`
          : 'Each lesson you make adds 8 to 12 cards here.',
        action: summary.total ? '<a class="btn-ghost btn-sm mt-1" href="library.html">Open the library</a>' : '<a class="btn-light btn-sm mt-1" href="studio.html">Make a lesson</a>',
      });
    }
    return `<div class="glass lit enter rounded-[22px] p-7 max-sm:p-5">
      <p class="pg-h2">Session done.</p>
      <p class="mt-2 text-[15px] leading-6 text-haze">You reviewed ${plural(session.done, 'card')} and earned ${session.xp} XP.${session.again ? ` ${plural(session.again, 'card')} you marked “Again” ${session.again === 1 ? 'comes' : 'come'} back in 10 minutes.` : ''}</p>
      <div class="mt-5 flex flex-wrap gap-2"><button type="button" class="btn-light btn-sm" data-reload>Check for more</button><a class="btn-ghost btn-sm" href="./">Home</a></div>
    </div>`;
  }
  const card = session.cards[session.index];
  const left = session.total - session.index;
  return `
    <div class="flex items-center justify-between gap-3 text-[13px] text-haze">
      <span class="tnum">${plural(left, 'card')} left</span>
      <span>${card.status === 'new' ? 'New card' : card.lapses ? `Forgotten ${plural(card.lapses, 'time')}` : 'Review'}</span>
    </div>
    <div class="bar mt-2"><span data-progress="${(session.index / session.total) * 100}" style="width:${(Math.max(0, session.index - (session.advanced ? 1 : 0)) / session.total) * 100}%"></span></div>
    <div class="flip mt-5 ${session.advanced ? 'card-next' : ''}" data-flipped="${session.flipped}">
      <div class="flip-inner min-h-[320px] max-sm:min-h-[270px]">
        <button type="button" data-flip class="flip-face glass flex flex-col rounded-[24px] p-8 text-left max-sm:p-5" aria-label="Show the answer">
          <span class="flex items-center gap-2 text-[13px] text-haze">${badge(card.course)}<span class="truncate">${esc(card.lesson.title)}</span></span>
          <span class="pg-display mt-5">${esc(card.front)}</span>
          <span class="mt-auto pt-6 text-[13px] text-dim">Click or press Space to see the answer</span>
        </button>
        <div class="flip-face flip-back glass flex flex-col rounded-[24px] p-8 max-sm:p-5">
          <span class="flex items-center gap-2 text-[13px] text-haze">${badge(card.course)}<a class="truncate hover:underline underline-offset-2" href="lesson.html?id=${card.lesson.id}">${esc(card.lesson.title)}</a></span>
          <p class="mt-5 text-[19px] leading-8 max-sm:text-[17px] max-sm:leading-7">${esc(card.back)}</p>
          <button type="button" data-flip class="btn-quiet btn-xs mt-auto self-start">Show question</button>
        </div>
      </div>
    </div>
    <div class="grades mt-5 grid grid-cols-4 gap-2 ${session.flipped ? '' : 'invisible'}" data-grades>
      ${GRADES.map(([g, label, color], i) => `<button type="button" data-grade="${g}" class="grade" style="--g:${color}">
        <span class="text-[15px] font-semibold">${label}</span><span class="tnum text-[12px] text-haze">${card.buttons[g]} · ${i + 1}</span></button>`).join('')}
    </div>
    <p class="hint mt-3">Keys: Space flips, 1 to 4 grade.</p>`;
}

function render() {
  page.innerHTML = `
    ${pageTop({
      kicker: `spaced repetition / ${summary.due_now ? `<em>${summary.due_now} due now</em>` : 'nothing due right now'} / ${summary.streak_days ? `${summary.streak_days}-day streak` : 'no streak yet'}`,
      title: 'Review',
      sub: 'Each card comes back just before you would forget it. Flip it, then say how well you knew it.',
    })}
    <div class="mt-[22px] grid grid-cols-[minmax(0,1fr)] items-start gap-[22px] xl:grid-cols-[minmax(0,1fr)_340px]">
      <section class="min-w-0 max-w-[760px]"><div id="chips">${filterChips()}</div><div id="session" class="mt-5">${sessionView()}</div></section>
      <aside id="side" class="flex flex-col gap-4">${sidePanel()}</aside>
    </div>`;
}

// After a grade the next card slides in and the progress bar grows from where it was.
const redrawSession = () => {
  $('#session').innerHTML = sessionView();
  const bar = $('[data-progress]');
  if (bar) requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = `${bar.dataset.progress}%`; }));
  session.advanced = false;
};

async function load() {
  const q = typeof session.filter === 'number' ? `&course_id=${session.filter}` : '';
  const [s, due] = await Promise.all([api(`/review/summary?tz_offset=${tzOffset()}`), api(`/review/due?limit=200${q}`)]);
  summary = s;
  session.cards = session.filter === 'none' ? due.cards.filter((c) => !c.course) : due.cards;
  session.total = due.cards.length;
  session.index = 0;
  session.flipped = false;
}

function flip() {
  session.flipped = !session.flipped;
  const el = $('.flip');
  if (el) el.dataset.flipped = String(session.flipped);
  $('[data-grades]')?.classList.toggle('invisible', !session.flipped);
}

async function grade(g) {
  const card = session.cards[session.index];
  if (!card) return;
  $$('[data-grade]').forEach((b) => { b.disabled = true; });
  try {
    const res = await api(`/flashcards/${card.id}/review`, { method: 'POST', body: { grade: g } });
    session.done += 1;
    session.xp += res.xp_gained;
    if (g === 'again') session.again += 1;
    session.index += 1;
    session.flipped = false;
    session.advanced = true;
    summary.due_now = res.due_now;
    summary.reviewed_today += 1;
    redrawSession();
    if (session.index >= session.cards.length) {
      summary = await api(`/review/summary?tz_offset=${tzOffset()}`);
      $('#side').innerHTML = sidePanel();
      refreshShell();
    }
  } catch (err) {
    $$('[data-grade]').forEach((b) => { b.disabled = false; });
    toast(err.message, 'error');
  }
}

page.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t || t.disabled) return;
  if ('flip' in t.dataset) return flip();
  if (t.dataset.grade) return grade(t.dataset.grade);
  if (t.dataset.course !== undefined) {
    const v = t.dataset.course;
    session.filter = v === 'all' || v === 'none' ? v : Number(v);
    history.replaceState(null, '', typeof session.filter === 'number' ? `?course_id=${session.filter}` : location.pathname);
    await load();
    render();
    return;
  }
  if ('reload' in t.dataset) { session.done = 0; session.xp = 0; session.again = 0; await load(); render(); }
});

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (session.index >= session.cards.length) return;
  if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); } else if (session.flipped && ['1', '2', '3', '4'].includes(e.key)) grade(GRADES[Number(e.key) - 1][0]);
});

try {
  await startShell('review');
  await load();
  render();
  reveal();
} catch (err) {
  if (err?.status !== 401) fail(err);
}
