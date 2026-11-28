import { api, upload } from '../api.js';
import * as jobs from '../jobs.js';
import { LectureRecorder, canRecord, clock, megabytes, micErrorText } from '../recorder.js';
import { replay } from '../motion.js';
import { fail, reveal, startShell } from '../shell.js';
import { $, $$, SOURCE, badge, confirmBox, esc, icon, pageTop, params, plural, timeAgo, toast } from '../ui.js';

const page = $('#page');
const TABS = [
  ['upload', 'Upload', 'upload'],
  ['record', 'Record lecture', 'mic'],
  ['youtube', 'YouTube', 'play'],
  ['text', 'Paste text', 'text'],
  ['outline', 'From outline', 'outline'],
];
const AUDIO_EXT = /\.(mp3|m4a|wav|webm|ogg|oga|opus|aac|flac|aiff?)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|heic|heif)$/i;
const WAIT_TEXT = {
  audio: 'Gemini transcribes the recording first, then writes notes, flashcards and a quiz. An hour of lecture can take a few minutes.',
  image: 'Gemini reads the photo, then writes notes, flashcards and a quiz.',
  file: 'Reading the file, then writing notes, flashcards and a quiz. This can take a minute.',
  youtube: 'Fetching the video’s captions, then writing notes, flashcards and a quiz.',
  text: 'Writing notes, flashcards and a quiz from your text.',
  outline: 'Writing the lesson for this topic from the course outline.',
};

let tab = TABS.some(([k]) => k === location.hash.slice(1)) ? location.hash.slice(1) : 'upload';
let courses = [];
let maxMb = 60;
let file = null;
let recorder = null;
let recording = null; // { blob, url, ms, name }
let working = false; // sending something: leaving now would lose it
let following = null; // the job this page is waiting for
let unwatch = null;
let meterLevels = [];

/* ---------------- layout ---------------- */

function render() {
  page.innerHTML = `
    ${pageTop({
      kicker: 'a lecture, a file or a link in / notes, cards and a quiz out',
      title: 'Studio',
      sub: 'Anything you study from becomes notes, 8 to 12 flashcards and a 5-question quiz, filed into the right course and topic.',
    })}
    <div class="mt-[22px] grid grid-cols-[minmax(0,1fr)] items-start gap-[22px] xl:grid-cols-[minmax(0,1fr)_340px]">
      <section class="glass pg-sec min-w-0">
        <div class="flex flex-wrap gap-1" role="tablist" aria-label="Kind of material" data-tabs="studio">
          ${TABS.map(([k, label, ic]) => `<button type="button" role="tab" class="tab inline-flex flex-none items-center gap-2" data-tab="${k}" aria-selected="${k === tab}">${icon(ic, 'size-4')}${label}</button>`).join('')}
        </div>
        <div id="panel" class="mt-6"></div>
        <div id="work" class="mt-6 hidden" aria-live="polite"></div>
      </section>
      <aside class="flex flex-col gap-4">
        <div class="glass pg-sec">
          <h2 class="pg-h3">File it into</h2>
          <p class="hint mt-1 leading-5">StudyMate reads the material and picks the course and topic itself. Choose them here to decide yourself.</p>
          <label class="label mt-4" for="f-course">Course</label>
          <select id="f-course" class="field">
            <option value="">Let StudyMate decide</option>
            ${courses.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}
          </select>
          <label class="label mt-3" for="f-topic">Topic</label>
          <select id="f-topic" class="field" disabled><option value="">Let StudyMate pick</option></select>
        </div>
        <div class="glass pg-sec">
          <h2 class="pg-h3">Recently made</h2>
          <ul id="recent" class="mt-3 flex flex-col gap-1"><li><div class="skeleton h-9"></div></li></ul>
        </div>
      </aside>
    </div>`;
  renderPanel();
  loadRecent();
}

