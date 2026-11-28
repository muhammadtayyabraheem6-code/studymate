import { api } from '../api.js';
import { studyTopic, topicJob, withTimer } from '../actions.js';
import { setAssistantContext } from '../assistant.js';
import { mountChat } from '../chat.js';
import * as jobs from '../jobs.js';
import { markOpen, openSections, settleLines, topicLine } from '../lines.js';
import { fail, refreshShell, reveal, startShell } from '../shell.js';
import { $, COLORS, backLink, badge, colorOf, confirmBox, emptyState, esc, icon, idParam, lower, modal, pageTop, plural, toast } from '../ui.js';

const page = $('#page');
const courseId = idParam();
let course = null;
let draft = null; // the outline while it is being edited
let opened = false; // the sections open once as they scroll in; later redraws show them at once

/* ---------------- reading view ---------------- */

// A topic's state as a small box in the course colour: a tick when finished, half when started.
function dot(status) {
  if (status === 'done') return `<span class="pg-box ok">${icon('check', 'size-3.5')}</span>`;
  return `<span class="pg-box ${status === 'started' ? 'half' : ''}"></span>`;
}

function topicRow(t, col) {
  // A lesson made from the topic shares its title, so show its progress instead of repeating the name.
  const lessons = t.lessons.map((l) => `<a class="text-haze hover:text-snow hover:underline underline-offset-2" href="lesson.html?id=${l.id}">${l.title === t.title ? 'lesson' : esc(l.title)}</a> <span class="tnum">${l.steps_done === 3 ? 'all 3 steps done' : `${l.steps_done} of 3 steps`}</span>`).join('<span> / </span>');
  const status = { done: 'done', started: 'started', todo: 'not started' }[t.status];
  const job = t.lessons.length ? null : topicJob(t.id);
  if (job?.status === 'working') {
    return `
    <li id="topic-${t.id}" class="flex scroll-mt-24 items-center gap-4 py-3.5 max-sm:gap-3">
      <span class="pg-box busy" title="Notes being made"><span class="spinner size-3 text-accent"></span></span>
      <div class="min-w-0 flex-1">
        <p class="text-[16px] leading-6 font-medium">${esc(t.title)}</p>
        <p class="pg-label mt-0.5 text-accent!">being made, <span class="tnum" data-job-clock="${job.id}"></span> / you can leave this page</p>
      </div>
      <button type="button" class="btn-quiet btn-xs" data-stop-job="${job.id}">${icon('stop', 'size-4')}Stop</button>
    </li>`;
  }
  const failedJob = job?.status === 'failed' && job.error !== 'Stopped.' ? job : null;
  return `
    <li id="topic-${t.id}" class="flex scroll-mt-24 items-center gap-4 py-3.5 max-sm:gap-3">
      <span title="Topic ${status}" style="--c:${col}">${dot(t.status)}</span>
      <div class="min-w-0 flex-1">
        <p class="text-[16px] leading-6 font-medium">${esc(t.title)}</p>
        <p class="pg-label mt-0.5 truncate ${failedJob ? 'text-coral!' : ''}" ${failedJob ? `title="${esc(failedJob.error)}"` : ''}>${t.lessons.length ? lessons : failedJob ? `could not be made: ${esc(failedJob.error)}` : 'no lesson yet'}</p>
      </div>
      <a class="btn-quiet btn-xs max-md:hidden" href="studio.html?topic_id=${t.id}" title="Add a lecture, file or link for this topic">${icon('plus', 'size-4')}Material</a>
      ${t.lessons.length
        ? `<a class="btn-ghost btn-xs" href="lesson.html?id=${t.lessons[0].id}">Open</a>`
        : `<button type="button" class="btn-ghost btn-xs" data-study="${t.id}" ${failedJob ? `data-retry-job="${failedJob.id}"` : ''}>${failedJob ? 'Try again' : 'Study<span class="max-sm:hidden"> this topic</span>'}</button>`}
    </li>`;
}

const outlineJob = () => jobs.find((j) => j.kind === 'outline' && j.course_id === course.id && j.status === 'working');

