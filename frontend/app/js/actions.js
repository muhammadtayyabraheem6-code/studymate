// Actions used on more than one page.
import { api } from './api.js';
import * as jobs from './jobs.js';
import { busy, toast } from './ui.js';

/** Run a slow AI request with a live, honest timer on the button: "Writing notes · 14 s". */
export async function withTimer(button, label, work) {
  const started = Date.now();
  busy(button, true, label);
  const text = button.querySelector('span:last-child');
  const timer = setInterval(() => {
    if (text) text.textContent = `${label} · ${Math.round((Date.now() - started) / 1000)} s`;
  }, 1000);
  try {
    return await work();
  } finally {
    clearInterval(timer);
    busy(button, false);
  }
}

/**
 * Make notes, flashcards and a quiz for an outline topic. The server works on it in the background
 * (jobs.js), so the student can carry on; the topic shows "being made" and a toast says when it is ready.
 */
export async function studyTopic(button, topicId) {
  busy(button, true, 'Starting');
  try {
    const res = await api('/lessons', { method: 'POST', body: { source: 'topic', topic_id: topicId, background: true } });
    if (!res.job) {
      location.href = `lesson.html?id=${res.lesson.id}`;
      return null;
    }
    const job = jobs.track(res.job);
    toast(`Making the notes for “${job.title}”. Carry on with something else; you will see a message here when they are ready.`, 'info', 7000);
    return job;
  } catch (err) {
    toast(err.message, 'error', 7000);
    return null;
  } finally {
    if (button.isConnected) busy(button, false);
  }
}

/** The job making notes for this topic, if there is one (working, or finished and not dismissed). */
export const topicJob = (topicId) => jobs.find((j) => j.kind === 'lesson' && j.topic_id === topicId);
