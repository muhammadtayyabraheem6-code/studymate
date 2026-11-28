// Home: the topic you study next as a knot of light in the band on top (one bundle of fibres per
// course), your semester as one line per course, what is waiting today, where you stopped reading,
// and the week as one thread with a broken piece for a missed day.
import { api } from '../api.js';
import { studyTopic, topicJob, withTimer } from '../actions.js';
import { mountFibres } from '../fibres.js';
import { openSections, settleLines, topicLine } from '../lines.js';
import * as jobs from '../jobs.js';
import { reduced } from '../motion.js';
import { readPercent, readingOf } from '../read.js';
import { fail, refreshShell, startShell } from '../shell.js';
import { $, colorOf, esc, greeting, icon, initials, nextStep, plural, toast } from '../ui.js';

const page = $('#page');
let data = null;
let fx = null; // the fibres in the band on top
let fxKey = '';

/* ---------------- the band on top ---------------- */

const lower = (s) => String(s || '').toLowerCase();

/** Which course carries today's knot, and what the band says. */
function heroOf(d) {
  const n = d.next_up;
  if (n) {
    const course = d.courses.find((c) => c.id === n.course.id);
    const at = course ? course.topics.findIndex((t) => t.id === n.topic.id) : -1;
    const job = topicJob(n.topic.id);
    const making = job?.status === 'working';
    const ready = job?.status === 'done';
    const total = course?.topics.length || n.topics_total;
    const place = at >= 0 ? `Topic ${at + 1} of ${total} in ${n.course.name}` : `Next in ${n.course.name}`;
    let acts;
    if (ready) {
      acts = `<a class="btn-light" href="${jobs.hrefOf(job)}" data-job-open="${job.id}">Open the notes</a>`;
    } else if (making) {
      acts = `<span class="btn-light hm-making" role="status">${'<span class="spinner size-4"></span>'}Making notes</span>
        <a class="btn-ghost" href="course.html?id=${n.course.id}#topic-${n.topic.id}">Follow it</a>`;
    } else {
      acts = `<button type="button" class="btn-light" data-study="${n.topic.id}">Start topic ${at >= 0 ? at + 1 : ''}</button>
        <a class="btn-ghost" href="studio.html?topic_id=${n.topic.id}" title="Upload or record the lecture for this topic">I have the lecture</a>`;
    }
    return {
      courseId: n.course.id,
      making,
      chip: `up next / ${lower(n.course.name)}`,
      title: n.topic.title,
      sub: n.topic.unit,
      text: making ? `${place}.` : ready ? `${place}.` : `${place}, the course you are furthest behind in.`,
      more: making
        ? 'The notes, flashcards and a short quiz are being made. Carry on with something else; a message tells you when they are ready.'
        : ready ? 'Your notes, flashcards and quiz are ready.' : 'Starting makes the notes, flashcards and a short quiz in the background, so you can keep studying.',
      status: making ? `<p class="hm-status"><span class="hm-dot"></span>making your notes / <span class="tnum" data-job-clock="${job.id}"></span></p>` : '',
      acts,
    };
  }
  const empty = d.courses.find((c) => !c.topics_total);
  if (empty) {
    const writing = jobs.find((j) => j.kind === 'outline' && j.course_id === empty.id && j.status === 'working');
    return {
      courseId: empty.id,
      making: !!writing,
      chip: `no topics yet / ${lower(empty.name)}`,
      title: writing ? `Writing the outline for ${empty.name}` : `Give ${empty.name} an outline`,
      sub: writing ? 'one lecture-sized topic at a time' : 'so it can go on your map',
      text: writing ? 'It usually takes a minute or two. Its topics then appear as a line below.' : 'StudyMate can draft the topics, or follow your teacher’s course outline.',
      status: writing ? `<p class="hm-status"><span class="hm-dot"></span>writing the outline / <span class="tnum" data-job-clock="${writing.id}"></span></p>` : '',
      acts: `<a class="btn-light" href="course.html?id=${empty.id}">Open the course</a>`,
    };
  }
  const due = d.review.due_now;
  return {
    courseId: null,
    making: false,
    chip: 'every topic has a lesson',
    title: due ? `${plural(due, 'card')} to keep fresh` : 'Your whole map is covered.',
    sub: due ? 'each one comes back just before you would forget it' : 'reviews keep it in memory',
    text: due ? 'A few minutes of review now keeps the whole semester in your head.' : 'New cards come due over the next days. Add a lecture in the Studio to keep going.',
    status: '',
    acts: `<a class="btn-light" href="review.html">${due ? 'Start review' : 'See what is coming'}</a>
      <a class="btn-ghost" href="studio.html">Add a lecture</a>`,
  };
}

