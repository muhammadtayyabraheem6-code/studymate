import { api } from '../api.js';
import { withTimer } from '../actions.js';
import { setAssistantContext } from '../assistant.js';
import { mountChat } from '../chat.js';
import * as jobs from '../jobs.js';
import { renderMarkdown } from '../md.js';
import { countUp, replay } from '../motion.js';
import { readingOf, saveReading, scrollToSpot, spotIn } from '../read.js';
import { fail, refreshShell, reveal, shellData, startShell } from '../shell.js';
import { $, $$, SOURCE, backLink, badge, busy, confirmBox, esc, fmtDate, icon, idParam, lower, modal, pageTop, params, plural, toast } from '../ui.js';

const page = $('#page');
const lessonId = idParam();
const TABS = [['notes', 'Notes'], ['cards', 'Flashcards'], ['quiz', 'Quiz'], ['tutor', 'Tutor']];
let lesson = null;
// Opened without a #tab: go back to the tab, language and place you left (read.js).
const saved = lessonId && !location.hash && !params.get('made') ? readingOf(lessonId) : null;
let tab = TABS.some(([k]) => k === location.hash.slice(1)) ? location.hash.slice(1) : TABS.some(([k]) => k === saved?.tab) ? saved.tab : 'notes';
let lang = saved?.lang === 'ur' ? 'ur' : 'en'; // notes language: en or ur (Roman Urdu)
const deck = { order: [], index: 0, flipped: false, graded: { again: 0, hard: 0, good: 0, easy: 0 }, mode: 'practice', editing: null, advanced: false };
const quiz = { index: 0, answers: {}, result: null, dir: 0 }; // dir: which way the last move went, for the slide
let seenProgress = null; // the lesson's steps as last shown, so a step that just got done can pop
let refreshSoon = 0;

const shellLater = () => { clearTimeout(refreshSoon); refreshSoon = setTimeout(() => refreshShell().catch(() => {}), 1200); };

/* ---------------- header ---------------- */

function stepsHTML() {
  const p = lesson.progress;
  const before = seenProgress;
  seenProgress = { ...p };
  const step = (key, label, done) => `
    <button type="button" data-goto="${key}" ${done && before && !before[key] ? 'data-just' : ''} class="step-chip inline-flex h-8 items-center gap-2 rounded-full border px-3 text-[13px] ${done ? 'border-emerald/50 bg-emerald/[0.08] text-snow' : 'border-mist/12 text-haze hover:text-snow'}">
      ${done ? icon('check', 'size-3.5 text-emerald') : '<span class="size-1.5 rounded-full bg-current opacity-60"></span>'}${label}</button>`;
  return `${step('notes', 'Notes read', p.notes)}${step('cards', 'Cards reviewed', p.cards)}${step('quiz', 'Quiz taken', p.quiz)}`;
}

function header() {
  const c = lesson.course;
  const src = SOURCE[lesson.source_type] || SOURCE.file;
  const where = c
    ? `${badge(c)}<a class="hover:underline underline-offset-2" href="course.html?id=${c.id}">${esc(c.name)}</a>${lesson.topic ? `<span class="text-dim">›</span><a class="hover:underline underline-offset-2" href="course.html?id=${c.id}#topic-${lesson.topic.id}">${esc(lesson.topic.title)}</a>` : '<span class="text-dim">› not on a topic</span>'}`
    : '<span class="rounded-[6px] border border-mist/15 px-2 py-0.5 text-[12px] text-haze">Unfiled</span>';
  const kicker = [
    esc(lower(src.label)),
    lesson.source_name && lesson.source_type !== 'topic' ? esc(lesson.source_name) : '',
    lower(fmtDate(lesson.created_at, { day: 'numeric', month: 'long', year: 'numeric' })),
    lesson.source_url ? `<a href="${esc(lesson.source_url)}" target="_blank" rel="noopener noreferrer">watch on youtube</a>` : '',
  ].filter(Boolean).join(' / ');
  const menu = `
      <details class="relative" data-menu>
        <summary class="btn-ghost btn-sm list-none [&::-webkit-details-marker]:hidden">More</summary>
        <div class="glass absolute right-0 z-20 mt-2 flex w-56 flex-col rounded-[16px] p-1.5">
          <button type="button" class="btn-quiet btn-sm justify-start" data-rename>${icon('edit', 'size-4')}Rename</button>
          <button type="button" class="btn-quiet btn-sm justify-start" data-refile>${icon('route', 'size-4')}Move to a course</button>
          <button type="button" class="btn-quiet btn-sm justify-start" data-source>${icon('eye', 'size-4')}View the source</button>
          <button type="button" class="btn-quiet btn-sm justify-start text-coral!" data-delete>${icon('trash', 'size-4')}Delete lesson</button>
        </div>
      </details>`;
  return `
    ${pageTop({ back: backLink(c ? `course.html?id=${c.id}` : 'library.html', c ? lower(c.name) : 'library'), kicker, title: esc(lesson.title), long: lesson.title.length > 30, actions: menu })}
    <div class="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-2 text-[14px] text-haze">${where}
      ${lesson.filed_by === 'ai' ? `<button type="button" data-refile class="rounded-full border border-cyan/35 px-2.5 py-0.5 text-[12px] text-cyan hover:bg-cyan/10" title="StudyMate chose this course and topic. Click to change.">Filed by StudyMate · change</button>` : ''}
    </div>
    <div id="made"></div>
    <div class="mt-5 flex flex-wrap gap-2" id="steps">${stepsHTML()}</div>
    <div class="mt-7 -mx-1 flex gap-1 overflow-x-auto border-b border-mist/10 px-1 pb-3" role="tablist" aria-label="Lesson" data-tabs="lesson">
      ${TABS.map(([k, label]) => `<button type="button" role="tab" class="tab flex-none" data-tab="${k}" aria-selected="${k === tab}">${label}${k === 'cards' ? ` <span class="tnum text-dim">${lesson.flashcards.length}</span>` : k === 'quiz' ? ` <span class="tnum text-dim">${lesson.quiz.length}</span>` : ''}</button>`).join('')}
    </div>
    <div id="tabpanel" class="mt-6"></div>`;
}

