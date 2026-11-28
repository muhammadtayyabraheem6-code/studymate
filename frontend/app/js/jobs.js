// Work the server does in the background: a lesson's notes, a course outline (backend/jobs.py).
// Making one can take a few minutes, so the page that starts it does not wait: it hands the job to
// this module and the student can go anywhere. While any job is still working, this module asks the
// server how they are going every few seconds, keeps the list for the sidebar and Home, and when one
// finishes it tells the page that cares (watch) or shows a toast with a link to the result.
import { api, auth } from './api.js';
import { toast } from './ui.js';

const POLL_MS = 2500;
const list = new Map(); // id -> job, as the server last described it
const changed = new Set(); // fn(jobs) after every change
const finishHooks = new Set(); // fn(job) for every job that finishes, whatever else happens
const watchers = new Map(); // job id -> fn(job) when it finishes; the page handles it, no toast
let timer = 0;
let polling = false;

// The list is kept for this browser tab, so the next page shows it at once, and a job that finished
// while the browser was moving between pages is still noticed (it was working, now it is done).
const KEY = 'studymate.jobs';
const owner = () => (auth.token || '').slice(-16);
try {
  const c = JSON.parse(sessionStorage.getItem(KEY) || 'null');
  if (c && c.owner === owner()) for (const job of c.jobs) list.set(job.id, job);
} catch { /* nothing kept */ }
function persist() {
  try { sessionStorage.setItem(KEY, JSON.stringify({ owner: owner(), jobs: [...list.values()] })); } catch { /* full or blocked */ }
}

/** All jobs the student can see: working ones, and finished ones not dismissed yet. Newest first. */
export const all = () => [...list.values()].sort((a, b) => b.id - a.id);
export const working = () => all().filter((j) => j.status === 'working');
export const find = (pred) => all().find(pred) || null;

/** Where a finished job's result lives. */
export function hrefOf(job) {
  if (job.kind === 'outline') return job.course_id ? `course.html?id=${job.course_id}` : 'courses.html';
  return job.lesson_id ? `lesson.html?id=${job.lesson_id}` : null;
}

export function onChange(fn) {
  changed.add(fn);
  return () => changed.delete(fn);
}

/** fn(job) whenever any job finishes (done or failed), e.g. to load fresh counts. */
export function onFinish(fn) {
  finishHooks.add(fn);
  return () => finishHooks.delete(fn);
}

/** Call fn(job) when this job finishes, instead of the usual toast. Returns a function that stops watching. */
export function watch(id, fn) {
  watchers.set(id, fn);
  const job = list.get(id);
  if (job && job.status !== 'working') queueMicrotask(() => finished(job));
  return () => { if (watchers.get(id) === fn) watchers.delete(id); };
}

// The server says how many seconds a job has been going; the clock on screen counts from there, so a
// wrong clock on this computer does not matter.
function stamp(job, tracked) {
  const old = list.get(job.id);
  const t0 = Date.now() - (job.seconds || 0) * 1000;
  return { ...job, t0: old && Math.abs(old.t0 - t0) < 4000 ? old.t0 : t0, tracked: tracked || old?.tracked || 0 };
}

function emit() {
  persist();
  const jobs = all();
  for (const fn of changed) {
    try { fn(jobs); } catch (err) { console.error(err); }
  }
  tick();
}

/** Jobs the server listed (from /home or /jobs). Finds out which ones have just finished. */
export function seed(jobs = []) {
  const seen = new Set();
  const done = [];
  for (const job of jobs) {
    seen.add(job.id);
    const before = list.get(job.id);
    list.set(job.id, stamp(job));
    if (before?.status === 'working' && job.status !== 'working') done.push(list.get(job.id));
  }
  // Gone from the server's list: dismissed in another tab, or too old. A job started on this page a
  // moment ago may simply be newer than the answer, so it stays.
  for (const [id, job] of [...list]) if (!seen.has(id) && Date.now() - job.tracked > 15000) list.delete(id);
  emit();
  done.forEach(finished);
  schedule();
}

/** A job this page has just started. */
export function track(job) {
  list.set(job.id, stamp(job, Date.now()));
  emit();
  schedule();
  return list.get(job.id);
}

// True when this page already shows the job's result (the toast's Open link would lead here).
function isHere(href) {
  if (!href) return false;
  const u = new URL(href, location.href);
  return u.pathname === location.pathname && u.searchParams.get('id') === new URLSearchParams(location.search).get('id');
}

function finished(job) {
  for (const hook of finishHooks) {
    try { hook(job); } catch (err) { console.error(err); }
  }
  const fn = watchers.get(job.id);
  if (fn) {
    watchers.delete(job.id);
    fn(job);
    return;
  }
  const what = job.kind === 'outline' ? 'outline' : 'notes';
  if (job.status === 'done') {
    const href = hrefOf(job);
    if (isHere(href)) return;
    toast(`The ${what} for “${job.title}” ${job.kind === 'outline' ? 'is' : 'are'} ready.`, 'success', 9000, href ? { label: 'Open', href } : null);
  } else if (job.error !== 'Stopped.') {
    toast(`The ${what} for “${job.title}” could not be made. ${job.error || ''}`.trim(), 'error', 9000);
  }
}

function schedule() {
  clearTimeout(timer);
  if (working().length) timer = setTimeout(poll, document.hidden ? POLL_MS * 4 : POLL_MS);
}

export async function poll() {
  if (polling) return;
  polling = true;
  try {
    const { jobs } = await api('/jobs');
    seed(jobs);
  } catch {
    schedule(); // the server may be restarting; try again later
  } finally {
    polling = false;
  }
}

document.addEventListener('visibilitychange', () => { if (!document.hidden && working().length) poll(); });

/** Stop a job that is still working. */
export async function stop(id) {
  await api(`/jobs/${id}`, { method: 'DELETE' });
  watchers.delete(id);
  list.delete(id);
  emit();
}

/** Hide a finished job from the lists (the student has seen the result). */
export async function dismiss(id) {
  const job = list.get(id);
  if (!job || job.status === 'working') return;
  list.delete(id);
  emit();
  try { await api(`/jobs/${id}`, { method: 'DELETE' }); } catch { /* it drops off after a day anyway */ }
}

/** The page shows this lesson or course now: finished jobs that made it need no reminder any more. */
export function seenResult({ lessonId = null, courseId = null }) {
  for (const job of all()) {
    if (job.status !== 'done') continue;
    if ((lessonId && job.lesson_id === lessonId) || (courseId && job.kind === 'outline' && job.course_id === courseId)) dismiss(job.id);
  }
}

/* ---------------- clocks ---------------- */
// Any element with data-job-clock="<job id>" shows how long that job has been going: 1:07, 12:40.
let ticking = 0;
export const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
function tick() {
  clearTimeout(ticking);
  const els = document.querySelectorAll('[data-job-clock]');
  if (!els.length) return;
  for (const el of els) {
    const job = list.get(Number(el.dataset.jobClock));
    if (job) el.textContent = clock(job.status === 'working' ? (Date.now() - job.t0) / 1000 : job.seconds);
  }
  ticking = setTimeout(tick, 1000 - (Date.now() % 1000));
}
export const startClocks = tick;