/** On a phone the fibres run between the words and the buttons: where that gap is, from 0 to 1. */
function bandOf(hero) {
  const box = hero.getBoundingClientRect();
  if (!box.height) return null;
  const words = [...hero.querySelectorAll('.hm-text, .hm-status')].pop();
  const acts = hero.querySelector('.hm-acts, .hm-quick');
  const top = words ? (words.getBoundingClientRect().bottom - box.top) / box.height : 0.5;
  const bottom = acts ? (acts.getBoundingClientRect().bottom - box.top) / box.height : 1;
  return { top: Math.min(0.85, Math.max(0.3, top + 0.03)), bottom: Math.min(1, Math.max(top + 0.2, bottom + 0.02)) };
}

/** The courses that get a bundle (at most 8), always including the one with today's knot. */
function bundlesOf(d, courseId) {
  const list = d.courses.slice(0, 8);
  const today = d.courses.find((c) => c.id === courseId);
  if (today && !list.includes(today)) list[list.length - 1] = today;
  return list;
}

function heroHTML(d) {
  const h = heroOf(d);
  const list = bundlesOf(d, h.courseId);
  const legend = list.map((c) => `<span style="--c:${colorOf(c).hex}"><i></i>${esc(initials(c.name))}${c.id === h.courseId ? ', today' : ''}</span>`).join('');
  return `
    <section class="hm-hero${h.making ? ' making' : ''}" id="hero" aria-labelledby="hero-h">
      <canvas id="fx" aria-hidden="true"></canvas>
      <div class="hm-knot" id="knot" aria-hidden="true" hidden><span>today</span></div>
      <div class="hm-hero-in" id="hero-in">${heroInner(h)}</div>
      ${list.length > 1 ? `<div class="hm-legend" aria-hidden="true">${legend}</div>` : ''}
    </section>`;
}

function heroInner(h) {
  return `
    <span class="hm-chip"><span class="hm-dot"></span><span class="truncate">${esc(h.chip)}</span></span>
    <h2 id="hero-h" class="${h.title.length > 44 ? 'hm-h-long' : h.title.length > 22 ? 'hm-h-mid' : ''}">${esc(h.title)}</h2>
    <p class="hm-sub">${esc(h.sub)}</p>
    <p class="hm-text">${esc(h.text)}${h.more ? ` <span class="hm-more">${esc(h.more)}</span>` : ''}</p>
    ${h.status}
    <div class="hm-acts">${h.acts}</div>`;
}

function onboardingHero() {
  return `
    <section class="hm-hero" id="hero" aria-labelledby="hero-h">
      <canvas id="fx" aria-hidden="true"></canvas>
      <div class="hm-knot" id="knot" aria-hidden="true" hidden><span>today</span></div>
      <div class="hm-hero-in">
        <span class="hm-chip"><span class="hm-dot"></span>start here</span>
        <h2 id="hero-h" class="hm-h-long">Add the courses you are taking this semester.</h2>
        <p class="hm-sub">each one becomes a line of topics</p>
        <p class="hm-text">StudyMate writes an outline of lecture-sized topics for each course. Have your teacher’s course outline? <a class="underline underline-offset-2 hover:text-snow" href="courses.html?new=1">Paste it instead</a>.</p>
        <form id="quick-course" class="hm-quick">
          <label class="sr-only" for="quick-name">Course name</label>
          <input id="quick-name" class="field" placeholder="e.g. Operating Systems" maxlength="120" required autocomplete="off">
          <button class="btn-light">Add course</button>
        </form>
      </div>
    </section>`;
}