function madeBanner() {
  if (!params.get('made')) return;
  let info = null;
  try { info = JSON.parse(sessionStorage.getItem(`studymate.made.${lesson.id}`) || 'null'); } catch { /* ignore */ }
  const where = lesson.course
    ? `${lesson.filed_by === 'ai' ? 'StudyMate filed it into' : 'Filed into'} <b class="font-semibold text-snow">${esc(lesson.course.name)}</b>${lesson.topic ? ` › <b class="font-semibold text-snow">${esc(lesson.topic.title)}</b>` : ''}.`
    : 'It did not clearly belong to any of your courses, so it is unfiled.';
  $('#made').innerHTML = `<div class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[16px] border border-emerald/35 bg-emerald/[0.06] px-4 py-3 text-[14px] leading-6">
    ${icon('check', 'size-[18px] flex-none text-emerald')}<p class="min-w-0 flex-1">Study set ready: ${plural(lesson.flashcards.length, 'flashcard')} and ${plural(lesson.quiz.length, 'quiz question')}. ${where}${info?.notice ? ` ${esc(info.notice)}` : ''}</p>
    <button type="button" class="btn-ghost btn-xs" data-refile>Change</button></div>`;
  history.replaceState(null, '', `lesson.html?id=${lesson.id}${location.hash}`);
}

/* ---------------- notes ---------------- */