function setTopics(courseId, topicId = null) {
  const sel = $('#f-topic');
  const course = courses.find((c) => c.id === courseId);
  const units = [];
  for (const t of course?.topics || []) {
    if (!units[t.unit_index]) units[t.unit_index] = { title: t.unit, topics: [] };
    units[t.unit_index].topics.push(t);
  }
  sel.innerHTML = `<option value="">${course ? 'Let StudyMate pick' : 'Choose a course first'}</option>${units.filter(Boolean).map((u, i) => `
    <optgroup label="Unit ${i + 1}: ${esc(u.title)}">${u.topics.map((t) => `<option value="${t.id}" ${t.id === topicId ? 'selected' : ''}>${esc(t.title)}${t.status !== 'todo' ? ' (has a lesson)' : ''}</option>`).join('')}</optgroup>`).join('')}`;
  sel.disabled = !course || !course.topics.length;
  if (tab === 'outline') renderPanel();
}

const chosenCourse = () => Number($('#f-course').value) || null;
const chosenTopic = () => Number($('#f-topic').value) || null;

function titleField(id, placeholder = 'Leave empty and StudyMate names it') {
  return `<div class="mt-4"><label class="label" for="${id}">Title <span class="font-normal text-dim">(optional)</span></label>
    <input id="${id}" class="field" maxlength="200" placeholder="${placeholder}" autocomplete="off"></div>`;
}

/* ---------------- panels ---------------- */