/* ---------------- three numbers ---------------- */

function statsHTML(d) {
  const t = d.totals;
  const r = d.review;
  const u = d.user;
  const pct = t.topics_total ? Math.round((t.topics_covered / t.topics_total) * 100) : 0;
  const cardSide = r.due_now ? `about<br><em>${Math.max(1, Math.round(r.due_now * 0.4))} min</em>`
    : r.due_today ? `later today<br><em>${r.due_today}</em>` : r.total ? 'all caught<br><em>up</em>' : 'made with<br><em>every lesson</em>';
  const stat = (n, label, side, i) => `
    <div class="hm-stat glass hm-opn" style="--d:${i * 0.08}s">
      <div><b class="tnum" data-count="${n}">${n.toLocaleString('en')}</b><span class="hm-mono">${label}</span></div>
      <span class="hm-side">${side}</span>
    </div>`;
  return `<div class="hm-stats">
    ${stat(t.topics_covered, `topics covered of ${t.topics_total}`, `this semester<br><em>${pct}%</em>`, 0)}
    ${stat(r.due_now, r.due_now === 1 ? 'card due now' : 'cards due now', cardSide, 1)}
    ${stat(u.xp, `xp, level ${u.level}`, `to level ${u.level + 1}<br><em>${u.level_size - u.level_xp} xp</em>`, 2)}
  </div>`;
}

/* ---------------- the semester: one line per course ---------------- */

function lineHTML(c, d, ci) {
  const hex = colorOf(c).hex;
  const name = `<a class="hm-c-name" href="course.html?id=${c.id}"><span class="badge" style="--c:${hex}">${esc(initials(c.name))}</span><b>${esc(c.name)}</b></a>`;
  const topics = c.topics || [];
  if (!topics.length) {
    const writing = jobs.find((j) => j.kind === 'outline' && j.course_id === c.id && j.status === 'working');
    return `<li class="hm-course" style="--c:${hex}">${name}
      <p class="hm-c-empty">${writing ? '<span class="spinner size-3.5"></span>Its outline is being written' : `No topics yet. <a href="course.html?id=${c.id}">Give it an outline</a>`}</p>
      <div class="hm-c-num"><b>0</b></div></li>`;
  }
  const line = topicLine(topics, { name: c.name, covered: c.topics_covered, today: d.next_up?.course.id === c.id, delay: ci * 0.12 });
  return `<li class="hm-course" style="--c:${hex}">${name}${line}
    <div class="hm-c-num"><b class="tnum">${c.topics_covered}</b>/${topics.length}</div></li>`;
}

function semesterHTML(d) {
  return `
    <section class="hm-sem glass hm-opn" aria-labelledby="sem-h">
      <div class="hm-head">
        <h2 id="sem-h">Your semester, <span class="hm-it">one line per course.</span></h2>
        <a class="hm-mono hm-link" href="courses.html?new=1">add a course</a>
      </div>
      <p class="hm-mono hm-hint">every dot is a topic: lit when finished, half lit when started</p>
      <ol class="hm-courses">${d.courses.map((c, i) => lineHTML(c, d, i)).join('')}</ol>
    </section>`;
}

/* ---------------- today: a checklist ---------------- */