async function renderNotes() {
  const panel = $('#tabpanel');
  const read = lesson.progress.notes;
  panel.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex gap-1 rounded-full bg-mist/[0.04] p-1" role="group" aria-label="Language" data-tabs="lang">
        <button type="button" class="tab h-9" data-lang="en" aria-selected="${lang === 'en'}">English</button>
        <button type="button" class="tab h-9" data-lang="ur" aria-selected="${lang === 'ur'}">Roman Urdu</button>
      </div>
      <p class="hint max-sm:hidden">Select any part of the notes to have it explained in Roman Urdu.</p>
    </div>
    <article id="notes" class="notes mt-6 max-w-[74ch]"></article>
    <div class="mt-10 flex max-w-[74ch] flex-wrap items-center justify-between gap-3 border-t border-mist/10 pt-6">
      <p class="text-[14px] text-haze">${read ? 'You marked these notes as read.' : 'Read them all? Mark it so the lesson moves forward.'}</p>
      <button type="button" class="${read ? 'btn-quiet' : 'btn-light'} btn-sm" data-read="${read ? 'no' : 'yes'}">${read ? 'Mark as unread' : `${icon('check', 'size-4')}Mark notes as read`}</button>
    </div>`;
  const notes = $('#notes');
  if (lang === 'en') return renderMarkdown(notes, lesson.notes_md);
  if (lesson.notes_roman_urdu) {
    await renderMarkdown(notes, lesson.notes_roman_urdu);
    notes.insertAdjacentHTML('afterbegin', `<p class="hint mb-6">Roman Urdu version, saved with this lesson. <button type="button" class="underline underline-offset-2 hover:text-snow" data-rewrite>Write it again</button></p>`);
    return;
  }
  notes.innerHTML = `<div class="flex items-center gap-3 text-[15px] text-haze"><span class="spinner"></span><span data-ur-status>Writing the Roman Urdu version</span></div>`;
  await loadRomanUrdu(false);
}

async function loadRomanUrdu(force) {
  const started = Date.now();
  const tick = setInterval(() => { const s = $('[data-ur-status]'); if (s) s.textContent = `Writing the Roman Urdu version · ${Math.round((Date.now() - started) / 1000)} s`; }, 1000);
  try {
    const res = await api('/explain', { method: 'POST', body: { lesson_id: lesson.id, force } });
    lesson.notes_roman_urdu = res.markdown;
    lesson.has_roman_urdu = true;
    if (tab === 'notes' && lang === 'ur') await renderNotes();
  } catch (err) {
    const notes = $('#notes');
    if (notes) notes.innerHTML = `<p class="text-[15px] text-coral">${esc(err.message)}</p><button type="button" class="btn-ghost btn-sm mt-3" data-lang="ur">Try again</button>`;
  } finally {
    clearInterval(tick);
  }
}

/* Select text in the notes, a card or a quiz explanation -> explain it in Roman Urdu. */
let explainBtn = null;
function hideExplain() { explainBtn?.remove(); explainBtn = null; }
document.addEventListener('selectionchange', () => {
  clearTimeout(document._selT);
  document._selT = setTimeout(() => {
    const sel = document.getSelection();
    const text = sel && !sel.isCollapsed ? sel.toString().trim() : '';
    const scope = sel?.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement)?.closest?.('#notes, [data-explainable]');
    if (!text || text.length < 12 || !scope) return hideExplain();
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!explainBtn) {
      explainBtn = document.createElement('button');
      explainBtn.type = 'button';
      explainBtn.className = 'btn-light btn-xs pop-in fixed z-40 shadow-xl';
      explainBtn.innerHTML = `${icon('speak', 'size-4')}Roman Urdu mein samjhao`;
      explainBtn.addEventListener('mousedown', (e) => e.preventDefault());
      explainBtn.addEventListener('click', () => { const t = explainBtn.dataset.text; hideExplain(); explainSnippet(t); });
      document.body.append(explainBtn);
    }
    explainBtn.dataset.text = text.slice(0, 6000);
    const top = rect.top > 56 ? rect.top - 44 : rect.bottom + 10;
    explainBtn.style.top = `${top}px`;
    explainBtn.style.left = `${Math.max(8, Math.min(rect.left + rect.width / 2 - 100, innerWidth - 220))}px`;
  }, 180);
});
window.addEventListener('scroll', hideExplain, { passive: true });

async function explainSnippet(text) {
  const d = modal({
    title: 'Roman Urdu mein',
    wide: true,
    body: `<blockquote class="border-l-2 border-mist/20 pl-4 text-[14px] leading-6 text-haze">${esc(text.length > 400 ? `${text.slice(0, 400)}…` : text)}</blockquote>
      <div data-out class="notes notes-sm mt-5"><div class="flex items-center gap-3 text-haze"><span class="spinner"></span><span>Samjha raha hai…</span></div></div>`,
  });
  try {
    const res = await api('/explain', { method: 'POST', body: { lesson_id: lesson.id, text } });
    if (d.open) await renderMarkdown($('[data-out]', d), res.markdown);
  } catch (err) {
    if (d.open) $('[data-out]', d).innerHTML = `<p class="text-coral">${esc(err.message)}</p>`;
  }
}

/* ---------------- flashcards ---------------- */

const cardStatus = { new: 'New', learning: 'Learning', mastered: 'Mastered' };
const GRADE_COLOR = { again: 'var(--color-coral)', hard: 'var(--color-amber)', good: 'var(--color-blue)', easy: 'var(--color-emerald)' };

function dueText(card) {
  if (!card.last_reviewed_at) return 'not reviewed yet';
  if (card.due) return 'due now';
  const mins = (new Date(card.due_at) - Date.now()) / 60000;
  if (mins < 60) return `back in ${Math.max(1, Math.ceil(mins))} min`;
  if (mins < 36 * 60) return 'back tomorrow';
  return `back on ${fmtDate(card.due_at)}`;
}

function startDeck() {
  // Cards that are due come first, then the rest in their original order.
  const cards = lesson.flashcards;
  deck.order = [...cards.filter((c) => c.due), ...cards.filter((c) => !c.due)].map((c) => c.id);
  deck.index = 0;
  deck.flipped = false;
  deck.graded = { again: 0, hard: 0, good: 0, easy: 0 };
}

function renderCards() {
  const panel = $('#tabpanel');
  const modes = `<div class="inline-flex gap-1 rounded-full bg-mist/[0.04] p-1" role="group" aria-label="View" data-tabs="deck">
      <button type="button" class="tab h-9" data-deck="practice" aria-selected="${deck.mode === 'practice'}">Practice</button>
      <button type="button" class="tab h-9" data-deck="list" aria-selected="${deck.mode === 'list'}">All cards</button></div>`;
  if (!lesson.flashcards.length) {
    panel.innerHTML = `${modes}<p class="mt-6 text-[15px] text-haze">This lesson has no flashcards. Add your own under All cards.</p>`;
    if (deck.mode === 'list') renderCardList();
    return;
  }
  if (deck.mode === 'list') { panel.innerHTML = modes; return renderCardList(); }
  if (!deck.order.length) startDeck();
  if (deck.index >= deck.order.length) {
    const g = deck.graded;
    panel.innerHTML = `${modes}
      <div class="glass lit enter mt-6 max-w-[640px] rounded-[24px] p-7 max-sm:p-5">
        <p class="pg-h2">Deck finished.</p>
        <p class="mt-2 text-[15px] leading-6 text-haze">You went through ${plural(deck.order.length, 'card')}: ${g.again} again, ${g.hard} hard, ${g.good} good, ${g.easy} easy. Each card now comes back on its own schedule; the Review page collects the ones that are due.</p>
        <div class="mt-5 flex flex-wrap gap-2"><button type="button" class="btn-light btn-sm" data-restart>Go through again</button><a class="btn-ghost btn-sm" href="review.html">Open Review</a></div>
      </div>`;
    return;
  }
  const card = lesson.flashcards.find((c) => c.id === deck.order[deck.index]);
  const n = deck.order.length;
  panel.innerHTML = `${modes}
    <div class="mt-6 max-w-[720px]">
      <div class="flex items-center justify-between gap-3 text-[13px] text-haze">
        <span class="tnum">Card ${deck.index + 1} of ${n}</span>
        <span>${cardStatus[card.status]} · ${dueText(card)}</span>
      </div>
      <div class="bar mt-2"><span data-progress="${(deck.index / n) * 100}" style="width:${(Math.max(0, deck.index - (deck.advanced ? 1 : 0)) / n) * 100}%"></span></div>
      <div class="flip mt-5 ${deck.advanced ? 'card-next' : ''}" data-flipped="${deck.flipped}">
        <div class="flip-inner min-h-[300px] max-sm:min-h-[260px]">
          <button type="button" data-flip class="flip-face glass flex flex-col rounded-[24px] p-8 text-left max-sm:p-5" aria-label="Show the answer">
            <span class="pg-label">question</span>
            <span class="pg-display mt-4" data-explainable>${esc(card.front)}</span>
            <span class="mt-auto pt-6 text-[13px] text-dim">Click or press Space to see the answer</span>
          </button>
          <div class="flip-face flip-back glass flex flex-col rounded-[24px] p-8 max-sm:p-5">
            <span class="pg-label">answer</span>
            <p class="mt-4 text-[19px] leading-8 max-sm:text-[17px] max-sm:leading-7" data-explainable>${esc(card.back)}</p>
            <div class="mt-auto flex flex-wrap gap-2 pt-6">
              <button type="button" class="btn-quiet btn-xs" data-explain-card>${icon('speak', 'size-4')}Roman Urdu mein samjhao</button>
              <button type="button" class="btn-quiet btn-xs" data-flip>Show question</button>
            </div>
          </div>
        </div>
      </div>
      <div class="grades mt-5 grid grid-cols-4 gap-2 ${deck.flipped ? '' : 'invisible'}" data-grades>
        ${[['again', 'Again'], ['hard', 'Hard'], ['good', 'Good'], ['easy', 'Easy']].map(([g, label], i) => `
          <button type="button" data-grade="${g}" class="grade" style="--g:${GRADE_COLOR[g]}">
            <span class="text-[15px] font-semibold">${label}</span><span class="tnum text-[12px] text-haze">${card.buttons[g]} · ${i + 1}</span></button>`).join('')}
      </div>
    </div>`;
  // After a grade the bar grows from where it was, while the next card slides in.
  const bar = $('[data-progress]', panel);
  if (bar && deck.advanced) requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.width = `${bar.dataset.progress}%`; }));
  deck.advanced = false;
}

async function grade(g) {
  const id = deck.order[deck.index];
  const buttons = $$('[data-grade]');
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const res = await api(`/flashcards/${id}/review`, { method: 'POST', body: { grade: g } });
    const i = lesson.flashcards.findIndex((c) => c.id === id);
    lesson.flashcards[i] = { ...lesson.flashcards[i], ...res.card };
    lesson.progress = res.lesson_progress;
    deck.graded[g] += 1;
    deck.index += 1;
    deck.flipped = false;
    deck.advanced = true;
    $('#steps').innerHTML = stepsHTML();
    renderCards();
    shellLater();
  } catch (err) {
    buttons.forEach((b) => { b.disabled = false; });
    toast(err.message, 'error');
  }
}

function renderCardList() {
  const panel = $('#tabpanel');
  panel.insertAdjacentHTML('beforeend', `
    <form id="add-card" class="panel mt-6 grid max-w-[860px] gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
      <div><label class="label" for="ac-front">New card: question</label><input id="ac-front" class="field" maxlength="600" required></div>
      <div><label class="label" for="ac-back">Answer</label><input id="ac-back" class="field" maxlength="1200" required></div>
      <button class="btn-light btn-sm h-11">${icon('plus', 'size-4')}Add</button>
    </form>
    <ol class="mt-4 flex max-w-[860px] flex-col gap-2">
      ${lesson.flashcards.map((c, i) => deck.editing === c.id ? `
        <li class="panel p-4"><form data-save-card="${c.id}" class="flex flex-col gap-3">
          <div><label class="label" for="ec-front">Question</label><textarea id="ec-front" class="field min-h-[70px]" maxlength="600">${esc(c.front)}</textarea></div>
          <div><label class="label" for="ec-back">Answer</label><textarea id="ec-back" class="field min-h-[90px]" maxlength="1200">${esc(c.back)}</textarea></div>
          <div class="flex justify-end gap-2"><button type="button" class="btn-ghost btn-sm" data-cancel-edit>Cancel</button><button class="btn-light btn-sm">Save card</button></div>
        </form></li>` : `
        <li class="panel flex items-start gap-4 p-4 max-sm:gap-3">
          <span class="tnum mt-0.5 w-6 flex-none text-[13px] text-dim">${i + 1}</span>
          <div class="min-w-0 flex-1">
            <p class="text-[15px] font-semibold leading-6">${esc(c.front)}</p>
            <p class="mt-1 text-[15px] leading-6 text-haze">${esc(c.back)}</p>
            <p class="mt-2 text-[12px] text-dim">${cardStatus[c.status]} · ${dueText(c)}</p>
          </div>
          <div class="flex flex-none gap-1">
            <button type="button" class="btn-quiet btn-xs size-8 p-0" data-edit-card="${c.id}" aria-label="Edit card">${icon('edit', 'size-4')}</button>
            <button type="button" class="btn-quiet btn-xs size-8 p-0" data-del-card="${c.id}" aria-label="Delete card">${icon('trash', 'size-4')}</button>
          </div>
        </li>`).join('')}
    </ol>`);
}

/* ---------------- quiz ---------------- */

function renderQuiz() {
  const panel = $('#tabpanel');
  const qs = lesson.quiz;
  if (!qs.length) { panel.innerHTML = '<p class="text-[15px] text-haze">This lesson has no quiz.</p>'; return; }
  if (quiz.result) return renderQuizResult();
  const q = qs[quiz.index];
  const chosen = quiz.answers[q.id];
  const last = quiz.index === qs.length - 1;
  panel.innerHTML = `
    <div class="max-w-[760px]">
      <div class="flex items-center justify-between gap-3 text-[13px] text-haze">
        <span class="tnum">Question ${quiz.index + 1} of ${qs.length}</span>
        <span>${lesson.quiz_best == null ? 'First try' : `Your best: ${lesson.quiz_best} of ${qs.length}`}</span>
      </div>
      <div class="mt-2 flex gap-1.5">${qs.map((x, i) => `<span class="seg" data-state="${i < quiz.index || quiz.answers[x.id] !== undefined ? 'done' : i === quiz.index ? 'now' : ''}"></span>`).join('')}</div>
      <div class="${quiz.dir > 0 ? 'from-right' : quiz.dir < 0 ? 'from-left' : ''}">
      <p class="pg-display mt-6">${esc(q.question)}</p>
      <div class="mt-6 flex flex-col gap-2.5" role="radiogroup" aria-label="Answers">
        ${q.options.map((o, i) => `
          <button type="button" role="radio" aria-checked="${chosen === i}" data-choose="${i}" class="quiz-opt">
            <span class="quiz-key">${'ABCDEF'[i]}</span><span class="pt-0.5">${esc(o)}</span></button>`).join('')}
      </div>
      </div>
      <div class="mt-6 flex items-center justify-between gap-3">
        <button type="button" class="btn-quiet btn-sm ${quiz.index ? '' : 'invisible'}" data-qmove="-1">${icon('back', 'size-4')}Back</button>
        ${last
          ? `<button type="button" class="btn-light btn-sm" data-submit-quiz ${Object.keys(quiz.answers).length ? '' : 'disabled'}>See my score</button>`
          : `<button type="button" class="btn-light btn-sm" data-qmove="1" ${chosen === undefined ? 'disabled' : ''}>Next${icon('arrow', 'size-4')}</button>`}
      </div>
    </div>`;
}

function renderQuizResult() {
  const r = quiz.result;
  $('#tabpanel').innerHTML = `
    <div class="max-w-[760px]">
      <div class="glass lit enter rounded-[24px] p-7 max-sm:p-5">
        <p class="pg-label">your score</p>
        <p class="tnum pg-big mt-2 text-[56px]"><span data-count="${r.score}" data-delay="250">${r.score}</span> <span class="text-[30px] font-medium text-haze">of ${r.total}</span></p>
        <p class="mt-3 text-[15px] text-haze">${r.xp_gained ? `+${r.xp_gained} XP. ` : ''}${r.first_attempt ? 'First try.' : `Best so far: ${r.best} of ${r.total}.`}${!r.xp_gained && !r.first_attempt ? ' XP is only given for beating your best.' : ''}</p>
        <div class="mt-5 flex flex-wrap gap-2"><button type="button" class="btn-light btn-sm" data-retake>Try again</button><button type="button" class="btn-ghost btn-sm" data-goto="tutor">Ask the tutor about it</button></div>
      </div>
      <ol class="stagger mt-6 flex flex-col gap-3">
        ${r.results.map((x, i) => `
          <li class="panel p-5 max-sm:p-4">
            <p class="flex items-start gap-3 text-[16px] leading-6"><span class="mt-0.5 grid size-6 flex-none place-items-center rounded-full ${x.correct ? 'bg-emerald text-ink' : 'bg-coral text-ink'}">${icon(x.correct ? 'check' : 'x', 'size-3.5')}</span><span><span class="tnum text-dim">${i + 1}.</span> ${esc(x.question)}</span></p>
            <ul class="mt-3 flex flex-col gap-1.5 pl-9">
              ${x.options.map((o, k) => `<li class="text-[15px] leading-6 ${k === x.correct_index ? 'text-emerald' : k === x.chosen ? 'text-coral line-through decoration-coral/60' : 'text-haze'}">${'ABCDEF'[k]}. ${esc(o)}${k === x.correct_index ? ' · correct answer' : k === x.chosen ? ' · your answer' : ''}</li>`).join('')}
              ${x.chosen == null ? '<li class="text-[14px] text-amber">Not answered.</li>' : ''}
            </ul>
            ${x.explanation ? `<p class="mt-3 pl-9 text-[14px] leading-6 text-haze" data-explainable>${esc(x.explanation)}</p>
              <button type="button" class="btn-quiet btn-xs mt-2 ml-7" data-explain-q="${i}">${icon('speak', 'size-4')}Roman Urdu mein samjhao</button>` : ''}
          </li>`).join('')}
      </ol>
    </div>`;
}

async function submitQuiz(button) {
  const answers = lesson.quiz.map((q) => ({ question_id: q.id, choice: quiz.answers[q.id] ?? null }));
  busy(button, true, 'Checking');
  try {
    quiz.result = await api(`/lessons/${lesson.id}/quiz-attempts`, { method: 'POST', body: { answers } });
    lesson.quiz_best = quiz.result.best;
    lesson.progress = quiz.result.progress;
    $('#steps').innerHTML = stepsHTML();
    renderQuizResult();
    countUp($('#tabpanel'));
    window.scrollTo({ top: $('#tabpanel').offsetTop - 80, behavior: 'smooth' });
    shellLater();
  } catch (err) {
    busy(button, false);
    toast(err.message, 'error');
  }
}

/* ---------------- tutor ---------------- */

function renderTutor() {
  $('#tabpanel').innerHTML = '<div id="lesson-chat" class="glass flex h-[calc(100dvh-110px)] max-h-[860px] min-h-[440px] max-w-[880px] flex-col rounded-[22px] p-5 max-sm:h-[calc(100dvh-90px)] max-sm:p-4"></div>';
  mountChat($('#lesson-chat'), {
    scope: { lesson_id: lesson.id },
    title: 'Ask about this lesson',
    intro: 'Answers come from these notes and the original material. When something is not in them, the tutor says so before answering from general knowledge.',
    suggestions: ['Explain the hardest part simply.', 'Give me a real-life example.', 'Mujhe Roman Urdu mein samjhao.', 'What could come in the exam from this?'],
  });
  // Bring the tab bar to the top so the whole chat, input included, fits on the screen.
  const tabs = $('[role=tablist]');
  if (tabs) window.scrollTo({ top: tabs.getBoundingClientRect().top + scrollY - 16, behavior: 'smooth' });
}

/* ---------------- tabs and dialogs ---------------- */

function show(next, animate = true) {
  if (tab === 'notes' && next !== 'notes') rememberSpot();
  tab = next;
  history.replaceState(null, '', `${location.pathname}${location.search}#${tab}`);
  $$('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  hideExplain();
  quiz.dir = 0;
  if (lesson) saveReading(lesson.id, { tab });
  readBar(tab === 'notes' ? null : 0);
  let done;
  if (tab === 'notes') done = renderNotes();
  else if (tab === 'cards') renderCards();
  else if (tab === 'quiz') renderQuiz();
  else renderTutor();
  if (animate) replay($('#tabpanel'));
  return done;
}

function render() {
  page.innerHTML = header();
  document.title = `${lesson.title} · StudyMate`;
  madeBanner();
  const ready = show(tab, false);
  reveal();
  return ready;
}

/* ---------------- where you stopped reading ---------------- */

// A thin line along the top of the window shows how far down the notes you are.
let bar = null;
function readBar(p) {
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'read-bar';
    bar.setAttribute('aria-hidden', 'true');
    document.body.append(bar);
  }
  if (p === null) {
    const notes = $('#notes');
    if (!notes) return;
    const box = notes.getBoundingClientRect();
    p = Math.min(1, Math.max(0, (innerHeight * 0.5 - box.top) / Math.max(1, box.height)));
  }
  bar.style.transform = `scaleX(${p})`;
  bar.dataset.on = String(tab === 'notes' && p > 0.005);
}