function outlineJobPanel(job, rebuilding) {
  return `
    <div class="glass pg-sec flex items-start gap-4">
      <span class="spinner mt-1 size-5 text-accent"></span>
      <div class="min-w-0 flex-1">
        <p class="text-[17px] font-semibold">${rebuilding ? 'Rebuilding the outline' : 'Writing the outline'} <span class="tnum ml-1 font-normal text-haze" data-job-clock="${job.id}"></span></p>
        <p class="mt-1 max-w-[62ch] text-[14px] leading-6 text-haze">StudyMate is laying out units and lecture-sized topics for ${esc(course.name)}. It usually takes a minute or two. You can leave this page; ${rebuilding ? 'the new outline replaces this one' : 'the outline appears here'} by itself when it is ready.</p>
        <button type="button" class="btn-quiet btn-xs mt-3 -ml-2" data-stop-job="${job.id}">${icon('stop', 'size-4')}Stop</button>
      </div>
    </div>`;
}

function outlineView() {
  const col = colorOf(course).hex;
  const building = outlineJob();
  if (!course.units.length && building) return outlineJobPanel(building, false);
  if (!course.units.length) {
    return emptyState({
      title: 'This course has no topics yet.',
      text: 'Topics are what lessons get filed into, and what the line on your map is made of. Let StudyMate draft them, paste your teacher’s outline, or type them yourself.',
      action: `<div class="mt-1 flex flex-wrap gap-2">
        <button type="button" class="btn-light btn-sm" data-rebuild="ai">Write an outline for me</button>
        <button type="button" class="btn-ghost btn-sm" data-rebuild="syllabus">Paste the syllabus</button>
        <button type="button" class="btn-ghost btn-sm" data-edit>Add topics myself</button></div>`,
    });
  }
  const units = course.units.map((u, i) => {
    const covered = u.topics.filter((t) => t.status !== 'todo').length;
    return `
      <section class="glass pg-sec hm-opn" aria-labelledby="unit-${i}">
        <p class="pg-label tnum">unit ${i + 1} / ${covered} of ${u.topics.length} covered</p>
        <h2 id="unit-${i}" class="pg-h2 mt-1.5">${esc(u.title)}</h2>
        <ol class="pg-rows mt-3 flex flex-col">${u.topics.map((t) => topicRow(t, col)).join('')}</ol>
      </section>`;
  }).join('');
  const options = course.units.map((u, i) => `<optgroup label="Unit ${i + 1}: ${esc(u.title)}">${u.topics.map((t) => `<option value="${t.id}">${esc(t.title)}</option>`).join('')}</optgroup>`).join('');
  const loose = course.unsorted_lessons.length ? `
    <section class="glass pg-sec hm-opn">
      <h2 class="pg-h2">Lessons not in the outline</h2>
      <p class="hint mt-1">They belong to this course, but no topic matched them. Pick a topic to put them on the map.</p>
      <ul class="mt-3 flex flex-col divide-y divide-mist/[0.06]">
        ${course.unsorted_lessons.map((l) => `
          <li class="flex flex-wrap items-center gap-3 py-2.5">
            <a class="min-w-0 flex-1 truncate text-[15px] hover:underline underline-offset-2" href="lesson.html?id=${l.id}">${esc(l.title)}</a>
            <label class="sr-only" for="move-${l.id}">Move ${esc(l.title)} to a topic</label>
            <select id="move-${l.id}" data-move="${l.id}" class="field h-9 min-h-0 w-[min(260px,100%)] py-0 text-[14px]"><option value="">Move to a topic…</option>${options}</select>
          </li>`).join('')}
      </ul>
    </section>` : '';
  return (building ? outlineJobPanel(building, true) : '') + units + loose;
}

const SOURCE_LOWER = { ai: 'outline written by StudyMate', syllabus: "outline from your teacher's syllabus", manual: 'outline edited by you', empty: 'no outline yet' };
const flatTopics = () => course.units.flatMap((u) => u.topics);