function renderPanel() {
  const panel = $('#panel');
  if (!panel) return;
  $$('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === tab)));
  if (tab === 'upload') {
    panel.innerHTML = `
      <label id="drop" for="file" class="drop flex cursor-pointer flex-col items-center justify-center gap-3 rounded-[20px] border-[1.5px] border-dashed border-mist/20 bg-mist/[0.02] px-6 py-12 text-center hover:border-mist/40 hover:bg-mist/[0.04] max-sm:py-9">
        <span class="drop-icon grid size-12 place-items-center rounded-full bg-mist/[0.07]">${icon('upload', 'size-6')}</span>
        <span class="text-[17px] font-semibold">Drop a file here, or choose one</span>
        <span class="max-w-[54ch] text-[13px] leading-5 text-haze">PDF, Word, PowerPoint, Excel or text. Photos of notes, slides or the whiteboard. Audio recordings. Up to ${maxMb} MB.</span>
        <input id="file" type="file" class="sr-only" accept=".pdf,.docx,.pptx,.xlsx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp,.heic,.mp3,.m4a,.wav,.webm,.ogg,.aac,.flac">
      </label>
      <div id="chosen" class="mt-4"></div>
      ${titleField('up-title')}
      <button type="button" class="btn-light mt-5" data-make="upload" ${file ? '' : 'disabled'}>Make study set</button>`;
    showChosen();
  } else if (tab === 'record') {
    renderRecorder();
  } else if (tab === 'youtube') {
    panel.innerHTML = `
      <label class="label" for="yt-url">YouTube link</label>
      <input id="yt-url" class="field" inputmode="url" placeholder="https://www.youtube.com/watch?v=…" autocomplete="off">
      <p class="hint mt-2 leading-5">The video needs captions; most lectures have automatic ones. Some networks block YouTube captions. If that happens, try again on another connection, or download the audio and upload it here.</p>
      ${titleField('yt-title', 'Leave empty to use the video title')}
      <button type="button" class="btn-light mt-5" data-make="youtube">Make study set</button>`;
  } else if (tab === 'text') {
    panel.innerHTML = `
      <label class="label" for="tx-body">Text</label>
      <textarea id="tx-body" class="field min-h-[240px]" maxlength="1000000" placeholder="Paste notes, an article, a chapter or a transcript…"></textarea>
      <p id="tx-count" class="hint mt-1.5 text-right">0 characters</p>
      ${titleField('tx-title')}
      <button type="button" class="btn-light mt-5" data-make="text">Make study set</button>`;
  } else {
    const course = courses.find((c) => c.id === chosenCourse());
    const topic = course?.topics.find((t) => t.id === chosenTopic());
    panel.innerHTML = `
      <div class="rounded-[18px] border border-mist/10 bg-mist/[0.02] p-5">
        <p class="text-[15px] leading-6">No material? StudyMate writes a university-level lesson for any topic in your outline, from its own knowledge.</p>
        <p class="mt-3 text-[15px] ${topic ? 'text-snow' : 'text-haze'}">${topic
          ? `${badge(course, 'mr-2 align-middle')}<b class="font-semibold">${esc(topic.title)}</b>${topic.status !== 'todo' ? ' <span class="text-haze">already has a lesson; this makes another one.</span>' : ''}`
          : `Choose a course and a topic under <b class="font-semibold text-snow">File it into</b>.`}</p>
      </div>
      <button type="button" class="btn-light mt-5" data-make="outline" ${topic ? '' : 'disabled'}>Write the lesson</button>`;
  }
}

function showChosen() {
  const box = $('#chosen');
  if (!box) return;
  if (!file) { box.innerHTML = ''; return; }
  const kind = AUDIO_EXT.test(file.name) || file.type.startsWith('audio/') ? 'audio' : IMAGE_EXT.test(file.name) ? 'image' : 'file';
  const tooBig = file.size > maxMb * 1048576;
  box.innerHTML = `
    <div class="flex items-center gap-3 rounded-[16px] border ${tooBig ? 'border-coral/50' : 'border-mist/12'} bg-mist/[0.03] px-4 py-3">
      ${icon({ audio: 'wave', image: 'image', file: 'file' }[kind], 'size-5 flex-none text-haze')}
      <div class="min-w-0 flex-1"><p class="truncate text-[15px] font-semibold">${esc(file.name)}</p>
        <p class="text-[13px] ${tooBig ? 'text-coral' : 'text-haze'}">${megabytes(file.size)}${tooBig ? ` · larger than the ${maxMb} MB limit` : ''}</p></div>
      <button type="button" class="btn-quiet btn-xs size-8 p-0" data-clear-file aria-label="Remove file">${icon('x', 'size-4')}</button>
    </div>`;
  const make = $('[data-make="upload"]');
  if (make) make.disabled = tooBig;
}

/* ---------------- recorder ---------------- */

function renderRecorder() {
  const panel = $('#panel');
  if (!canRecord()) {
    panel.innerHTML = `<div class="rounded-[18px] border border-amber/40 bg-amber/[0.06] p-5 text-[15px] leading-6">
      This browser cannot record here. Recording needs microphone access, which browsers only give to pages opened from
      <code class="font-mono text-[13px]">http://127.0.0.1</code>, <code class="font-mono text-[13px]">localhost</code> or an https address.
      You can still record with your phone's voice recorder and upload the file.</div>`;
    return;
  }
  if (!recorder && !recording) {
    panel.innerHTML = `
      <div class="flex flex-col items-center gap-4 rounded-[20px] border border-mist/10 bg-mist/[0.02] px-6 py-10 text-center">
        <button type="button" class="rec-btn" data-rec="start" aria-label="Start recording">${icon('mic', 'size-8')}</button>
        <p class="text-[17px] font-semibold">Start recording</p>
        <p class="max-w-[56ch] text-[13px] leading-5 text-haze">Put the laptop or phone close to the teacher and keep this page open. The screen stays awake while you record. Urdu and English are both fine; Urdu is written in Roman Urdu.</p>
      </div>`;
    return;
  }
  if (recorder && recorder.state !== 'stopped') {
    const paused = recorder.state === 'paused';
    panel.innerHTML = `
      <div class="rounded-[20px] border border-mist/10 bg-mist/[0.02] p-6 max-sm:p-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="flex items-center gap-2.5 text-[15px] font-semibold">${paused ? '<span class="size-2.5 rounded-full bg-amber"></span>Paused' : '<span class="pulse-dot"></span>Recording'}</p>
          <p class="tnum text-[13px] text-haze"><span id="rec-size">${megabytes(recorder.bytes)}</span> so far</p>
        </div>
        <p id="rec-clock" class="tnum pg-big mt-3 text-[64px] max-sm:text-[52px]">${clock(recorder.elapsed)}</p>
        <canvas id="rec-meter" class="mt-5 block h-14 w-full" aria-hidden="true"></canvas>
        <div class="mt-5 flex flex-wrap gap-2">
          <button type="button" class="btn-ghost btn-sm" data-rec="${paused ? 'resume' : 'pause'}">${icon(paused ? 'mic' : 'pause', 'size-4')}${paused ? 'Resume' : 'Pause'}</button>
          <button type="button" class="btn-light btn-sm" data-rec="stop">${icon('stop', 'size-4')}Stop</button>
        </div>
      </div>`;
    return;
  }
  panel.innerHTML = `
    <div class="rounded-[20px] border border-mist/10 bg-mist/[0.02] p-6 max-sm:p-4">
      <p class="text-[15px] font-semibold">Recording ready</p>
      <p class="tnum mt-1 text-[13px] text-haze">${clock(recording.ms)} · ${megabytes(recording.blob.size)} · ${esc(recording.name)}</p>
      <audio id="rec-audio" class="mt-4 w-full" controls preload="metadata" src="${recording.url}"></audio>
      <div class="mt-4 flex flex-wrap gap-2">
        <a class="btn-ghost btn-sm" href="${recording.url}" download="${esc(recording.name)}">${icon('download', 'size-4')}Save a copy</a>
        <button type="button" class="btn-quiet btn-sm" data-rec="discard">${icon('trash', 'size-4')}Discard</button>
      </div>
    </div>
    ${titleField('rec-title', `Lecture, ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`)}
    <button type="button" class="btn-light mt-5" data-make="record">Make notes from this lecture</button>`;
  // Chrome's WebM recordings have no duration until the end is seen; seek there once so the player can scrub.
  const audio = $('#rec-audio');
  audio.addEventListener('loadedmetadata', () => {
    if (audio.duration === Infinity) {
      audio.currentTime = 1e101;
      audio.addEventListener('timeupdate', () => { audio.currentTime = 0; }, { once: true });
    }
  }, { once: true });
}

function drawMeter(level) {
  const canvas = $('#rec-meter');
  const clockEl = $('#rec-clock');
  if (clockEl) clockEl.textContent = clock(recorder.elapsed);
  const size = $('#rec-size');
  if (size) size.textContent = megabytes(recorder.bytes);
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const bars = Math.max(20, Math.floor(w / 6));
  meterLevels.push(level);
  if (meterLevels.length > bars) meterLevels = meterLevels.slice(-bars);
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const coral = getComputedStyle(document.documentElement).getPropertyValue('--color-coral').trim() || '#fc7182';
  g.fillStyle = coral;
  g.shadowColor = /^#[0-9a-f]{6}$/i.test(coral) ? `${coral}99` : coral;
  g.shadowBlur = 8;
  meterLevels.forEach((v, i) => {
    const bh = Math.max(2, v * (h - 6));
    const x = w - (meterLevels.length - i) * 6;
    g.globalAlpha = 0.35 + 0.65 * (i / meterLevels.length);
    g.fillRect(x, (h - bh) / 2, 3, bh);
  });
  g.globalAlpha = 1;
}

async function recorderAction(action) {
  if (action === 'start') {
    meterLevels = [];
    recorder = new LectureRecorder({
      onLevel: drawMeter,
      onEnded: () => { toast('The microphone stopped (unplugged or taken by another app). Your recording so far is kept.', 'error', 8000); recorderAction('stop'); },
    });
    try {
      await recorder.start();
    } catch (err) {
      recorder = null;
      toast(micErrorText(err), 'error', 8000);
      return renderRecorder();
    }
  } else if (action === 'pause') recorder.pause();
  else if (action === 'resume') recorder.resume();
  else if (action === 'stop') {
    if (!recorder || recorder.state === 'stopped') return;
    const ms = recorder.elapsed;
    const ext = recorder.extension;
    const blob = await recorder.stop();
    recorder = null;
    const now = new Date();
    const two = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}-${two(now.getMinutes())}`;
    recording = { blob, ms, url: URL.createObjectURL(blob), name: `Lecture ${stamp}.${ext}` };
    if (!blob.size) { toast('Nothing was recorded. Check the microphone and try again.', 'error'); recording = null; }
  } else if (action === 'discard') {
    if (!(await confirmBox({ title: 'Discard this recording?', message: `${clock(recording.ms)} of audio will be gone. Save a copy first if you might need it.`, confirm: 'Discard' }))) return;
    URL.revokeObjectURL(recording.url);
    recording = null;
  }
  renderRecorder();
}

/* ---------------- making the study set ---------------- */

function work(html) {
  const box = $('#work');
  box.innerHTML = html;
  box.classList.toggle('hidden', !html);
  $('#panel').classList.toggle('hidden', !!html);
  $$('[data-tab]').forEach((b) => { b.disabled = !!html; });
}

function workView(title, sub, progress = null) {
  return `<div class="rounded-[20px] border border-mist/10 bg-mist/[0.02] p-6 max-sm:p-4">
    <div class="flex items-start gap-4">
      <span class="spinner mt-1.5 size-5"></span>
      <div class="min-w-0 flex-1">
        <p data-work-title class="tnum text-[17px] font-semibold">${esc(title)}</p>
        <p class="mt-1 text-[14px] leading-6 text-haze">${esc(sub)}</p>
        ${progress === null ? '<div class="bar bar-wait mt-4" aria-hidden="true"><span></span></div>' : `<div class="bar mt-4"><span data-work-bar style="width:${progress * 100}%"></span></div>`}
      </div>
    </div></div>`;
}

function sending(kind) {
  work(workView('Handing it over', WAIT_TEXT[kind]));
}

function failed(err, retry) {
  working = false;
  following = null;
  work(`<div class="rounded-[20px] border border-coral/45 bg-coral/[0.06] p-6 max-sm:p-4">
    <p class="text-[17px] font-semibold">That did not work.</p>
    <p class="mt-1 text-[15px] leading-6">${esc(err.message || 'The notes could not be made.')}</p>
    <div class="mt-4 flex flex-wrap gap-2">
      ${retry ? '<button type="button" class="btn-light btn-sm" data-retry>Try again</button>' : ''}
      <button type="button" class="${retry ? 'btn-ghost' : 'btn-light'} btn-sm" data-back>Change something</button>
      ${recording && tab === 'record' ? `<a class="btn-quiet btn-sm" href="${recording.url}" download="${esc(recording.name)}">${icon('download', 'size-4')}Save the recording</a>` : ''}
    </div></div>`);
  if (retry) $('[data-retry]').onclick = retry;
  $('[data-back]').onclick = () => { history.replaceState(null, '', `studio.html#${tab}`); work(''); };
}

function opened(job) {
  const lessonId = job.lesson_id;
  try { sessionStorage.setItem(`studymate.made.${lessonId}`, JSON.stringify({ notice: job.notice || null })); } catch { /* fine */ }
  if (recording) { URL.revokeObjectURL(recording.url); recording = null; }
  jobs.dismiss(job.id);
  location.href = `lesson.html?id=${lessonId}&made=1`;
}

/** The server is making the study set (jobs.js). Wait for it here, but nothing is lost by leaving. */
function follow(job, kind = null, retry = null) {
  working = false;
  following = job;
  history.replaceState(null, '', `studio.html?job=${job.id}#${tab}`);
  work(`<div class="rounded-[20px] border border-mist/10 p-6 max-sm:p-4" data-following="${job.id}">
    <div class="flex items-start gap-4">
      <span class="spinner mt-1.5 size-5 text-accent"></span>
      <div class="min-w-0 flex-1">
        <p class="text-[17px] font-semibold">Making “${esc(job.title)}” <span class="tnum ml-1 font-normal text-haze" data-job-clock="${job.id}"></span></p>
        <p class="mt-1 text-[14px] leading-6 text-haze">${esc(WAIT_TEXT[kind] || 'Writing notes, flashcards and a quiz.')}</p>
        <div class="bar bar-wait mt-4" aria-hidden="true"><span></span></div>
        <p class="mt-5 max-w-[60ch] text-[14px] leading-6">You can leave this page, or close the browser. StudyMate keeps working, lists it under “Being made” in the sidebar, and the lesson opens here when it is ready.</p>
        <div class="mt-4 flex flex-wrap gap-2">
          <button type="button" class="btn-ghost btn-sm" data-another>${icon('plus', 'size-4')}Make another</button>
          <button type="button" class="btn-quiet btn-sm" data-stop>${icon('stop', 'size-4')}Stop</button>
        </div>
      </div>
    </div></div>`);
  jobs.startClocks();
  unwatch?.();
  unwatch = jobs.watch(job.id, (done) => {
    if (following?.id !== done.id) return;
    if (done.status === 'done' && done.lesson_id) opened(done);
    else failed({ message: done.error }, retry);
  });
}

function leaveJob() {
  unwatch?.();
  unwatch = null;
  following = null;
  history.replaceState(null, '', `studio.html#${tab}`);
  work('');
}

async function make(kind) {
  if (working || following) return;
  const course_id = chosenCourse();
  const topic_id = chosenTopic();
  let request;
  if (kind === 'upload' || kind === 'record') {
    const blob = kind === 'upload' ? file : recording?.blob;
    if (!blob) return;
    const name = kind === 'upload' ? file.name : recording.name;
    const title = $(kind === 'upload' ? '#up-title' : '#rec-title')?.value.trim();
    const form = new FormData();
    form.append('file', blob, name);
    if (course_id) form.append('course_id', String(course_id));
    if (topic_id) form.append('topic_id', String(topic_id));
    if (title) form.append('title', title);
    if (kind === 'record') form.append('lecture', 'true');
    form.append('background', 'true');
    const waitKind = kind === 'record' || AUDIO_EXT.test(name) || blob.type.startsWith('audio/') ? 'audio' : IMAGE_EXT.test(name) ? 'image' : 'file';
    working = true;
    work(workView('Uploading · 0%', `${megabytes(0)} of ${megabytes(blob.size)}. Keep this page open until the upload is done.`, 0));
    request = upload('/lessons/upload', form, {
      onProgress: (p, loaded, total) => {
        const t = $('[data-work-title]');
        if (t && $('[data-work-bar]')) {
          t.textContent = `Uploading · ${Math.round(p * 100)}%`;
          t.nextElementSibling.textContent = `${megabytes(loaded)} of ${megabytes(total)}. Keep this page open until the upload is done.`;
          $('[data-work-bar]').style.width = `${p * 100}%`;
        }
      },
      onSent: () => sending(waitKind),
    }).then((res) => ({ res, waitKind }));
  } else {
    let body;
    if (kind === 'youtube') {
      const url = $('#yt-url').value.trim();
      if (!/(youtube\.com|youtu\.be)\//i.test(url)) return toast('Paste a YouTube link, like https://www.youtube.com/watch?v=…', 'error');
      body = { source: 'youtube', url, title: $('#yt-title').value.trim() || null };
    } else if (kind === 'text') {
      const text = $('#tx-body').value;
      if (text.trim().length < 20) return toast('Paste a little more text first.', 'error');
      body = { source: 'text', text, title: $('#tx-title').value.trim() || null };
    } else {
      if (!topic_id) return toast('Choose a topic under “File it into” first.', 'error');
      body = { source: 'topic', topic_id };
    }
    if (kind !== 'outline') Object.assign(body, { course_id, topic_id });
    body.background = true;
    working = true;
    sending(kind);
    request = api('/lessons', { method: 'POST', body }).then((res) => ({ res, waitKind: kind }));
  }
  const retry = () => { working = false; following = null; make(kind); };
  try {
    const { res, waitKind } = await request;
    if (res.job) follow(jobs.track(res.job), waitKind, retry);
    else opened({ id: 0, lesson_id: res.lesson.id, notice: res.notice }); // a server that answered at once
  } catch (err) {
    failed(err, retry);
  }
}

async function loadRecent() {
  try {
    const { lessons } = await api('/lessons?limit=5&sort=recent');
    $('#recent').innerHTML = lessons.length
      ? lessons.map((l) => `<li><a href="lesson.html?id=${l.id}" class="flex items-center gap-3 rounded-[12px] px-2 py-2 hover:bg-mist/[0.04]">
          ${icon(SOURCE[l.source_type]?.icon || 'file', 'size-[18px] flex-none text-haze')}
          <span class="min-w-0 flex-1"><span class="block truncate text-[14px]">${esc(l.title)}</span>
          <span class="block truncate text-[12px] text-dim">${l.course ? esc(l.course.name) : 'Unfiled'} · ${timeAgo(l.created_at)}</span></span></a></li>`).join('')
      : '<li class="text-[14px] text-dim">Nothing yet. Your first study set will show here.</li>';
  } catch { $('#recent').innerHTML = '<li class="text-[14px] text-dim">Could not load.</li>'; }
}

/* ---------------- events ---------------- */

page.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t || t.disabled) return;
  if (t.dataset.tab && !working) { tab = t.dataset.tab; history.replaceState(null, '', `#${tab}`); renderPanel(); replay($('#panel')); return; }
  if (t.dataset.make) return make(t.dataset.make);
  if ('another' in t.dataset) { leaveJob(); toast('It keeps going. You will see a message when it is ready.', 'info'); return; }
  if ('stop' in t.dataset && following) {
    const job = following;
    leaveJob();
    jobs.stop(job.id).then(() => toast('Stopped.', 'info')).catch((err) => toast(err.message, 'error'));
    return;
  }
  if (t.dataset.rec) return recorderAction(t.dataset.rec);
  if ('clearFile' in t.dataset) { file = null; renderPanel(); }
});