// Ticks and your own additions are kept in this browser, per account and per day. Things you added
// and did not tick move on to the next day; ticks start fresh every morning.
const dayKey = () => { const t = new Date(); return `${t.getFullYear()}-${t.getMonth() + 1}-${t.getDate()}`; };
const listKey = () => `studymate.today.${data?.user.id || 0}`;
function mine() {
  let v = null;
  try { v = JSON.parse(localStorage.getItem(listKey()) || 'null'); } catch { /* unreadable: start again */ }
  if (!v || !Array.isArray(v.mine)) v = { day: dayKey(), ticked: [], mine: [] };
  if (v.day !== dayKey()) v = { day: dayKey(), ticked: [], mine: v.mine.filter((m) => !v.ticked.includes(m.key)) };
  return v;
}
function keepMine(v) { try { localStorage.setItem(listKey(), JSON.stringify(v)); } catch { /* full or private mode */ } }

const TICK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

function todayList(d) {
  const v = mine();
  const items = [];
  const add = (it) => items.push({ tick: true, done: false, ...it });

  for (const j of jobs.all()) {
    const what = j.kind === 'outline' ? 'Outline for' : 'Notes for';
    const course = d.courses.find((c) => c.id === j.course_id);
    const where = course ? lower(course.name) : j.kind === 'outline' ? 'a new course' : 'the studio';
    if (j.status === 'working') {
      add({ key: `job-${j.id}`, tick: false, busy: true, title: `${what} ${esc(j.title)}`, sub: `${esc(where)} / being made, <span class="tnum" data-job-clock="${j.id}"></span>`,
        act: '<span class="hm-writing">writing<i></i><i></i><i></i></span>' });
    } else if (j.status === 'done') {
      add({ key: `job-${j.id}`, title: `${what} ${esc(j.title)} ${j.kind === 'outline' ? 'is' : 'are'} ready`, sub: `${esc(where)} / made in ${Math.max(1, Math.round(j.seconds / 60))} min`,
        act: `<a class="btn-ghost btn-xs" href="${jobs.hrefOf(j)}" data-job-open="${j.id}">Open</a>` });
    } else if (j.error !== 'Stopped.') {
      add({ key: `job-${j.id}`, tick: false, title: `${esc(j.title)} could not be made`, sub: esc(j.error || 'Something went wrong.'),
        act: `<button type="button" class="btn-ghost btn-xs" data-job-dismiss="${j.id}">Dismiss</button>` });
    }
  }

  const r = d.review;
  if (r.due_now) {
    add({ key: 'review', title: `Review ${plural(r.due_now, 'flashcard')}`, sub: `all courses / about ${Math.max(1, Math.round(r.due_now * 0.4))} min`,
      act: '<a class="btn-ghost btn-xs" href="review.html">Review</a>' });
  } else if (r.reviewed_today) {
    add({ key: 'reviewed', tick: false, done: true, title: `Reviewed ${plural(r.reviewed_today, 'card')}`, sub: r.due_today > r.due_now ? `${r.due_today - r.due_now} more come due later today` : 'nothing else is due today' });
  }

  const quiz = d.recent.find((l) => l.progress.notes && !l.progress.quiz && l.quiz_total);
  if (quiz) {
    add({ key: `quiz-${quiz.id}`, title: `Quiz on ${esc(quiz.title)}`, sub: `${esc(lower(quiz.course?.name || 'unfiled'))} / ${plural(quiz.quiz_total, 'question')}`,
      act: `<a class="btn-ghost btn-xs" href="lesson.html?id=${quiz.id}#quiz">Take quiz</a>` });
  }
  const cards = d.recent.find((l) => l.progress.notes && !l.progress.cards && l.cards_total && l.id !== quiz?.id);
  if (cards) {
    add({ key: `cards-${cards.id}`, title: `Cards for ${esc(cards.title)}`, sub: `${esc(lower(cards.course?.name || 'unfiled'))} / ${plural(cards.cards_total, 'card')}`,
      act: `<a class="btn-ghost btn-xs" href="lesson.html?id=${cards.id}#cards">Open</a>` });
  }

  for (const m of v.mine) {
    add({ key: m.key, own: true, title: esc(m.text), sub: 'added by you',
      act: `<button type="button" class="hm-remove" data-remove="${esc(m.key)}" aria-label="Remove ${esc(m.text)}" title="Remove">${icon('x', 'size-3.5')}</button>` });
  }
  for (const it of items) if (it.tick && v.ticked.includes(it.key)) it.done = true;
  // Busy work first, then what is left to do, then what is done.
  const rank = (it) => (it.busy ? 0 : it.done ? 2 : 1);
  return items.sort((a, b) => rank(a) - rank(b));
}

