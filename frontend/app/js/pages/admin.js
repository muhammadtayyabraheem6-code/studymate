// The admin page: who uses StudyMate, how much AI they use, and whether Gemini and Groq are answering.
// The server only answers admins; anyone else is told who the admin is meant to be.
import { api, tzOffset } from '../api.js';
import { openSections } from '../lines.js';
import { fail, startShell } from '../shell.js';
import { $, busy, confirmBox, emptyState, esc, fmtDate, icon, pageTop, plural, timeAgo, toast } from '../ui.js';

const page = $('#page');

// One colour per AI, kept everywhere on the page. Checked for colour-blind readers against the dark
// panels of every theme (scripts/validate_palette.js in the dataviz guide).
const COLOR = { gemini: '#4a8fe6', groq: '#dc7a2f', mock: 'rgb(var(--tint) / 0.42)' };
const NAME = { gemini: 'Gemini', groq: 'Groq', mock: 'Mock' };
const TASK = {
  study_set: 'Lesson', outline: 'Outline', syllabus: 'Outline from a syllabus', classify: 'Filing',
  transcribe: 'Recording', image_text: 'Text from a photo', pdf_text: 'Scanned PDF', explain: 'Roman Urdu',
  tutor: 'Tutor', check: 'Check',
};
const STATE = {
  working: ['Answering', 'good'],
  busy: ['Busy', 'warn'],
  key: ['Key problem', 'bad'],
  offline: ['Cannot reach it', 'bad'],
  error: ['Failing', 'bad'],
  off: ['Not set up', 'off'],
  unused: ['No requests yet', 'off'],
  mock: ['Mock mode', 'warn'],
};
const PLOT_H = 150;

const state = { overview: null, users: null, calls: [], q: '', failedOnly: false, checks: {}, limit: 12 };

/* ---------------- pieces ---------------- */

function top(o) {
  const t = o.totals;
  return pageTop({
    kicker: `only admins can open this page / ${plural(t.users, 'account')} / ${NAME[o.ai.first].toLowerCase()} asked first`,
    title: 'Admin',
    sub: 'Who uses StudyMate, how much AI they use, and whether Gemini and Groq are answering.',
    actions: `<button type="button" class="btn-light btn-sm" data-check-now>${icon('bolt', 'size-4')}Check both AIs</button>`,
  });
}

function statsHTML(o) {
  const t = o.totals;
  const p = o.ai.providers;
  const today = (k) => p.gemini.today[k] + p.groq.today[k];
  const mockToday = o.ai.mode === 'mock' ? o.ai.days[6].mock : 0;
  const calls = today('calls') + mockToday;
  const stat = (n, label, side) => `
    <div class="hm-stat glass">
      <div><b class="tnum" data-count="${n}">${n.toLocaleString('en')}</b><span class="hm-mono">${label}</span></div>
      <span class="hm-side">${side}</span>
    </div>`;
  return [
    stat(t.users, t.users === 1 ? 'account' : 'accounts', `new this week<br><em>${t.users_new}</em>`),
    stat(t.lessons, t.lessons === 1 ? 'lesson made' : 'lessons made', `this week<br><em>${t.lessons_new}</em>`),
    stat(calls, calls === 1 ? 'AI request today' : 'AI requests today', `answered by Groq<br><em>${p.groq.today.calls - p.groq.today.failed}</em>`),
    stat(today('failed'), 'failed today', `work failed this week<br><em>${t.jobs_failed}</em>`),
  ].join('');
}

