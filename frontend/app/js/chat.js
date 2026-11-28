// Tutor chat, used for one lesson, a whole course, or anything (the assistant in the corner).
// The reply streams in: the words show up as Gemini writes them (POST /api/chat/stream).
import { api, ApiError, streamLines } from './api.js';
import { renderMarkdown, renderMarkdownQuick } from './md.js';
import { $, esc, icon, toast } from './ui.js';

/**
 * scope: { lesson_id } or { course_id }.
 * The root should be a flex column with a height; the log scrolls inside it.
 */
let chats = 0;

/** compact: no title, a smaller frame (the assistant in the corner). */
export function mountChat(root, { scope, title, intro, suggestions = [], placeholder = 'Ask a question…', compact = false }) {
  const query = new URLSearchParams(scope).toString();
  const id = `chat-${++chats}`;
  root.innerHTML = `
    <div class="flex flex-none items-start justify-between gap-3">
      ${compact
        ? `<p class="min-w-0 text-[13px] leading-5 text-haze">${intro}</p>`
        : `<div class="min-w-0">
        <h2 class="text-[22px] leading-7 font-semibold tracking-[-0.026em]">${esc(title)}</h2>
        <p class="mt-1 text-[13px] leading-5 text-haze">${intro}</p>
      </div>`}
      <button type="button" data-clear class="btn-quiet btn-xs hidden flex-none">Clear</button>
    </div>
    <div data-log class="${compact ? 'mt-3 gap-4' : 'mt-4 gap-5'} flex min-h-0 flex-1 flex-col overflow-y-auto pr-1" aria-live="polite"></div>
    <div data-suggest class="mt-3 flex flex-none flex-wrap gap-2"></div>
    <form data-form class="mt-3 flex flex-none items-end gap-2">
      <label class="sr-only" for="${id}">Your question</label>
      <textarea id="${id}" rows="1" maxlength="8000" class="field max-h-40 ${compact ? 'min-h-[44px]' : 'min-h-[48px]'} flex-1 resize-none" placeholder="${esc(placeholder)}"></textarea>
      <button class="btn-light ${compact ? 'size-11' : 'size-12'} flex-none p-0" aria-label="Send">${icon('send', 'size-5')}</button>
    </form>`;

  const log = $('[data-log]', root);
  const input = $('textarea', root);
  const form = $('[data-form]', root);
  const clearBtn = $('[data-clear]', root);
  const suggest = $('[data-suggest]', root);
  let sending = false;

  const scrollDown = () => { log.scrollTop = log.scrollHeight; };
  const fit = () => { input.style.height = 'auto'; input.style.height = `${Math.min(160, input.scrollHeight + 2)}px`; };

  function sourcesHTML(sources) {
    if (!sources?.length || scope.lesson_id) return '';
    return `<p class="mt-2 flex flex-wrap items-center gap-1.5 text-[12px] text-dim">From your lessons:
      ${sources.slice(0, 8).map((s) => `<a class="rounded-full border border-mist/12 px-2 py-0.5 text-haze hover:text-snow" href="lesson.html?id=${s.lesson_id}">${esc(s.title)}</a>`).join('')}
      ${sources.length > 8 ? `<span>and ${sources.length - 8} more</span>` : ''}</p>`;
  }

  // New messages rise in; the history loaded with the page just appears.
  async function addMessage(m, fresh = false) {
    const el = document.createElement('div');
    if (m.role === 'user') {
      el.className = `bubble-me ${fresh ? 'msg-in' : ''}`;
      el.textContent = m.content;
      log.append(el);
    } else {
      el.className = `max-w-full ${fresh ? 'msg-in' : ''}`;
      el.innerHTML = `<div class="notes notes-sm"></div>${sourcesHTML(m.sources)}`;
      log.append(el);
      await renderMarkdown(el.firstElementChild, m.content);
    }
    return el;
  }

  function setEmpty(empty) {
    clearBtn.classList.toggle('hidden', empty);
    $('[data-empty]', log)?.remove();
    if (empty) log.insertAdjacentHTML('afterbegin', `<p data-empty class="m-auto max-w-[44ch] px-4 text-center text-[14px] leading-6 text-dim">Write in English or Roman Urdu; the answer comes back in the same language.</p>`);
    suggest.innerHTML = empty
      ? suggestions.map((s) => `<button type="button" class="chip text-left whitespace-normal h-auto min-h-[34px] py-1.5">${esc(s)}</button>`).join('')
      : '';
  }

  // The whole reply at once, for a server that does not stream yet (started before this update).
  async function askWhole(text) {
    const res = await api('/chat', { method: 'POST', body: { message: text, ...scope } });
    const el = await addMessage(res.reply, true);
    if (res.notice) el.insertAdjacentHTML('beforeend', `<p class="mt-2 text-[12px] text-amber">${esc(res.notice)}</p>`);
  }

  async function send(text) {
    if (sending || !text.trim()) return;
    sending = true;
    setEmpty(false);
    await addMessage({ role: 'user', content: text }, true);
    input.value = '';
    fit();
    const pending = document.createElement('div');
    pending.className = 'msg-in flex items-start gap-2.5 text-[14px] leading-5 text-haze';
    pending.innerHTML = '<span class="typing mt-1.5 flex-none" aria-hidden="true"><i></i><i></i><i></i></span><span>Thinking</span>';
    log.append(pending);
    scrollDown();
    const started = Date.now();
    const timer = setInterval(() => {
      const s = Math.round((Date.now() - started) / 1000);
      const label = pending.lastElementChild;
      if (label) label.textContent = s < 15 ? `Thinking · ${s} s` : `Thinking · ${s} s. Gemini is slow right now; the answer shows here as soon as it starts.`;
    }, 1000);

    // The answer grows in place. It is drawn at most every few frames, and the log keeps following
    // it unless you have scrolled up to read something.
    let el = null;
    let written = '';
    let frame = 0;
    const draw = () => {
      frame = 0;
      const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
      renderMarkdownQuick(el.firstElementChild, written);
      if (follow) scrollDown();
    };
    const begin = () => {
      pending.remove();
      el = document.createElement('div');
      el.className = 'msg-in max-w-full';
      el.innerHTML = '<div class="notes notes-sm"></div>';
      log.append(el);
    };
    try {
      let done = null;
      try {
        for await (const ev of streamLines('/chat/stream', { body: { message: text, ...scope } })) {
          if (ev.type === 'delta') {
            if (!el) begin();
            written += ev.text;
            frame ||= requestAnimationFrame(draw);
          } else if (ev.type === 'done') done = ev;
          else if (ev.type === 'error') throw new ApiError(502, ev.detail);
        }
      } catch (err) {
        if (!el && (err.status === 404 || err.status === 405)) {
          await askWhole(text);
          pending.remove();
          return;
        }
        throw err;
      }
      if (!done) throw new ApiError(0, 'The answer stopped before it was finished. Please ask again.');
      cancelAnimationFrame(frame);
      if (!el) begin();
      await renderMarkdown(el.firstElementChild, done.reply.content);
      el.insertAdjacentHTML('beforeend', sourcesHTML(done.reply.sources));
      if (done.notice) el.insertAdjacentHTML('beforeend', `<p class="mt-2 text-[12px] text-amber">${esc(done.notice)}</p>`);
    } catch (err) {
      cancelAnimationFrame(frame);
      const box = document.createElement('div');
      box.className = 'rounded-[14px] border border-coral/40 bg-coral/[0.06] px-4 py-3 text-[14px]';
      box.innerHTML = `${esc(err.message)} <button type="button" class="ml-1 underline underline-offset-2">Try again</button>`;
      if (el) renderMarkdownQuick(el.firstElementChild, written);
      (el || pending).after(box);
      pending.remove();
      box.querySelector('button').onclick = () => {
        box.remove();
        el?.remove();
        log.lastElementChild?.remove(); // the question, which send() adds again
        send(text);
      };
    } finally {
      clearInterval(timer);
      sending = false;
      scrollDown();
    }
  }

  fit();
  form.addEventListener('submit', (e) => { e.preventDefault(); send(input.value); });
  input.addEventListener('input', fit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(input.value); }
  });
  suggest.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) send(b.textContent); });
  clearBtn.addEventListener('click', async () => {
    try {
      await api(`/chat/history?${query}`, { method: 'DELETE' });
      log.innerHTML = '';
      setEmpty(true);
    } catch (err) { toast(err.message, 'error'); }
  });

  (async () => {
    try {
      const { messages } = await api(`/chat/history?${query}`);
      for (const m of messages) await addMessage(m);
      setEmpty(!messages.length);
      scrollDown();
    } catch (err) {
      log.innerHTML = `<p class="text-[14px] text-coral">${esc(err.message)}</p>`;
    }
  })();

  return { send, focus: () => input.focus() };
}