function header() {
  const pct = course.topics_total ? Math.round((course.topics_covered / course.topics_total) * 100) : 0;
  const topics = flatTopics();
  const finished = topics.filter((t) => t.status === 'done').length;
  const facts = [
    course.code ? esc(lower(course.code)) : '',
    outlineJob() && !course.units.length ? 'outline being written' : esc(SOURCE_LOWER[course.outline_source] || ''),
  ].filter(Boolean).join(' / ');
  const actions = `
    ${course.units.length && !outlineJob() ? `<button type="button" class="btn-ghost btn-sm" data-edit>${icon('edit', 'size-4')}Edit outline</button>` : ''}
    <details class="relative" data-menu>
      <summary class="btn-ghost btn-sm list-none [&::-webkit-details-marker]:hidden">More</summary>
      <div class="glass absolute right-0 z-20 mt-2 flex w-56 flex-col rounded-[16px] p-1.5">
        <button type="button" class="btn-quiet btn-sm justify-start" data-rename>${icon('edit', 'size-4')}Rename and colour</button>
        ${outlineJob() ? '' : `<button type="button" class="btn-quiet btn-sm justify-start" data-rebuild="choose">${icon('refresh', 'size-4')}Rebuild the outline</button>`}
        <button type="button" class="btn-quiet btn-sm justify-start text-coral!" data-delete>${icon('trash', 'size-4')}Delete course</button>
      </div>
    </details>`;
  const stat = (n, label, side) => `
    <div class="hm-stat glass">
      <div><b class="tnum" data-count="${n}">${n}</b><span class="hm-mono">${label}</span></div>
      <span class="hm-side">${side}</span>
    </div>`;
  return `
    <div class="flex flex-col gap-[22px]">
      ${pageTop({
        back: backLink('courses.html', 'courses'),
        kicker: `${badge(course, 'mr-2 h-5 min-w-[34px] text-[11px] align-[1px]')}${facts}`,
        title: esc(course.name),
        long: course.name.length > 28,
        actions,
      })}
      ${course.units.length ? `
      <div class="hm-stats hm-opn">
        ${stat(course.topics_covered, `topics covered of ${course.topics_total}`, `this course<br><em>${pct}%</em>`)}
        ${stat(course.lessons, course.lessons === 1 ? 'lesson made' : 'lessons made', `finished<br><em>${finished} ${finished === 1 ? 'topic' : 'topics'}</em>`)}
        ${stat(course.cards_due, course.cards_due === 1 ? 'card due now' : 'cards due now', course.cards_due ? `<a class="hover:text-snow" href="review.html?course_id=${course.id}">review<br><em>them now</em></a>` : 'all caught<br><em>up</em>')}
      </div>
      <section class="pg-strip glass hm-opn" style="--c:${colorOf(course).hex}" aria-label="The course as a line of topics">
        <div class="mb-4 flex flex-wrap items-baseline justify-between gap-2"><span class="hm-mono">one dot per topic, in teaching order</span><span class="hm-mono">next topic pulses</span></div>
        ${topicLine(topics, { name: course.name, covered: course.topics_covered })}
      </section>` : ''}
    </div>`;
}

function update() {
  $('#head').innerHTML = header();
  $('#outline').innerHTML = draft ? editorView() : outlineView();
  document.title = `${course.name} · StudyMate`;
  if (opened) markOpen(page);
  else { openSections(page); opened = true; }
  settleLines(page);
  jobs.startClocks();
  jobSig = jobSignature();
}

/* ---------------- background work for this course ---------------- */

// Redraw when a job for this course starts, stops or finishes; not on every poll.
let jobSig = '';
const jobSignature = () => jobs.all().filter((j) => j.course_id === course?.id).map((j) => `${j.id}:${j.status}`).join(',');
jobs.onChange(() => {
  if (!course || !$('#outline') || jobSignature() === jobSig) return;
  if (draft) { jobSig = jobSignature(); return; }
  update();
});

// Finished work changes the course: fetch it again and redraw.
let reloading = 0;
jobs.onFinish((job) => {
  if (!course || job.course_id !== course.id) return;
  clearTimeout(reloading);
  reloading = setTimeout(async () => {
    try {
      course = (await api(`/courses/${course.id}`)).course;
      if (!draft) update();
      if (job.kind === 'outline' && job.status === 'done') jobs.seenResult({ courseId: course.id });
    } catch { /* the next visit shows it */ }
  }, 150);
});

function followOutline(job) {
  jobs.watch(job.id, (done) => {
    if (done.status === 'done') toast('The outline is ready.', 'success');
    else if (done.error !== 'Stopped.') toast(`The outline could not be made. ${done.error || ''}`.trim(), 'error', 9000);
  });
}