page.addEventListener('change', (e) => {
  if (e.target.id === 'file' && e.target.files[0]) { file = e.target.files[0]; renderPanel(); }
  if (e.target.id === 'f-course') setTopics(chosenCourse());
  if (e.target.id === 'f-topic' && tab === 'outline') renderPanel();
});

page.addEventListener('input', (e) => {
  if (e.target.id === 'tx-body') $('#tx-count').textContent = plural(e.target.value.length, 'character').replace(/^\d+/, (n) => Number(n).toLocaleString('en'));
});

for (const type of ['dragenter', 'dragover']) {
  page.addEventListener(type, (e) => {
    const drop = e.target.closest?.('#drop');
    if (!drop) return;
    e.preventDefault();
    drop.dataset.over = '';
  });
}
page.addEventListener('dragleave', (e) => {
  const drop = e.target.closest?.('#drop');
  // Moving onto a child of the drop area also fires dragleave; only leaving the area counts.
  if (drop && !drop.contains(e.relatedTarget)) delete drop.dataset.over;
});
page.addEventListener('drop', (e) => {
  const drop = e.target.closest?.('#drop');
  if (!drop) return;
  e.preventDefault();
  const dropped = e.dataTransfer?.files?.[0];
  if (dropped) { file = dropped; renderPanel(); }
});

