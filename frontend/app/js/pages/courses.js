import { api, tzOffset } from '../api.js';
import { withTimer } from '../actions.js';
import * as jobs from '../jobs.js';
import { openSections, settleLines, topicLine } from '../lines.js';
import { fail, reveal, startShell } from '../shell.js';
import { $, badge, colorOf, emptyState, esc, icon, lower, modal, pageTop, params, plural } from '../ui.js';

// Courses: every course as one line of topics, the same lines as on Home, with what each holds.
const page = $('#page');
const SOURCE_TEXT = { ai: 'outline written by StudyMate', syllabus: "outline from your teacher's syllabus", manual: 'outline edited by you', empty: 'no outline yet' };

const building = (courseId) => jobs.find((j) => j.kind === 'outline' && j.course_id === courseId && j.status === 'working');

function courseRow(c, ci, nextCourseId) {
  const hex = colorOf(c).hex;
  const topics = c.topics || [];
  // Short enough for one line: where the outline came from shows on the course page itself.
  const facts = [
    c.code ? esc(lower(c.code)) : '',
    building(c.id) ? 'outline being written' : !topics.length ? SOURCE_TEXT.empty : '',
    plural(c.lessons, 'lesson'),
    c.cards_due ? `<a href="review.html?course_id=${c.id}">${c.cards_due} cards due</a>` : '',
  ].filter(Boolean).join(' / ');
  const line = topics.length
    ? topicLine(topics, { name: c.name, covered: c.topics_covered, today: c.id === nextCourseId, delay: ci * 0.12 })
    : `<p class="hm-c-empty">${building(c.id) ? '<span class="spinner size-3.5"></span>Its outline is being written' : `No topics yet. <a href="course.html?id=${c.id}">Give it an outline</a>`}</p>`;
  return `
    <li class="hm-course pg-course" style="--c:${hex}">
      <div class="min-w-0">
        <a class="hm-c-name" href="course.html?id=${c.id}">${badge(c)}<b>${esc(c.name)}</b></a>
        <p class="pg-label pg-kicker mt-2 truncate">${facts}</p>
      </div>
      ${line}
      <div class="hm-c-num"><b class="tnum">${c.topics_covered}</b>/${c.topics_total}</div>
    </li>`;
}

function render(d) {
  const courses = d.courses;
  const t = d.totals;
  const kicker = courses.length
    ? `${plural(courses.length, 'course')} this semester / ${t.topics_covered} of ${t.topics_total} topics covered`
    : 'your semester';
  page.innerHTML = `
    <div class="flex flex-col gap-[22px]">
      ${pageTop({
        kicker,
        title: 'Courses',
        actions: courses.length ? `<button type="button" class="btn-light" data-new>${icon('plus', 'size-4')}New course</button>` : '',
      })}
      ${courses.length ? `
      <section class="hm-sem glass hm-opn" aria-labelledby="c-h">
        <div class="hm-head">
          <h2 id="c-h" class="pg-h2">Every course, <span class="pg-it">one line of topics.</span></h2>
          <span class="hm-mono">lit when finished, half lit when started</span>
        </div>
        <ol class="hm-courses">${courses.map((c, i) => courseRow(c, i, d.next_up?.course.id)).join('')}</ol>
      </section>` : emptyState({
        title: 'No courses yet.',
        text: 'Add each course you are taking. StudyMate drafts its outline from the name, or follows your teacher’s outline if you paste it.',
        action: `<button type="button" class="btn-light btn-sm mt-1" data-new>${icon('plus', 'size-4')}Add your first course</button>`,
      })}
    </div>`;
  reveal();
  openSections(page);
  settleLines(page);
}

const load = () => api(`/home?tz_offset=${tzOffset()}`);

function newCourse() {
  const d = modal({
    title: 'New course',
    body: `
      <form class="flex flex-col gap-4" novalidate>
        <div class="grid grid-cols-[minmax(0,1fr)_150px] gap-3 max-sm:grid-cols-1">
          <div><label class="label" for="nc-name">Course name</label><input id="nc-name" class="field" maxlength="120" placeholder="e.g. Computer Networks" required autocomplete="off"></div>
          <div><label class="label" for="nc-code">Code <span class="font-normal text-dim">(optional)</span></label><input id="nc-code" class="field" maxlength="24" placeholder="CS-342" autocomplete="off"></div>
        </div>
        <fieldset>
          <legend class="label">Outline</legend>
          <div class="flex flex-col gap-2">
            ${[
              ['ai', 'Write one for me', 'StudyMate drafts 4 to 6 units of lecture-sized topics from the course name.'],
              ['syllabus', "Use my teacher's outline", 'Paste the course outline or syllabus. The topics follow it, in the same order.'],
              ['empty', 'Start empty', 'Add the topics yourself later.'],
            ].map(([v, t, s], i) => `
              <label class="opt-card">
                <input type="radio" name="mode" value="${v}" ${i === 0 ? 'checked' : ''}>
                <span><span class="block text-[15px] font-semibold">${t}</span><span class="block text-[13px] leading-5 text-haze">${s}</span></span>
              </label>`).join('')}
          </div>
        </fieldset>
        <div data-syllabus class="hidden">
          <label class="label" for="nc-syllabus">Course outline or syllabus</label>
          <textarea id="nc-syllabus" class="field min-h-[160px]" maxlength="100000" placeholder="Week 1: Introduction to networks&#10;Week 2: The OSI model&#10;…"></textarea>
          <p class="hint mt-1.5">Grading, books and contact details are ignored.</p>
        </div>
        <p data-error role="alert" class="hidden text-[14px] text-coral"></p>
        <div class="mt-1 flex justify-end gap-2">
          <button type="button" class="btn-ghost btn-sm" data-cancel>Cancel</button>
          <button class="btn-light btn-sm" data-create>Create course</button>
        </div>
      </form>`,
  });
  const form = $('form', d);
  const error = $('[data-error]', d);
  const mode = () => $('input[name=mode]:checked', d).value;
  form.addEventListener('change', () => $('[data-syllabus]', d).classList.toggle('hidden', mode() !== 'syllabus'));
  $('[data-cancel]', d).onclick = () => d.close();
  $('#nc-name', d).focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#nc-name', d).value.trim();
    const syllabus = $('#nc-syllabus', d).value.trim();
    if (!name) { error.textContent = 'Give the course a name.'; error.classList.remove('hidden'); return; }
    if (mode() === 'syllabus' && syllabus.length < 20) { error.textContent = 'Paste the outline first, or pick another option.'; error.classList.remove('hidden'); return; }
    error.classList.add('hidden');
    const body = { name, code: $('#nc-code', d).value.trim() || null, generate: mode() === 'ai', background: true };
    if (mode() === 'syllabus') body.syllabus = syllabus;
    try {
      // The outline is written in the background; the course page shows it arriving.
      const res = await withTimer($('[data-create]', d), 'Creating', () => api('/courses', { method: 'POST', body }));
      if (res.course.outline_job) jobs.track(res.course.outline_job);
      location.href = `course.html?id=${res.course.id}`;
    } catch (err) {
      error.textContent = err.message;
      error.classList.remove('hidden');
    }
  });
}

page.addEventListener('click', (e) => { if (e.target.closest('[data-new]')) newCourse(); });

try {
  await startShell('courses');
  render(await load());
  // An outline finished while this page is open: show its new line.
  jobs.onFinish(async (job) => {
    if (job.kind !== 'outline') return;
    try { render(await load()); } catch { /* next visit */ }
  });
  if (params.get('new')) newCourse();
} catch (err) {
  if (err?.status !== 401) fail(err);
}