function render() {
  page.innerHTML = `
    <div id="head"></div>
    <div class="mt-[22px] grid grid-cols-[minmax(0,1fr)] items-start gap-[22px] xl:grid-cols-[minmax(0,1fr)_400px]">
      <div id="outline" class="flex min-w-0 flex-col gap-[22px]"></div>
      <aside id="chat" class="glass flex h-[640px] flex-col rounded-[22px] p-5 max-sm:h-[560px] max-sm:p-4 xl:sticky xl:top-6 xl:h-[calc(100dvh-48px)]"></aside>
    </div>`;
  update();
  mountChat($('#chat'), {
    scope: { course_id: course.id },
    title: 'Ask this course',
    intro: course.lessons
      ? `Answers come from all ${plural(course.lessons, 'lesson')} in ${esc(course.name)}, and name the lessons they used.`
      : 'This course has no lessons yet, so answers come from general knowledge.',
    suggestions: [
      'Summarise what I have covered so far.',
      'How do the topics I studied connect to each other?',
      'Ask me three exam-style questions from my lessons.',
      'Is course ka ab tak ka khulasa Roman Urdu mein do.',
    ],
    placeholder: 'Ask about this course…',
  });
}

/* ---------------- outline editor ---------------- */

function editorView() {
  const btn = (attr, ic, label, extra = '') => `<button type="button" class="btn-quiet btn-xs size-8 flex-none p-0 ${extra}" ${attr} aria-label="${label}" title="${label}">${icon(ic, 'size-4')}</button>`;
  return `
    <div class="glass pg-sec">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="pg-h2">Edit outline</h2>
        <div class="flex gap-2"><button type="button" class="btn-ghost btn-sm" data-cancel>Cancel</button><button type="button" class="btn-light btn-sm" data-save>Save outline</button></div>
      </div>
      <p class="hint mt-1">Rename, reorder, add or remove units and topics. Lessons stay with their topics. If you remove a topic, its lessons move to “Lessons not in the outline”.</p>
      ${draft.map((u, ui) => `
        <div class="mt-5 rounded-[16px] border border-mist/10 p-4 max-sm:p-3">
          <div class="flex items-center gap-2">
            <span class="tnum w-12 flex-none text-[13px] font-semibold text-dim max-sm:w-auto">Unit ${ui + 1}</span>
            <label class="sr-only" for="u-${ui}">Unit ${ui + 1} title</label>
            <input id="u-${ui}" data-unit="${ui}" class="field h-10 min-h-0 flex-1 py-0 font-semibold" maxlength="160" value="${esc(u.title)}">
            ${btn(`data-unit-move="${ui}:-1"`, 'up', 'Move unit up', ui === 0 ? 'invisible' : '')}
            ${btn(`data-unit-move="${ui}:1"`, 'down', 'Move unit down', ui === draft.length - 1 ? 'invisible' : '')}
            ${btn(`data-unit-del="${ui}"`, 'trash', 'Delete unit')}
          </div>
          <ol class="mt-3 flex flex-col gap-2 pl-14 max-sm:pl-0">
            ${u.topics.map((t, ti) => `
              <li class="flex items-center gap-2">
                <label class="sr-only" for="t-${ui}-${ti}">Topic ${ti + 1}</label>
                <input id="t-${ui}-${ti}" data-topic="${ui}:${ti}" class="field h-10 min-h-0 flex-1 py-0" maxlength="200" value="${esc(t.title)}">
                ${t.lessons ? `<span class="tnum flex-none text-[12px] text-dim max-sm:hidden" title="Lessons filed under this topic">${plural(t.lessons, 'lesson')}</span>` : ''}
                ${btn(`data-topic-move="${ui}:${ti}:-1"`, 'up', 'Move topic up', ui === 0 && ti === 0 ? 'invisible' : '')}
                ${btn(`data-topic-move="${ui}:${ti}:1"`, 'down', 'Move topic down', ui === draft.length - 1 && ti === u.topics.length - 1 ? 'invisible' : '')}
                ${btn(`data-topic-del="${ui}:${ti}"`, 'x', 'Remove topic')}
              </li>`).join('')}
          </ol>
          <button type="button" class="btn-quiet btn-xs mt-2 ml-14 max-sm:ml-0" data-add-topic="${ui}">${icon('plus', 'size-4')}Add topic</button>
        </div>`).join('')}
      <button type="button" class="btn-ghost btn-sm mt-4" data-add-unit>${icon('plus', 'size-4')}Add unit</button>
    </div>`;
}