function rememberSpot() {
  const notes = $('#notes');
  if (!lesson || tab !== 'notes' || !notes || !notes.querySelector('h1, h2, h3, h4, p')) return;
  const spot = spotIn(notes);
  const old = readingOf(lesson.id);
  saveReading(lesson.id, {
    tab, lang, h: spot.h, dy: spot.dy, fraction: spot.fraction, section: spot.section,
    furthest: Math.max(old?.furthest || 0, spot.seen),
  });
}

let spotTimer = 0;
let frame = 0;
window.addEventListener('scroll', () => {
  if (tab !== 'notes') return;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => readBar(null));
  clearTimeout(spotTimer);
  spotTimer = setTimeout(rememberSpot, 350);
}, { passive: true });
window.addEventListener('pagehide', rememberSpot);
document.addEventListener('visibilitychange', () => { if (document.hidden) rememberSpot(); });

/** Back at the saved place: say so, with a way back to the top. */
function resumeChip(spot) {
  const chip = document.createElement('div');
  chip.className = 'resume-chip';
  chip.setAttribute('role', 'status');
  chip.innerHTML = `${icon('route', 'size-4 flex-none text-haze')}
    <span class="min-w-0 truncate">Continuing where you left off${spot.section ? `: <b class="font-semibold">${esc(spot.section)}</b>` : ''}</span>
    <button type="button" class="toast-act" data-top>Back to top</button>
    <button type="button" class="icon-btn size-7" data-x aria-label="Close">${icon('x', 'size-3.5')}</button>`;
  document.body.append(chip);
  const leave = () => {
    if (!chip.isConnected || chip.dataset.leaving !== undefined) return;
    chip.dataset.leaving = '';
    setTimeout(() => chip.remove(), 300);
  };
  chip.querySelector('[data-top]').onclick = () => { window.scrollTo({ top: 0, behavior: 'smooth' }); leave(); };
  chip.querySelector('[data-x]').onclick = leave;
  setTimeout(leave, 8000);
}