// Only an upload in progress or an unsent recording would be lost; a lesson being made is safe on the server.
window.addEventListener('beforeunload', (e) => {
  if (working || (recorder && recorder.state !== 'stopped') || (recording && !following)) {
    e.preventDefault();
    e.returnValue = '';
  }
});

try {
  const home = await startShell('studio');
  courses = home.courses;
  api('/health', { withAuth: false }).then((h) => { maxMb = h.limits?.max_upload_mb || maxMb; if (tab === 'upload') renderPanel(); }).catch(() => {});
  render();
  reveal();
  const topicId = Number(params.get('topic_id')) || null;
  const owner = topicId ? courses.find((c) => c.topics.some((t) => t.id === topicId)) : courses.find((c) => c.id === Number(params.get('course_id')));
  if (owner) {
    $('#f-course').value = String(owner.id);
    setTopics(owner.id, topicId);
  }
  // Back from the sidebar's "Being made" list: show that job again.
  const jobId = Number(params.get('job'));
  if (jobId) {
    const job = jobs.find((j) => j.id === jobId);
    if (job?.status === 'working') follow(job);
    else if (job?.status === 'done' && job.lesson_id) opened(job);
    else if (job?.status === 'failed') failed({ message: job.error });
    else history.replaceState(null, '', `studio.html#${tab}`);
  }
} catch (err) {
  if (err?.status !== 401) fail(err);
}