function redrawEditor(focusId) {
  $('#outline').innerHTML = editorView();
  if (focusId) document.getElementById(focusId)?.focus();
}

function startEditing() {
  draft = course.units.map((u) => ({ id: u.id, title: u.title, topics: u.topics.map((t) => ({ id: t.id, title: t.title, lessons: t.lessons.length })) }));
  if (!draft.length) draft.push({ id: null, title: 'Unit 1', topics: [{ id: null, title: '', lessons: 0 }] });
  redrawEditor(draft[0].topics.length ? 't-0-0' : 'u-0');
  $('#outline').scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function moveTopic(ui, ti, dir) {
  const unit = draft[ui];
  const [topic] = unit.topics.splice(ti, 1);
  let nu = ui;
  let nt = ti + dir;
  if (nt < 0) { nu = ui - 1; nt = draft[nu].topics.length; } // off the top: end of the previous unit
  else if (nt > unit.topics.length) { nu = ui + 1; nt = 0; } // off the bottom: start of the next unit
  draft[nu].topics.splice(nt, 0, topic);
  redrawEditor(`t-${nu}-${nt}`);
}

async function saveOutline(button) {
  const units = draft.map((u) => ({ ...u, title: u.title.trim(), topics: u.topics.map((t) => ({ ...t, title: t.title.trim() })).filter((t) => t.title || t.id) }));
  if (units.some((u) => !u.title) || units.some((u) => u.topics.some((t) => !t.title))) {
    toast('Every unit and topic needs a title. Remove the empty ones or fill them in.', 'error');
    return;
  }
  const body = { units: units.map((u) => ({ id: u.id ?? undefined, title: u.title, topics: u.topics.map((t) => ({ id: t.id ?? undefined, title: t.title })) })) };
  try {
    await withTimer(button, 'Saving', async () => {
      course = (await api(`/courses/${course.id}/outline`, { method: 'PUT', body })).course;
    });
    draft = null;
    update();
    refreshShell();
    toast('Outline saved.', 'success');
  } catch (err) {
    toast(err.message, 'error', 7000);
  }
}

/* ---------------- dialogs ---------------- */

function renameDialog() {
  const d = modal({
    title: 'Rename and colour',
    body: `
      <form class="flex flex-col gap-4">
        <div><label class="label" for="r-name">Course name</label><input id="r-name" class="field" maxlength="120" value="${esc(course.name)}" required></div>
        <div><label class="label" for="r-code">Code <span class="font-normal text-dim">(optional)</span></label><input id="r-code" class="field" maxlength="24" value="${esc(course.code || '')}"></div>
        <fieldset><legend class="label">Line colour</legend><div class="flex flex-wrap gap-2.5">
          ${Object.entries(COLORS).map(([name, c]) => `
            <label class="cursor-pointer" title="${name}"><input type="radio" name="color" value="${name}" class="peer sr-only" ${name === course.color ? 'checked' : ''}>
              <span class="swatch" style="--c:${c.hex}"></span><span class="sr-only">${name}</span></label>`).join('')}
        </div></fieldset>
        <div class="flex justify-end gap-2"><button type="button" class="btn-ghost btn-sm" data-cancel>Cancel</button><button class="btn-light btn-sm" data-ok>Save</button></div>
      </form>`,
  });
  $('[data-cancel]', d).onclick = () => d.close();
  $('form', d).addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#r-name', d).value.trim();
    if (!name) return toast('Give the course a name.', 'error');
    try {
      course = (await api(`/courses/${course.id}`, { method: 'PATCH', body: { name, code: $('#r-code', d).value.trim(), color: $('input[name=color]:checked', d).value } })).course;
      d.close();
      update();
      refreshShell();
    } catch (err) { toast(err.message, 'error'); }
  });
}