function providerHTML(name, o, i) {
  const p = o.ai.providers[name];
  const [word, tone] = STATE[p.state] || STATE.error;
  const models = [p.model, ...(p.fallbacks || [])].join(', then ') + (name === 'groq' ? `; ${p.whisper} for recordings` : '');
  let said;
  if (p.state === 'off' && p.problem) {
    said = esc(p.problem);
  } else if (p.state === 'off') {
    said = name === 'groq'
      ? 'No key, so there is no backup. Paste a free key from console.groq.com after <code class="font-mono text-[13px]">GROQ_API_KEY=</code> in backend/.env and restart the server.'
      : 'No key. Paste it after <code class="font-mono text-[13px]">GEMINI_API_KEY=</code> in backend/.env and restart the server.';
  } else if (p.state === 'mock') {
    said = 'Mock mode: placeholder answers, no real AI is asked.';
  } else if (!p.last) {
    said = 'Nothing asked yet.';
  } else {
    const d = p.today;
    const last = p.last_ok_at ? `Last answer ${timeAgo(p.last_ok_at)}${p.last.ok ? `, in ${p.last.seconds.toFixed(1)} s` : ''}.` : 'No answer yet.';
    const day = d.calls
      ? ` Today ${plural(d.calls, 'request')}${d.failed ? `, ${d.failed} failed` : ''}${d.backups ? `, ${d.backups} answered as the backup` : ''}.`
      : ' Nothing asked today.';
    said = last + day;
  }
  const check = state.checks[name];
  // After "Check both AIs" the check's own line says why, so the last failure is not repeated.
  const err = !check && p.last && !p.last.ok && p.state !== 'off'
    ? `<p class="ad-err">${icon('x', 'size-3.5 flex-none')}<span>Last request failed ${timeAgo(p.last.at)}: ${esc(p.last.error || 'no reason given')}</span></p>`
    : '';
  const checkLine = !check ? ''
    : check.ok ? `<span class="text-snow">Answered just now in ${check.seconds.toFixed(1)} s</span> <span class="font-mono text-[12.5px] text-haze">${esc(check.model)}</span>`
      : `<span class="ad-err mt-0!">${icon('x', 'size-3.5 flex-none')}<span>${esc(check.message)}</span></span>`;
  return `
    <article class="ad-prov" aria-labelledby="prov-${name}">
      <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span class="ad-key" style="--c:${COLOR[name]}" aria-hidden="true"></span>
        <h3 id="prov-${name}" class="text-[17px] font-semibold tracking-[-0.01em]">${NAME[name]}</h3>
        <span class="ad-pill" data-tone="${tone}">${word}</span>
        <span class="hm-mono ml-auto">${i === 0 ? 'asked first' : 'answers when the other cannot'}</span>
      </div>
      <p class="mt-2 font-mono text-[12.5px] leading-5 text-haze">${esc(models)}</p>
      <p class="mt-2.5 text-[14px] leading-6">${said}</p>
      ${err}
      <p class="ad-check" aria-live="polite">${checkLine}</p>
    </article>`;
}

function aiHTML(o) {
  const order = o.ai.first === 'groq' ? ['groq', 'gemini'] : ['gemini', 'groq'];
  const ready = (n) => o.ai.mode === 'mock' || o.ai.providers[n].ready;
  const choice = (n) => `<button type="button" class="tab h-8 px-3.5 text-[14px]" role="radio" data-first="${n}"
      aria-selected="${o.ai.first === n}" aria-checked="${o.ai.first === n}" ${ready(n) ? '' : `disabled title="Add ${n === 'groq' ? 'GROQ' : 'GEMINI'}_API_KEY to backend/.env first"`}>${NAME[n]}</button>`;
  return `
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="pg-h3 text-[21px]">The AI</h2>
      <div class="flex items-center gap-2.5">
        <span class="hm-mono">ask first</span>
        <div class="flex gap-1 rounded-full bg-mist/[0.04] p-1" role="radiogroup" aria-label="Which AI to ask first" data-tabs="first">${choice('gemini')}${choice('groq')}</div>
      </div>
    </div>
    <p class="mt-1.5 max-w-[60ch] text-[14px] leading-6 text-haze">The other one answers when the first is busy, out of its limit or stuck. Photos and scanned PDFs always go to Gemini.</p>
    <div class="mt-5 grid gap-3">${order.map((n, i) => providerHTML(n, o, i)).join('')}</div>`;
}

function niceTop(n) {
  if (n <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(n));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((v) => v >= n);
}