function itemHTML(it) {
  const box = it.busy
    ? '<span class="hm-box" aria-hidden="true"></span>'
    : it.tick
      ? `<button type="button" class="hm-box" data-tick="${esc(it.key)}" aria-pressed="${it.done}" aria-label="${it.done ? 'Mark as not done' : 'Mark as done'}: ${it.title.replace(/<[^>]+>/g, '')}">${TICK}</button>`
      : `<span class="hm-box" aria-hidden="true">${it.done ? TICK : ''}</span>`;
  return `<li class="hm-chk${it.done ? ' done' : ''}${it.busy ? ' busy' : ''}" data-key="${esc(it.key)}">
    ${box}<div class="hm-txt"><b>${it.title}</b><span class="hm-mono">${it.sub}</span></div>${it.act || ''}</li>`;
}

function checksHTML(d, list) {
  if (list.length) return list.map(itemHTML).join('');
  return `<li class="hm-chk hm-none"><span class="hm-box" aria-hidden="true"></span><div class="hm-txt"><b>Nothing is waiting.</b><span class="hm-mono">${d.next_up ? 'make the notes for the next topic, or add today’s lecture' : 'add today’s lecture in the studio to keep going'}</span></div></li>`;
}

function countText(list) {
  return `${plural(list.length, 'thing')}, ${list.filter((i) => i.done).length} done`;
}

function todayHTML(d) {
  const list = todayList(d);
  return `
    <section class="hm-today glass hm-opn" aria-labelledby="today-h">
      <div class="hm-head"><h2 id="today-h">Today</h2><span class="hm-mono" id="today-count">${countText(list)}</span></div>
      <ul class="hm-checks" id="checks">${checksHTML(d, list)}</ul>
      <div class="hm-addrow">
        <button class="hm-addbtn" id="addbtn" type="button"><span class="hm-plus" aria-hidden="true">${icon('plus', 'size-3')}</span>Add to today</button>
        <form class="hm-addf" id="addf" hidden><label for="addq" class="sr-only">Something else for today</label><input id="addq" class="field" placeholder="Read chapter 3 of the OS book" maxlength="140" autocomplete="off"><button class="btn-light btn-sm" type="submit">Add</button></form>
      </div>
    </section>`;
}

/* ---------------- where you stopped ---------------- */

// The lesson opened most recently whose notes are not read to the end, using what this browser saved.
function reading(d) {
  for (const l of d.recent) {
    const r = readingOf(l.id);
    if (r && (r.furthest || 0) < 0.97) return { lesson: l, r, pct: readPercent(l.id) };
  }
  return null;
}

function ring(pct, hex, label = `${pct}%`) {
  return `<div class="hm-ring" style="--c:${hex}"><svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15.9" fill="none" stroke="rgb(var(--tint) / .09)" stroke-width="3"/><circle class="hm-arc" cx="18" cy="18" r="15.9" fill="none" stroke="var(--c)" stroke-width="3" stroke-linecap="round" pathLength="100" style="--p:${Math.max(0, Math.min(100, pct))}"/></svg><b class="tnum">${label}</b></div>`;
}