function rebuildDialog(mode) {
  const d = modal({
    title: course.units.length ? 'Rebuild the outline' : 'Write the outline',
    body: `
      <form class="flex flex-col gap-4">
        <div class="flex flex-col gap-2">
          <label class="opt-card">
            <input type="radio" name="how" value="ai" ${mode !== 'syllabus' ? 'checked' : ''}>
            <span><span class="block text-[15px] font-semibold">From the course name</span><span class="block text-[13px] text-haze">StudyMate drafts units and topics for ${esc(course.name)}.</span></span></label>
          <label class="opt-card">
            <input type="radio" name="how" value="syllabus" ${mode === 'syllabus' ? 'checked' : ''}>
            <span><span class="block text-[15px] font-semibold">From my teacher's outline</span><span class="block text-[13px] text-haze">Paste it below; the topics follow it in order.</span></span></label>
        </div>
        <div data-syl class="${mode === 'syllabus' ? '' : 'hidden'}"><label class="label" for="rb-syl">Course outline or syllabus</label><textarea id="rb-syl" class="field min-h-[160px]" maxlength="100000"></textarea></div>
        ${course.units.length ? '<p class="rounded-[12px] border border-amber/35 bg-amber/[0.06] px-4 py-3 text-[14px] leading-5">This replaces the current topics. Your lessons are kept: a lesson stays on its topic when the new outline has a topic with the same title, otherwise it moves to “Lessons not in the outline”.</p>' : ''}
        <p data-error role="alert" class="hidden text-[14px] text-coral"></p>
        <div class="flex justify-end gap-2"><button type="button" class="btn-ghost btn-sm" data-cancel>Cancel</button><button class="btn-light btn-sm" data-ok>${course.units.length ? 'Rebuild' : 'Write it'}</button></div>
      </form>`,
  });
  const how = () => $('input[name=how]:checked', d).value;
  $('form', d).addEventListener('change', () => $('[data-syl]', d).classList.toggle('hidden', how() !== 'syllabus'));
  $('[data-cancel]', d).onclick = () => d.close();
  $('form', d).addEventListener('submit', async (e) => {
    e.preventDefault();
    const syllabus = $('#rb-syl', d).value.trim();
    const error = $('[data-error]', d);
    if (how() === 'syllabus' && syllabus.length < 20) { error.textContent = 'Paste the outline first.'; error.classList.remove('hidden'); return; }
    try {
      const res = await withTimer($('[data-ok]', d), 'Starting', () =>
        api(`/courses/${course.id}/outline`, { method: 'POST', body: { ...(how() === 'syllabus' ? { syllabus } : {}), background: true } }));
      d.close();
      if (res.job) {
        followOutline(jobs.track(res.job));
      } else {
        course = res.course;
        update();
        refreshShell();
        toast('The outline is ready.', 'success');
      }
    } catch (err) { error.textContent = err.message; error.classList.remove('hidden'); }
  });
}

async function deleteDialog() {
  const d = modal({
    title: `Delete ${course.name}?`,
    body: `
      <p class="text-[15px] leading-6 text-haze">The course, its outline and its chat are removed.</p>
      ${course.lessons ? `<label class="opt-card mt-4 items-start">
        <input type="checkbox" data-also>
        <span class="text-[14px] leading-5">Also delete its ${plural(course.lessons, 'lesson')}, with their notes, flashcards and quiz results. If you leave this off, they move to the library as unfiled lessons.</span></label>` : ''}
      <div class="mt-6 flex justify-end gap-2"><button type="button" class="btn-ghost btn-sm" data-cancel>Cancel</button><button type="button" class="btn-danger btn-sm" data-ok>Delete course</button></div>`,
  });
  $('[data-cancel]', d).onclick = () => d.close();
  $('[data-ok]', d).onclick = async () => {
    const also = $('[data-also]', d)?.checked ? 'true' : 'false';
    try {
      await api(`/courses/${course.id}?delete_lessons=${also}`, { method: 'DELETE' });
      location.href = 'courses.html';
    } catch (err) { toast(err.message, 'error'); }
  };
}

/* ---------------- events ---------------- */