/** Pick a quiz answer. Updated in place, so the choice animates instead of the question being redrawn. */
function choose(i) {
  const q = lesson.quiz[quiz.index];
  if (!q || i >= q.options.length) return;
  quiz.answers[q.id] = i;
  const options = $$('[data-choose]');
  if (!options.length) return renderQuiz();
  options.forEach((b) => b.setAttribute('aria-checked', String(Number(b.dataset.choose) === i)));
  const seg = $$('.seg')[quiz.index];
  if (seg) seg.dataset.state = 'done';
  $$('[data-qmove="1"], [data-submit-quiz]').forEach((b) => { b.disabled = false; });
}

function refileDialog() {
  const courses = shellData()?.courses || [];
  const d = modal({
    title: 'Move to a course',
    body: `
      <form class="flex flex-col gap-4">
        <div><label class="label" for="rf-course">Course</label>
          <select id="rf-course" class="field"><option value="">No course (unfiled)</option>${courses.map((c) => `<option value="${c.id}" ${c.id === lesson.course?.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
        <div><label class="label" for="rf-topic">Topic</label><select id="rf-topic" class="field"></select></div>
        <div class="flex justify-end gap-2"><button type="button" class="btn-ghost btn-sm" data-cancel>Cancel</button><button class="btn-light btn-sm">Move</button></div>
      </form>`,
  });
  const fill = () => {
    const course = courses.find((c) => c.id === Number($('#rf-course', d).value));
    const units = [];
    for (const t of course?.topics || []) (units[t.unit_index] ||= { title: t.unit, topics: [] }).topics.push(t);
    $('#rf-topic', d).innerHTML = `<option value="">${course ? 'Not on a topic' : '—'}</option>${units.filter(Boolean).map((u, i) => `<optgroup label="Unit ${i + 1}: ${esc(u.title)}">${u.topics.map((t) => `<option value="${t.id}" ${t.id === lesson.topic?.id ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</optgroup>`).join('')}`;
    $('#rf-topic', d).disabled = !course;
  };
  fill();
  $('#rf-course', d).addEventListener('change', fill);
  $('[data-cancel]', d).onclick = () => d.close();
  $('form', d).addEventListener('submit', async (e) => {
    e.preventDefault();
    const courseId = Number($('#rf-course', d).value) || null;
    const topicId = Number($('#rf-topic', d).value) || null;
    const body = topicId ? { topic_id: topicId } : courseId ? { course_id: courseId, topic_id: null } : { course_id: null };
    try {
      lesson = (await api(`/lessons/${lesson.id}`, { method: 'PATCH', body })).lesson;
      d.close();
      render();
      refreshShell();
      toast('Moved.', 'success');
    } catch (err) { toast(err.message, 'error'); }
  });
}

function renameDialog() {
  const d = modal({
    title: 'Rename lesson',
    body: `<form class="flex flex-col gap-4"><div><label class="label" for="rn">Title</label><input id="rn" class="field" maxlength="200" value="${esc(lesson.title)}" required></div>
      <div class="flex justify-end gap-2"><button type="button" class="btn-ghost btn-sm" data-cancel>Cancel</button><button class="btn-light btn-sm">Save</button></div></form>`,
  });
  $('[data-cancel]', d).onclick = () => d.close();
  $('#rn', d).select();
  $('form', d).addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('#rn', d).value.trim();
    if (!title) return;
    try {
      lesson = (await api(`/lessons/${lesson.id}`, { method: 'PATCH', body: { title } })).lesson;
      d.close();
      render();
    } catch (err) { toast(err.message, 'error'); }
  });
}

async function sourceDialog() {
  const d = modal({ title: 'Source', wide: true, body: '<div data-src class="flex items-center gap-3 text-haze"><span class="spinner"></span>Loading</div>' });
  try {
    const s = await api(`/lessons/${lesson.id}/source`);
    const box = $('[data-src]', d);
    if (!box) return;
    box.className = '';
    box.innerHTML = s.text
      ? `<p class="hint">${esc(SOURCE[s.source_type]?.label || 'Source')}${s.source_name ? ` · ${esc(s.source_name)}` : ''} · ${plural(s.text.length, 'character').replace(/^\d+/, (n) => Number(n).toLocaleString('en'))}</p>
         <div class="mt-3 max-h-[60vh] overflow-y-auto rounded-[14px] border border-mist/10 bg-ink/50 p-4 text-[14px] leading-6 whitespace-pre-wrap" data-explainable>${esc(s.text)}</div>`
      : '<p class="text-[15px] leading-6 text-haze">This lesson was written from the course outline, so it has no source text.</p>';
  } catch (err) { $('[data-src]', d).textContent = err.message; }
}

async function deleteLesson() {
  if (!(await confirmBox({ title: 'Delete this lesson?', message: `${esc(lesson.title)} and its ${plural(lesson.flashcards.length, 'flashcard')}, quiz and chat will be removed.`, confirm: 'Delete lesson' }))) return;
  try {
    await api(`/lessons/${lesson.id}`, { method: 'DELETE' });
    location.href = lesson.course ? `course.html?id=${lesson.course.id}` : 'library.html';
  } catch (err) { toast(err.message, 'error'); }
}

/* ---------------- events ---------------- */

page.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t || t.disabled) return;
  const d = t.dataset;
  if (t.closest('[data-menu]')) t.closest('details').open = false;
  if (d.tab) return show(d.tab);
  if (d.goto) return show(d.goto);
  if ('refile' in d) return refileDialog();
  if ('rename' in d) return renameDialog();
  if ('source' in d) return sourceDialog();
  if ('delete' in d) return deleteLesson();
  // notes
  if (d.lang) {
    lang = d.lang;
    saveReading(lesson.id, { lang, h: -1, dy: 0, fraction: 0 });
    await renderNotes();
    return replay($('#notes'));
  }
  if ('rewrite' in d) {
    const notes = $('#notes');
    notes.innerHTML = '<div class="flex items-center gap-3 text-[15px] text-haze"><span class="spinner"></span><span data-ur-status>Writing the Roman Urdu version</span></div>';
    return loadRomanUrdu(true);
  }
  if (d.read) {
    try {
      lesson = (await withTimer(t, 'Saving', () => api(`/lessons/${lesson.id}`, { method: 'PATCH', body: { notes_read: d.read === 'yes' } }))).lesson;
      $('#steps').innerHTML = stepsHTML();
      renderNotes();
      if (d.read === 'yes') toast('Notes marked as read.', 'success');
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  // flashcards
  if (d.deck) { deck.mode = d.deck; deck.editing = null; return renderCards(); }
  if ('flip' in d) { deck.flipped = !deck.flipped; $('.flip').dataset.flipped = String(deck.flipped); $('[data-grades]')?.classList.toggle('invisible', !deck.flipped); return; }
  if (d.grade) return grade(d.grade);
  if ('restart' in d) { startDeck(); return renderCards(); }
  if ('explainCard' in d) { const c = lesson.flashcards.find((x) => x.id === deck.order[deck.index]); return explainSnippet(`${c.front}\n${c.back}`); }
  if (d.editCard) { deck.editing = Number(d.editCard); return renderCards(); }
  if ('cancelEdit' in d) { deck.editing = null; return renderCards(); }
  if (d.delCard) {
    if (!(await confirmBox({ title: 'Delete this card?', message: 'Its review history goes with it.', confirm: 'Delete card' }))) return;
    try {
      await api(`/flashcards/${d.delCard}`, { method: 'DELETE' });
      lesson.flashcards = lesson.flashcards.filter((c) => c.id !== Number(d.delCard));
      deck.order = [];
      render();
      shellLater();
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  // quiz
  if (d.choose !== undefined) return choose(Number(d.choose));
  if (d.qmove) { quiz.dir = Number(d.qmove); quiz.index = Math.max(0, Math.min(lesson.quiz.length - 1, quiz.index + quiz.dir)); return renderQuiz(); }
  if ('submitQuiz' in d) return submitQuiz(t);
  if ('retake' in d) { quiz.index = 0; quiz.answers = {}; quiz.result = null; quiz.dir = 0; renderQuiz(); return replay($('#tabpanel')); }
  if (d.explainQ !== undefined) { const x = quiz.result.results[Number(d.explainQ)]; return explainSnippet(`${x.question}\nCorrect answer: ${x.options[x.correct_index]}\n${x.explanation}`); }
});

page.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  try {
    if (form.id === 'add-card') {
      const front = $('#ac-front').value.trim();
      const back = $('#ac-back').value.trim();
      if (!front || !back) return toast('Write both a question and an answer.', 'error');
      const res = await api(`/lessons/${lesson.id}/flashcards`, { method: 'POST', body: { front, back } });
      lesson.flashcards.push(res.card);
      lesson.progress.cards = false;
      deck.order = [];
      render();
      toast('Card added.', 'success');
      shellLater();
    } else if (form.dataset.saveCard) {
      const id = Number(form.dataset.saveCard);
      const res = await api(`/flashcards/${id}`, { method: 'PATCH', body: { front: $('#ec-front').value.trim(), back: $('#ec-back').value.trim() } });
      const i = lesson.flashcards.findIndex((c) => c.id === id);
      lesson.flashcards[i] = res.card;
      deck.editing = null;
      renderCards();
    }
  } catch (err) { toast(err.message, 'error'); }
});

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (tab === 'cards' && deck.mode === 'practice' && deck.index < deck.order.length) {
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      deck.flipped = !deck.flipped;
      const flip = $('.flip');
      if (flip) flip.dataset.flipped = String(deck.flipped);
      $('[data-grades]')?.classList.toggle('invisible', !deck.flipped);
    } else if (deck.flipped && ['1', '2', '3', '4'].includes(e.key)) grade(['again', 'hard', 'good', 'easy'][Number(e.key) - 1]);
  }
  if (tab === 'quiz' && !quiz.result && /^[1-6a-fA-F]$/.test(e.key)) {
    const i = /\d/.test(e.key) ? Number(e.key) - 1 : 'abcdef'.indexOf(e.key.toLowerCase());
    if (i < lesson.quiz[quiz.index].options.length) choose(i);
  }
});

document.addEventListener('click', (e) => {
  document.querySelectorAll('details[data-menu][open]').forEach((m) => { if (!m.contains(e.target)) m.open = false; });
});

try {
  if (!lessonId) throw new Error('No lesson was chosen. Open one from the Library.');
  await startShell('library');
  lesson = (await api(`/lessons/${lessonId}`)).lesson;
  setAssistantContext({ lesson: { id: lesson.id, title: lesson.title }, course: lesson.course ? { id: lesson.course.id, name: lesson.course.name } : null });
  jobs.seenResult({ lessonId: lesson.id });
  await render();
  if (tab === 'notes' && saved && scrollToSpot($('#notes'), saved)) resumeChip(saved);
  readBar(tab === 'notes' ? null : 0);
} catch (err) {
  if (err?.status !== 401) fail(err);
}