const dayName = (iso, i) => (i === 6 ? 'today' : new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short' }));
const dayDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
// Under a column: the day of the month, and the month only where there is room for it.
const dayShort = (iso) => {
  const d = new Date(`${iso}T00:00:00`);
  return `${d.getDate()}<span class="ad-mon"> ${d.toLocaleDateString('en-GB', { month: 'short' })}</span>`;
};

function weekHTML(o) {
  const days = o.ai.days;
  const series = ['gemini', 'groq', ...(o.ai.mode === 'mock' ? ['mock'] : [])];
  const sum = (d) => series.reduce((n, s) => n + d[s], 0);
  const answered = days.reduce((n, d) => n + sum(d), 0);
  const failed = days.reduce((n, d) => n + d.failed, 0);
  const top = niceTop(Math.max(...days.map(sum), 1));
  const ticks = [0, top / 2, top];
  const cols = days.map((d, i) => {
    const shown = series.filter((s) => d[s] > 0);
    const segs = shown.map((s, k) => `<span class="ad-seg${k === shown.length - 1 ? ' end' : ''}" style="--c:${COLOR[s]};height:${Math.max(2, Math.round((d[s] / top) * PLOT_H) - (k ? 2 : 0))}px"></span>`).join('');
    const label = `${dayName(d.day, i)} ${dayDate(d.day)}: ${series.map((s) => `${d[s]} ${NAME[s]}`).join(', ')}, ${d.failed} failed`;
    return `<button type="button" class="ad-col" data-day="${i}" aria-label="${esc(label)}"><span class="ad-stack">${segs}</span></button>`;
  }).join('');
  const legend = series.map((s) => `<span><i style="--c:${COLOR[s]}"></i>${NAME[s]}</span>`).join('')
    + `<span class="fail">${icon('x', 'size-3.5')}failed</span>`;
  const tasks = o.ai.tasks.length
    ? `<ul class="ad-tasks mt-2">${o.ai.tasks.map((t) => `
        <li><span>${esc(TASK[t.task] || t.task)}</span>
          <span class="font-mono text-[12.5px] text-haze">${plural(t.calls, 'request')}${t.seconds ? `, about ${t.seconds < 10 ? t.seconds.toFixed(1) : Math.round(t.seconds)} s each` : ''}${t.failed ? `, <span class="text-[color-mix(in_oklab,var(--color-coral)_82%,var(--color-snow))]">${t.failed} failed</span>` : ''}</span></li>`).join('')}</ul>`
    : '<p class="mt-2 text-[14px] text-haze">Nothing yet.</p>';
  return `
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <h2 class="pg-h3 text-[21px]">AI requests this week</h2>
      <span class="hm-mono">${answered.toLocaleString('en')} answered, ${failed.toLocaleString('en')} failed</span>
    </div>
    <div class="ad-legend mt-3">${legend}</div>
    <div class="ad-chart mt-4" style="--h:${PLOT_H}px">
      <div class="ad-ticks" aria-hidden="true">${ticks.map((v) => `<span style="bottom:${(v / top) * 100}%">${v.toLocaleString('en')}</span>`).join('')}</div>
      <div>
        <div class="ad-plot">
          ${ticks.slice(1).map((v) => `<span class="ad-line" style="bottom:${(v / top) * 100}%"></span>`).join('')}
          <div class="ad-cols">${cols}</div>
        </div>
        <div class="ad-days" aria-hidden="true">${days.map((d, i) => `
          <span class="${i === 6 ? 'today' : ''}"><b>${dayName(d.day, i)}</b>${dayShort(d.day)}${d.failed ? `<br><span class="fail">${icon('x', 'size-3')}${d.failed}</span>` : ''}</span>`).join('')}
        </div>
      </div>
      <div class="ad-tip" role="tooltip" id="ad-tip"></div>
    </div>
    <table class="sr-only">
      <caption>AI requests per day, last seven days</caption>
      <thead><tr><th scope="col">Day</th>${series.map((s) => `<th scope="col">${NAME[s]}</th>`).join('')}<th scope="col">Failed</th></tr></thead>
      <tbody>${days.map((d, i) => `<tr><th scope="row">${dayName(d.day, i)} ${dayDate(d.day)}</th>${series.map((s) => `<td>${d[s]}</td>`).join('')}<td>${d.failed}</td></tr>`).join('')}</tbody>
    </table>
    <h3 class="mt-7 text-[15px] font-semibold">What it was asked for</h3>
    ${tasks}`;
}

function peopleRows() {
  const list = state.users.users;
  if (!list.length) return `<tr><td colspan="7" class="py-6 text-haze">No account matches “${esc(state.q)}”.</td></tr>`;
  return list.map((p) => {
    const tags = [p.is_you ? 'you' : '', p.is_admin ? 'admin' : ''].filter(Boolean).map((t) => `<span class="ad-tag">${t}</span>`).join('')
      + (p.blocked ? '<span class="ad-tag bad">blocked</span>' : '');
    const acts = p.is_you || p.is_admin ? '<span class="hm-mono">no actions</span>' : `
      ${p.blocked
        ? `<button type="button" class="btn-quiet btn-xs" data-unblock="${p.id}">Unblock</button>`
        : `<button type="button" class="btn-quiet btn-xs" data-block="${p.id}">Block</button>`}
      <button type="button" class="btn-quiet btn-xs text-coral!" data-del="${p.id}">Delete</button>`;
    return `
      <tr class="${p.blocked ? 'is-blocked' : ''}">
        <td data-label="Account"><div class="font-semibold">${esc(p.name)}${tags}</div><div class="ad-mail">${esc(p.email)}</div></td>
        <td data-label="Joined">${fmtDate(p.created_at, { day: 'numeric', month: 'short', year: 'numeric' })}</td>
        <td data-label="Last seen">${p.last_seen_at ? timeAgo(p.last_seen_at) : 'never'}</td>
        <td class="num" data-label="Courses">${p.courses}</td>
        <td class="num" data-label="Lessons">${p.lessons}</td>
        <td class="num" data-label="AI this week">${p.ai_week}</td>
        <td class="ad-acts">${acts}</td>
      </tr>`;
  }).join('');
}

function peopleHTML(o) {
  const why = o.admins_by === 'list'
    ? 'Admins are the emails after <code class="font-mono">ADMIN_EMAILS=</code> in backend/.env.'
    : 'You are the admin because yours is the oldest account. To choose admins yourself, list their emails after <code class="font-mono">ADMIN_EMAILS=</code> in backend/.env.';
  return `
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 class="pg-h3 text-[21px]">Accounts</h2>
        <p class="mt-1 text-[14px] leading-6 text-haze">A blocked account is logged out everywhere and cannot log in until you unblock it.</p>
      </div>
      <label class="relative w-[min(320px,100%)]">
        <span class="sr-only">Search accounts by name or email</span>
        ${icon('search', 'pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-dim')}
        <input id="ad-q" class="field h-10 pl-10 text-[14px]" type="search" placeholder="Search by name or email" value="${esc(state.q)}" autocomplete="off">
      </label>
    </div>
    <div class="mt-4 overflow-x-auto">
      <table class="ad-table">
        <thead><tr><th scope="col">Account</th><th scope="col">Joined</th><th scope="col">Last seen</th><th scope="col" class="num">Courses</th><th scope="col" class="num">Lessons</th><th scope="col" class="num">AI this week</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody id="ad-people">${peopleRows()}</tbody>
      </table>
    </div>
    <p class="hint mt-4 leading-5">${why}</p>`;
}

function callRows() {
  if (!state.calls.length) return `<p class="py-4 text-[14px] text-haze">${state.failedOnly ? 'No failed requests.' : 'No AI requests yet.'}</p>`;
  const more = state.calls.length >= state.limit && state.limit < 200
    ? '<button type="button" class="btn-ghost btn-sm mt-3" data-more>Show older requests</button>' : '';
  return `<ol>${state.calls.map((c) => `
    <li class="ad-call">
      <span class="ad-when" title="${esc(new Date(c.at).toLocaleString('en-GB'))}">${timeAgo(c.at)}</span>
      <span class="ad-what"><b class="font-semibold">${esc(TASK[c.task] || c.task)}</b> <span class="text-haze">for ${c.user ? esc(c.user.name) : 'no account'}</span></span>
      <span class="ad-model"><span class="ad-key" style="--c:${COLOR[c.provider] || COLOR.mock}"></span><span>${esc(c.model || NAME[c.provider] || c.provider)}</span>${c.backup ? '<span class="flex-none text-dim">as the backup</span>' : ''}${c.shortened ? '<span class="flex-none text-dim">shortened</span>' : ''}</span>
      <span class="ad-secs tnum">${c.seconds.toFixed(1)} s</span>
      ${c.ok ? '' : `<p class="ad-err">${icon('x', 'size-3.5 flex-none')}<span>${esc(c.error || 'Failed.')}</span></p>`}
    </li>`).join('')}</ol>${more}`;
}

function callsHTML() {
  return `
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="pg-h3 text-[21px]">Latest AI requests</h2>
      <div class="flex gap-1 rounded-full bg-mist/[0.04] p-1" role="group" aria-label="Which requests" data-tabs="calls">
        <button type="button" class="tab h-8 px-3.5 text-[14px]" data-only="all" aria-selected="${!state.failedOnly}">All</button>
        <button type="button" class="tab h-8 px-3.5 text-[14px]" data-only="failed" aria-selected="${state.failedOnly}">Only failed</button>
      </div>
    </div>
    <div id="ad-calls" class="mt-2">${callRows()}</div>`;
}

function render() {
  const o = state.overview;
  page.innerHTML = `
    ${top(o)}
    <div class="mt-[22px] flex flex-col gap-[14px]">
      <div id="ad-stats" class="hm-stats ad-stats hm-opn">${statsHTML(o)}</div>
      <div class="ad-two">
        <section id="ad-ai" class="glass pg-sec hm-opn" aria-label="The AI">${aiHTML(o)}</section>
        <section id="ad-week" class="glass pg-sec hm-opn" aria-label="AI requests this week">${weekHTML(o)}</section>
      </div>
      <section class="glass pg-sec hm-opn" aria-label="Accounts">${peopleHTML(o)}</section>
      <section class="glass pg-sec hm-opn" aria-label="Latest AI requests">${callsHTML()}</section>
    </div>`;
  openSections(page);
}

/** Redraw what the AI parts show, without opening the sections again. */
function redrawAI() {
  const o = state.overview;
  $('#ad-stats').innerHTML = statsHTML(o);
  $('#ad-ai').innerHTML = aiHTML(o);
  $('#ad-week').innerHTML = weekHTML(o);
  const kicker = page.querySelector('.pg-kicker');
  if (kicker) kicker.outerHTML = top(o).match(/<p class="pg-kicker">[\s\S]*?<\/p>/)[0];
}

/* ---------------- the tooltip on the week ---------------- */

function showTip(col) {
  const tip = $('#ad-tip');
  const o = state.overview;
  if (!tip || !o) return;
  const i = Number(col.dataset.day);
  const d = o.ai.days[i];
  const series = ['gemini', 'groq', ...(o.ai.mode === 'mock' ? ['mock'] : [])];
  tip.replaceChildren();
  const head = document.createElement('p');
  head.textContent = `${dayName(d.day, i)}, ${dayDate(d.day)}`;
  tip.append(head);
  const row = (value, label, color) => {
    const r = document.createElement('div');
    const b = document.createElement('b');
    b.textContent = String(value);
    const key = document.createElement('i');
    key.style.setProperty('--c', color);
    const name = document.createElement('span');
    name.textContent = label;
    r.append(b, key, name);
    tip.append(r);
  };
  series.forEach((s) => row(d[s], NAME[s], COLOR[s]));
  row(d.failed, 'failed', 'var(--color-coral)');
  // Beside the column (right of it, or left near the edge), level with the top of its bar, so the
  // bar it describes stays in sight.
  const chart = tip.parentElement.getBoundingClientRect();
  const box = col.getBoundingClientRect();
  const stack = col.querySelector('.ad-stack').getBoundingClientRect();
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  const right = box.right - chart.left + 6;
  const x = right + w <= chart.width ? right : box.left - chart.left - 6 - w;
  const barTop = (stack.height ? stack.top : box.bottom) - chart.top;
  tip.style.left = `${Math.max(0, x)}px`;
  tip.style.top = `${Math.min(Math.max(0, barTop - h / 2), Math.max(0, chart.height - h))}px`;
  tip.classList.add('on');
}
const hideTip = () => $('#ad-tip')?.classList.remove('on');

/* ---------------- loading and acting ---------------- */

async function loadOverview() {
  state.overview = await api(`/admin/overview?tz_offset=${tzOffset()}`);
}
async function loadUsers() {
  state.users = await api(`/admin/users?q=${encodeURIComponent(state.q)}`);
}
async function loadCalls() {
  state.calls = (await api(`/admin/ai-calls?limit=${state.limit}${state.failedOnly ? '&failed=true' : ''}`)).calls;
}

async function refreshPeople() {
  await Promise.all([loadUsers(), loadOverview()]);
  $('#ad-people').innerHTML = peopleRows();
  $('#ad-stats').innerHTML = statsHTML(state.overview);
}

const personById = (id) => state.users.users.find((p) => p.id === id);

async function checkNow(button) {
  busy(button, true, 'Asking both AIs');
  try {
    const { results } = await api('/admin/ai-check', { method: 'POST' });
    state.checks = results;
    await Promise.all([loadOverview(), loadCalls()]);
    redrawAI();
    $('#ad-calls').innerHTML = callRows();
    const failed = Object.entries(results).filter(([, r]) => !r.ok && !/No key/.test(r.message)).map(([n]) => NAME[n]);
    toast(failed.length ? `${failed.join(' and ')} did not answer. The reason is under ${failed.length > 1 ? 'each' : 'it'}.` : 'Every AI with a key answered.', failed.length ? 'error' : 'success');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    busy(button, false);
  }
}

async function setFirst(name) {
  if (state.overview.ai.first === name) return;
  try {
    await api('/admin/ai-first', { method: 'PUT', body: { first: name } });
    await loadOverview();
    redrawAI();
    const other = name === 'groq' ? 'Gemini' : 'Groq';
    toast(`${NAME[name]} is asked first now. ${other} answers when it cannot.`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function block(id) {
  const p = personById(id);
  const ok = await confirmBox({
    title: `Block ${p.name}?`,
    message: `${esc(p.name)} is logged out on every device and cannot log in until you unblock the account. Nothing in it is deleted.`,
    confirm: 'Block',
  });
  if (!ok) return;
  try {
    await api(`/admin/users/${id}/block`, { method: 'POST' });
    await refreshPeople();
    toast(`${p.name} is blocked.`, 'success');
  } catch (err) { toast(err.message, 'error'); }
}

async function unblock(id) {
  const p = personById(id);
  try {
    await api(`/admin/users/${id}/unblock`, { method: 'POST' });
    await refreshPeople();
    toast(`${p.name} can log in again.`, 'success');
  } catch (err) { toast(err.message, 'error'); }
}

async function remove(id) {
  const p = personById(id);
  const ok = await confirmBox({
    title: `Delete ${p.name}'s account?`,
    message: `Their courses, lessons, flashcards, quizzes and chats are deleted for good. Their AI requests stay in the totals without a name.`,
    confirm: 'Delete account',
  });
  if (!ok) return;
  try {
    await api(`/admin/users/${id}`, { method: 'DELETE' });
    await refreshPeople();
    toast(`${p.name}'s account is deleted.`, 'success');
  } catch (err) { toast(err.message, 'error'); }
}

let searching = 0;
page.addEventListener('input', (e) => {
  if (e.target.id !== 'ad-q') return;
  clearTimeout(searching);
  searching = setTimeout(async () => {
    state.q = e.target.value.trim();
    try {
      await loadUsers();
      $('#ad-people').innerHTML = peopleRows();
    } catch (err) { toast(err.message, 'error'); }
  }, 250);
});

page.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t || t.disabled) return;
  if (t.matches('[data-check-now]')) checkNow(t);
  else if (t.dataset.first) setFirst(t.dataset.first);
  else if (t.dataset.block) block(Number(t.dataset.block));
  else if (t.dataset.unblock) unblock(Number(t.dataset.unblock));
  else if (t.dataset.del) remove(Number(t.dataset.del));
  else if (t.matches('[data-more]')) {
    state.limit = Math.min(200, state.limit + 30);
    busy(t, true);
    try {
      await loadCalls();
      $('#ad-calls').innerHTML = callRows();
    } catch (err) { busy(t, false); toast(err.message, 'error'); }
  }
  else if (t.dataset.only) {
    const failedOnly = t.dataset.only === 'failed';
    if (failedOnly === state.failedOnly) return;
    state.failedOnly = failedOnly;
    state.limit = 12;
    t.parentElement.querySelectorAll('.tab').forEach((b) => b.setAttribute('aria-selected', String(b === t)));
    try {
      await loadCalls();
      $('#ad-calls').innerHTML = callRows();
    } catch (err) { toast(err.message, 'error'); }
  }
});

for (const [type, on] of [['pointerover', true], ['focusin', true], ['pointerout', false], ['focusout', false]]) {
  page.addEventListener(type, (e) => {
    const col = e.target.closest?.('.ad-col');
    if (!col) return;
    if (on) showTip(col);
    else if (!col.contains(e.relatedTarget)) hideTip();
  });
}

/* ---------------- start ---------------- */

function notAdmin() {
  page.innerHTML = `${pageTop({ kicker: 'admin', title: 'Admin' })}
    <div class="mt-[22px]">${emptyState({
      title: 'This page is for the StudyMate admin.',
      text: 'The admin is the oldest account on this server, or the emails listed after <code class="font-mono">ADMIN_EMAILS=</code> in backend/.env. Log in with that account to see it.',
      action: '<a class="btn-light btn-sm" href="./">Back to Home</a>',
    })}</div>`;
}

async function start() {
  await startShell('admin');
  try {
    await Promise.all([loadOverview(), loadUsers(), loadCalls()]);
  } catch (err) {
    if (err.status === 403) return notAdmin();
    throw err;
  }
  render();
}

start().catch(fail);