page.addEventListener('click', async (e) => {
  const t = e.target.closest('button, summary');
  if (!t) return;
  const d = t.dataset;
  if (t.closest('[data-menu]') && t.tagName === 'BUTTON') t.closest('details').open = false;
  if (d.study) {
    if (d.retryJob) jobs.dismiss(Number(d.retryJob));
    return studyTopic(t, Number(d.study));
  }
  if (d.stopJob) {
    try { await jobs.stop(Number(d.stopJob)); toast('Stopped.', 'info'); } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if ('edit' in d) return startEditing();
  if ('rename' in d) return renameDialog();
  if ('delete' in d) return deleteDialog();
  if (d.rebuild) return rebuildDialog(d.rebuild === 'syllabus' ? 'syllabus' : 'ai');
  if (!draft) return;
  if ('cancel' in d) { draft = null; $('#outline').innerHTML = outlineView(); return; }
  if ('save' in d) return saveOutline(t);
  if ('addUnit' in d) { draft.push({ id: null, title: `Unit ${draft.length + 1}`, topics: [{ id: null, title: '', lessons: 0 }] }); return redrawEditor(`t-${draft.length - 1}-0`); }
  if (d.addTopic) { const ui = Number(d.addTopic); draft[ui].topics.push({ id: null, title: '', lessons: 0 }); return redrawEditor(`t-${ui}-${draft[ui].topics.length - 1}`); }
  if (d.unitMove) { const [ui, dir] = d.unitMove.split(':').map(Number); const [u] = draft.splice(ui, 1); draft.splice(ui + dir, 0, u); return redrawEditor(`u-${ui + dir}`); }
  if (d.topicMove) { const [ui, ti, dir] = d.topicMove.split(':').map(Number); return moveTopic(ui, ti, dir); }
  if (d.topicDel) { const [ui, ti] = d.topicDel.split(':').map(Number); draft[ui].topics.splice(ti, 1); return redrawEditor(); }
  if (d.unitDel) {
    const ui = Number(d.unitDel);
    const u = draft[ui];
    if (u.topics.length && !(await confirmBox({ title: `Delete unit ${ui + 1}?`, message: `${esc(u.title || 'This unit')} and its ${plural(u.topics.length, 'topic')} will be removed when you save. Lessons are kept.`, confirm: 'Delete unit' }))) return;
    draft.splice(ui, 1);
    return redrawEditor();
  }
});

page.addEventListener('input', (e) => {
  if (!draft) return;
  const { unit, topic } = e.target.dataset;
  if (unit !== undefined) draft[Number(unit)].title = e.target.value;
  if (topic !== undefined) { const [ui, ti] = topic.split(':').map(Number); draft[ui].topics[ti].title = e.target.value; }
});

page.addEventListener('keydown', (e) => {
  // Enter in a topic field adds the next topic, like a list in a notes app.
  if (!draft || e.key !== 'Enter' || e.target.dataset.topic === undefined) return;
  e.preventDefault();
  const [ui, ti] = e.target.dataset.topic.split(':').map(Number);
  draft[ui].topics.splice(ti + 1, 0, { id: null, title: '', lessons: 0 });
  redrawEditor(`t-${ui}-${ti + 1}`);
});

page.addEventListener('change', async (e) => {
  const select = e.target.closest('[data-move]');
  if (!select || !select.value) return;
  try {
    await api(`/lessons/${select.dataset.move}`, { method: 'PATCH', body: { topic_id: Number(select.value) } });
    course = (await api(`/courses/${course.id}`)).course;
    update();
    refreshShell();
  } catch (err) { toast(err.message, 'error'); }
});

document.addEventListener('click', (e) => {
  document.querySelectorAll('details[data-menu][open]').forEach((m) => { if (!m.contains(e.target)) m.open = false; });
});

try {
  if (!courseId) throw new Error('No course was chosen. Open one from the Courses page.');
  await startShell('courses', { courseId });
  course = (await api(`/courses/${courseId}`)).course;
  setAssistantContext({ course: { id: course.id, name: course.name } });
  // An outline still being written (a new course, or a rebuild): follow it here.
  if (course.outline_job?.status === 'working') followOutline(jobs.track(course.outline_job));
  else jobs.seenResult({ courseId: course.id });
  render();
  reveal();
  // A link to one topic (from the map) scrolls to it and lights it up for a moment.
  const target = location.hash && document.getElementById(location.hash.slice(1));
  if (target) {
    target.scrollIntoView({ block: 'center' });
    target.classList.add('flash');
    setTimeout(() => target.classList.remove('flash'), 2400);
  }
} catch (err) {
  if (err?.status !== 401) fail(err);
}