function readHTML(d) {
  const card = (inner) => `<section class="hm-read glass hm-opn" style="--d:.1s" aria-labelledby="read-h">${inner}</section>`;
  const where = (l) => lower(l.course?.name || 'unfiled');
  const rd = reading(d);
  if (rd) {
    const { lesson: l, r, pct } = rd;
    return card(`${ring(pct, colorOf(l.course).hex)}
      <div><span class="hm-mono">keep reading / ${esc(where(l))}</span><h3 id="read-h">${esc(l.title)}</h3>
      <p>${r.section ? `You stopped at ${esc(r.section)}.` : 'You stopped partway through the notes.'}</p>
      <a class="btn-ghost btn-sm" href="lesson.html?id=${l.id}">Continue reading</a></div>`);
  }
  const res = d.resume;
  if (res) {
    const step = nextStep(res.progress);
    const tab = { notes: 'notes', flashcards: 'cards', quiz: 'quiz' }[step.next] || 'notes';
    const action = { notes: 'Read the notes', flashcards: 'Go through the cards', quiz: 'Take the quiz' }[step.next] || 'Open';
    return card(`${ring(Math.round((res.progress.done / 3) * 100), colorOf(res.course).hex, `${res.progress.done}/3`)}
      <div><span class="hm-mono">still open / ${esc(where(res))}</span><h3 id="read-h">${esc(res.title)}</h3>
      <p>${esc(step.text)}</p>
      <a class="btn-ghost btn-sm" href="lesson.html?id=${res.id}#${tab}">${action}</a></div>`);
  }
  if (!d.totals.lessons) {
    return card(`<div class="hm-ring hm-ring-ico">${icon('mic', 'size-7')}</div>
      <div><span class="hm-mono">your first lesson</span><h3 id="read-h">Turn today’s lecture into notes</h3>
      <p>Upload the slides or a PDF, paste a YouTube link, or record the class.</p>
      <a class="btn-ghost btn-sm" href="studio.html">Open the Studio</a></div>`);
  }
  return card(`${ring(100, 'var(--color-accent)', 'all')}
    <div><span class="hm-mono">all caught up</span><h3 id="read-h">Every lesson you started is finished.</h3>
    <p>Your library keeps them all, in English and Roman Urdu.</p>
    <a class="btn-ghost btn-sm" href="library.html">Open the Library</a></div>`);
}

/* ---------------- the week as one thread ---------------- */

