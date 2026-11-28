// The assistant in the corner of every app page: a see-through round button with the rabbit on it,
// which opens a small chat. It answers about the lesson or course on screen, or about anything.
// Pages say what is on screen with setAssistantContext(); the chat itself is chat.js.
import { mountChat } from './chat.js';
import { icon, logo } from './icons.js';
import { $, esc } from './ui.js';

const context = { lesson: null, course: null }; // { id, title } and { id, name }
let scope = 'general'; // 'lesson' | 'course' | 'general'
let chosen = false; // the student picked a scope by hand; keep it
let fab = null;
let panel = null;
let mounted = ''; // the scope the chat is showing

function scopes() {
  const list = [];
  if (context.lesson) list.push(['lesson', 'This lesson', context.lesson.title]);
  if (context.course) list.push(['course', 'This course', context.course.name]);
  list.push(['general', 'Anything', '']);
  return list;
}

/** What the page shows: { lesson: {id, title}, course: {id, name} }. Either may be null. */
export function setAssistantContext({ lesson = null, course = null } = {}) {
  context.lesson = lesson;
  context.course = course;
  if (!chosen || !scopes().some(([k]) => k === scope)) scope = lesson ? 'lesson' : course ? 'course' : 'general';
  if (panel && !panel.hidden) draw();
}

function chatOptions() {
  if (scope === 'lesson') {
    return {
      scope: { lesson_id: context.lesson.id },
      intro: `Answers come from the notes for <b class="font-semibold text-snow">${esc(context.lesson.title)}</b>.`,
      suggestions: ['Explain the hardest part simply.', 'Give me a real-life example.', 'Mujhe Roman Urdu mein samjhao.'],
    };
  }
  if (scope === 'course') {
    return {
      scope: { course_id: context.course.id },
      intro: `Answers come from your lessons in <b class="font-semibold text-snow">${esc(context.course.name)}</b>.`,
      suggestions: ['What should I revise first for the exam?', 'Summarise what I have covered so far.', 'Ask me three exam-style questions.'],
    };
  }
  return {
    scope: {},
    intro: 'Ask about anything you are studying. Open a lesson or course to ask about its notes.',
    suggestions: ['How do I make a study plan for my mid-terms?', 'Explain recursion with a simple example.', 'Paging aur segmentation mein kya farq hai?'],
  };
}

function draw() {
  const chips = $('[data-assist-scope]', panel);
  const list = scopes();
  chips.innerHTML = list.length > 1 ? list.map(([key, label, sub]) => `
    <button type="button" class="chip" role="radio" aria-checked="${key === scope}" data-scope="${key}" ${sub ? `title="${esc(sub)}"` : ''}>${label}</button>`).join('') : '';
  const key = scope === 'lesson' ? `l${context.lesson.id}` : scope === 'course' ? `c${context.course.id}` : 'g';
  if (key === mounted) return;
  mounted = key;
  mountChat($('[data-assist-chat]', panel), { ...chatOptions(), compact: true, placeholder: 'Ask a question…' });
}

function open() {
  if (!panel.hidden) return;
  panel.hidden = false;
  fab.setAttribute('aria-expanded', 'true');
  fab.setAttribute('aria-label', 'Close the assistant');
  draw();
  requestAnimationFrame(() => $('textarea', panel)?.focus({ preventScroll: true }));
}

function close({ focus = true } = {}) {
  if (panel.hidden) return;
  panel.hidden = true;
  fab.setAttribute('aria-expanded', 'false');
  fab.setAttribute('aria-label', 'Ask StudyMate');
  if (focus) fab.focus({ preventScroll: true });
}

export function mountAssistant() {
  if (fab) return;
  fab = document.createElement('button');
  fab.type = 'button';
  fab.className = 'assist-fab';
  fab.setAttribute('aria-expanded', 'false');
  fab.setAttribute('aria-controls', 'assistant');
  fab.setAttribute('aria-label', 'Ask StudyMate');
  fab.title = 'Ask StudyMate';
  fab.innerHTML = `<span class="assist-mark">${logo('size-[34px]')}</span>${icon('x', 'assist-x')}`;

  panel = document.createElement('section');
  panel.id = 'assistant';
  panel.className = 'assist-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Ask StudyMate');
  panel.innerHTML = `
    <div class="flex flex-none items-center gap-3">
      ${logo('size-9')}
      <p class="min-w-0 flex-1 text-[19px] leading-6 font-semibold tracking-[-0.02em]">Ask StudyMate</p>
      <button type="button" class="icon-btn" data-assist-close aria-label="Close the assistant">${icon('x', 'size-4')}</button>
    </div>
    <div class="assist-scope" role="radiogroup" aria-label="What to ask about" data-assist-scope></div>
    <div data-assist-chat class="mt-3 flex min-h-0 flex-1 flex-col"></div>`;

  document.body.append(panel, fab);
  fab.addEventListener('click', () => (panel.hidden ? open() : close()));
  panel.addEventListener('click', (e) => {
    if (e.target.closest('[data-assist-close]')) close();
    const chip = e.target.closest('[data-scope]');
    if (chip && chip.dataset.scope !== scope) {
      scope = chip.dataset.scope;
      chosen = true;
      draw();
      $('textarea', panel)?.focus({ preventScroll: true });
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden && !document.querySelector('dialog[open]')) close();
  });
}