function weekHTML(d) {
  const week = d.activity.week;
  const n = week.length;
  // 1 studied, 0 missed; today is 2 when studied and 3 while it is still open
  const days = week.map((w, i) => {
    const on = w.reviews + w.quizzes + w.lessons > 0;
    return i === n - 1 ? (on ? 2 : 3) : on ? 1 : 0;
  });
  const step = 700 / n;
  const mid = (i) => step * i + step / 2;
  let th = '';
  for (let i = 0; i < n - 1; i++) {
    const a = mid(i); const b = mid(i + 1); const sd = (0.3 + i * 0.16).toFixed(2);
    const x = days[i]; const y = days[i + 1];
    if (x && y && y !== 3) th += `<path class="seg" pathLength="1" style="--sd:${sd}s" d="M${a} 45Q${(a + b) / 2} ${i % 2 ? 30 : 60} ${b} 45"/>`;
    else if (x && y === 3) th += `<path class="wait" d="M${a} 45L${b} 45"/>`;
    else if (x && !y) th += `<path class="fray" style="--sd:${sd}s" d="M${a} 45q16 -3 26 8M${a} 45q14 5 22 15"/>`;
    else if (!x && y && y !== 3) th += `<path class="fray" style="--sd:${sd}s" d="M${b} 45q-16 -3 -26 8M${b} 45q-14 5 -22 15"/>`;
  }
  days.forEach((s, i) => {
    const cls = ['', '', 'today', 'open'][s] || '';
    th += `<circle class="knob ${s === 0 ? 'off' : cls}" style="--sd:${(0.25 + i * 0.16).toFixed(2)}s" cx="${mid(i)}" cy="45" r="${s >= 2 ? 13 : 9}"/>`;
  });
  const names = week.map((w, i) => (i === n - 1 ? 'today' : new Date(`${w.date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short' }).toLowerCase()));
  const said = week.map((w, i) => `${i === n - 1 ? 'today' : new Date(`${w.date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'long' })}: ${days[i] === 3 ? 'not yet' : days[i] ? 'studied' : 'missed'}`).join(', ');
  const sum = week.reduce((a, w) => ({ r: a.r + w.reviews, q: a.q + w.quizzes, l: a.l + w.lessons }), { r: 0, q: 0, l: 0 });
  const active = days.filter((s) => s === 1 || s === 2).length;
  const streak = d.activity.streak_days;
  return `
    <section class="hm-week glass hm-opn" style="--d:.2s" aria-labelledby="week-h">
      <div class="hm-head"><h2 id="week-h">This week</h2><span class="hm-mono">${active} of the last ${n} days</span></div>
      <div class="hm-big">${streak ? `<b class="tnum" data-count="${streak}">${streak}</b><span>day streak</span>` : '<span>No streak yet. A day counts when you review cards, take a quiz or make a lesson.</span>'}</div>
      <svg class="hm-thread" viewBox="0 0 700 90" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(said)}">${th}</svg>
      <div class="hm-days">${names.map((x) => `<span>${x}</span>`).join('')}</div>
      <p>${sum.r + sum.q + sum.l ? `${plural(sum.r, 'card')} reviewed, ${plural(sum.q, 'quiz', 'quizzes')} taken and ${plural(sum.l, 'lesson')} made.` : 'Nothing yet this week. Today is a good day to start.'}</p>
    </section>`;
}

/* ---------------- drawing ---------------- */

function topHTML(d) {
  const first = d.user.name.split(/\s+/)[0];
  const date = lower(new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }));
  const streak = d.activity.streak_days;
  return `
    <header class="hm-top">
      <div><p class="hm-mono">${date}${streak ? ` / ${streak}-day streak` : ''}</p><h1>${greeting()}, ${esc(first)}.</h1></div>
      <a class="btn-ghost btn-sm" href="studio.html">${icon('plus', 'size-4')}Add study material</a>
    </header>`;
}

function mountBand(d) {
  const hero = $('#hero');
  if (!hero) return;
  const h = d.courses.length ? heroOf(d) : { courseId: null, making: false };
  const list = d.courses.length ? bundlesOf(d, h.courseId) : [];
  const key = `${list.map((c) => `${c.id}:${c.color}`).join(',')}|${h.courseId}`;
  if (fx && key === fxKey && $('#fx') === fx.canvas) { fx.boost(h.making); return; }
  fx?.destroy();
  fxKey = key;
  fx = mountFibres(hero, $('#fx'), $('#knot'), {
    bundles: list.map((c) => ({ color: colorOf(c).hex })),
    today: list.findIndex((c) => c.id === h.courseId),
    band: () => bandOf(hero),
  });
  fx.canvas = $('#fx');
  fx.boost(h.making);
}

function render(d) {
  data = d;
  if (!d.courses.length) {
    page.innerHTML = `<div class="hm">${topHTML(d)}${onboardingHero()}</div>`;
  } else {
    page.innerHTML = `
      <div class="hm">
        ${topHTML(d)}
        ${heroHTML(d)}
        ${statsHTML(d)}
        ${semesterHTML(d)}
        <div class="hm-lower">
          ${todayHTML(d)}
          <div class="hm-col">${readHTML(d)}${weekHTML(d)}</div>
        </div>
      </div>`;
  }
  fx?.destroy(); fx = null; fxKey = '';
  mountBand(d);
  openSections(page);
  settleLines(page);
  jobs.startClocks();
  jobSig = signature();
}

/** Background work started or finished: the band and the Today list change, nothing else. */
function refreshLive() {
  if (!data || !data.courses.length) return;
  const inner = $('#hero-in');
  const h = heroOf(data);
  if (inner) inner.innerHTML = heroInner(h);
  $('#hero')?.classList.toggle('making', h.making);
  fx?.boost(h.making);
  fx?.relayout();
  const list = todayList(data);
  const ul = $('#checks');
  if (ul) ul.innerHTML = checksHTML(data, list);
  const count = $('#today-count');
  if (count) count.textContent = countText(list);
  jobs.startClocks();
}

let jobSig = '';
const signature = () => jobs.all().map((j) => `${j.id}:${j.status}`).join(',');
jobs.onChange(() => {
  if (!data || signature() === jobSig) return;
  jobSig = signature();
  refreshLive();
});
// When something finishes, the next topic and the counts move on.
jobs.onFinish(() => setTimeout(async () => { try { render(await refreshShell()); } catch { /* keep what is shown */ } }, 600));

/* ---------------- clicks ---------------- */

page.addEventListener('click', async (e) => {
  const study = e.target.closest('[data-study]');
  if (study) { await studyTopic(study, Number(study.dataset.study)); return; }

  const tick = e.target.closest('[data-tick]');
  if (tick) {
    const v = mine();
    const key = tick.dataset.tick;
    const on = !v.ticked.includes(key);
    v.ticked = on ? [...v.ticked, key] : v.ticked.filter((k) => k !== key);
    keepMine(v);
    const li = tick.closest('.hm-chk');
    li.classList.toggle('done', on);
    tick.setAttribute('aria-pressed', String(on));
    tick.setAttribute('aria-label', tick.getAttribute('aria-label').replace(/^Mark as (not )?done/, on ? 'Mark as not done' : 'Mark as done'));
    if (on && !reduced()) { li.classList.remove('flash'); void li.offsetWidth; li.classList.add('flash'); }
    $('#today-count').textContent = countText(todayList(data));
    return;
  }

  const remove = e.target.closest('[data-remove]');
  if (remove) {
    const v = mine();
    v.mine = v.mine.filter((m) => m.key !== remove.dataset.remove);
    v.ticked = v.ticked.filter((k) => k !== remove.dataset.remove);
    keepMine(v);
    refreshLive();
    $('#addbtn')?.focus();
    return;
  }

  if (e.target.closest('#addbtn')) {
    $('#addbtn').hidden = true;
    $('#addf').hidden = false;
    $('#addq').focus();
  }
});

page.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.target.id !== 'addq') return;
  $('#addf').hidden = true;
  $('#addq').value = '';
  $('#addbtn').hidden = false;
  $('#addbtn').focus();
});

page.addEventListener('submit', async (e) => {
  if (e.target.id === 'addf') {
    e.preventDefault();
    const text = $('#addq').value.trim();
    if (!text) return;
    const v = mine();
    const key = `mine-${Date.now().toString(36)}`;
    v.mine.push({ key, text });
    keepMine(v);
    refreshLive();
    $('#addf').hidden = true;
    $('#addq').value = '';
    $('#addbtn').hidden = false;
    page.querySelector(`.hm-chk[data-key="${key}"]`)?.classList.add('new');
    $('#addbtn').focus();
    return;
  }
  if (e.target.id !== 'quick-course') return;
  e.preventDefault();
  const name = $('#quick-name').value.trim();
  if (!name) return;
  const button = e.target.querySelector('button');
  try {
    const res = await withTimer(button, 'Adding', () => api('/courses', { method: 'POST', body: { name, background: true } }));
    if (res.course.outline_job) jobs.track(res.course.outline_job);
    toast(`${name} is added. Its outline is being written; it appears as a line on Home in a minute or two.`, 'success', 7000);
    render(await refreshShell());
  } catch (err) {
    toast(err.message, 'error', 7000);
  }
});

try {
  render(await startShell('home'));
} catch (err) {
  fail(err);
}
