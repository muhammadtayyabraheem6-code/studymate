import { api, auth, download } from '../api.js';
import { THEMES, currentTheme, setTheme } from '../motion.js';
import { fail, logout, refreshShell, reveal, startShell } from '../shell.js';
import { $, busy, esc, fmtDate, icon, modal, pageTop, toast } from '../ui.js';

const page = $('#page');

const section = (title, text, body) => `
  <section class="glass pg-sec grid gap-6 md:grid-cols-[260px_minmax(0,1fr)]">
    <div><h2 class="pg-h3 text-[21px]">${title}</h2><p class="mt-1.5 text-[14px] leading-6 text-haze">${text}</p></div>
    <div class="min-w-0">${body}</div>
  </section>`;

function render(user, health) {
  const ai = health?.ai;
  const aiState = !ai ? 'Unknown'
    : ai.mode === 'mock' ? '<span class="text-amber">Mock mode: placeholder answers, no real AI</span>'
      : ai.ready ? '<span class="text-emerald">Ready</span>' : '<span class="text-coral">Not set up: no API key</span>';
  page.innerHTML = `
    ${pageTop({ kicker: `your account / ${esc(user.name.toLowerCase())} / this device`, title: 'Settings' })}
    <div class="mt-[22px] flex max-w-[980px] flex-col gap-[14px]">
      ${section('Colours', 'The night behind every page and the light on buttons, progress and the current page. Course lines keep their own colours. Saved on this device.', `
        <div class="grid grid-cols-5 gap-3 max-xl:grid-cols-3 max-sm:grid-cols-2" role="radiogroup" aria-label="Colour theme">
          ${THEMES.map((t) => `
            <label class="theme-card">
              <input type="radio" name="theme" value="${t.key}" class="sr-only" ${t.key === currentTheme() ? 'checked' : ''}>
              <span class="theme-preview" data-theme="${t.key}" aria-hidden="true"></span>
              <span class="px-1"><span class="block text-[15px] font-semibold">${t.name}</span><span class="block text-[12px] leading-4 text-haze">${t.text}</span></span>
            </label>`).join('')}
        </div>`)}
      ${section('Profile', `Member since ${fmtDate(user.created_at, { day: 'numeric', month: 'long', year: 'numeric' })}.`, `
        <form id="profile" class="flex flex-col gap-4">
          <div><label class="label" for="p-name">Name</label><input id="p-name" class="field" maxlength="80" value="${esc(user.name)}" required autocomplete="name"></div>
          <div><p class="label">Email</p><p class="text-[15px] text-haze">${esc(user.email)}</p></div>
          <div><button class="btn-light btn-sm">Save name</button></div>
        </form>`)}
      ${section('Password', 'Changing it logs you out on every other device.', `
        <form id="password" class="flex flex-col gap-4">
          <div><label class="label" for="pw-old">Current password</label><input id="pw-old" type="password" class="field" autocomplete="current-password" required></div>
          <div><label class="label" for="pw-new">New password</label><input id="pw-new" type="password" class="field" autocomplete="new-password" minlength="8" required><p class="hint mt-1.5">At least 8 characters.</p></div>
          <div><button class="btn-light btn-sm">Change password</button></div>
        </form>`)}
      ${section('AI', 'StudyMate uses Google Gemini, and Groq when Gemini is busy. The keys and models are set in <code class="font-mono text-[13px]">backend/.env</code> on the computer running the server.', `
        <dl class="grid grid-cols-[140px_minmax(0,1fr)] gap-x-4 gap-y-3 text-[15px] max-sm:grid-cols-1 max-sm:gap-y-1">
          <dt class="text-haze">Status</dt><dd class="max-sm:mb-2">${aiState}</dd>
          <dt class="text-haze">Gemini</dt><dd class="max-sm:mb-2"><span class="font-mono text-[14px]">${esc([ai?.model, ...(ai?.fallbacks || [])].filter(Boolean).join(', ') || '–')}</span><span class="block text-[13px] text-haze">${ai?.key_set ? 'Key set' : 'No key'}</span></dd>
          <dt class="text-haze">Groq, the backup</dt><dd class="max-sm:mb-2"><span class="font-mono text-[14px]">${esc([ai?.groq?.model, ...(ai?.groq?.fallbacks || [])].filter(Boolean).join(', ') || '–')}</span><span class="block text-[13px] text-haze">${ai?.groq?.problem ? esc(ai.groq.problem) : ai?.groq?.key_set ? 'Key set' : 'No key, so there is no backup'}</span></dd>
          <dt class="text-haze">Asked first</dt><dd>${ai?.first === 'groq' ? 'Groq' : 'Gemini'}</dd>
        </dl>
        <p class="hint mt-4 leading-5">To add Groq, paste a free key from console.groq.com after <code class="font-mono">GROQ_API_KEY=</code> in backend/.env and restart the server. <code class="font-mono">python check_gemini.py</code> in the backend folder tests both keys.</p>`)}
      ${section('Your data', 'Everything you made, as one JSON file: courses, outlines, lessons with notes, flashcards, quizzes and chats.', `
        <button type="button" class="btn-ghost btn-sm" data-export>${icon('download', 'size-4')}Download my data</button>`)}
      ${section('Sessions', 'You stay logged in on this browser for two weeks.', `
        <div class="flex flex-wrap gap-2">
          <button type="button" class="btn-ghost btn-sm" data-logout-here>${icon('logout', 'size-4')}Log out</button>
          <button type="button" class="btn-ghost btn-sm" data-logout-all>Log out on all other devices</button>
        </div>`)}
      ${section('Delete account', 'Removes your account and everything in it from this computer. This cannot be undone.', `
        <button type="button" class="btn-danger btn-sm" data-delete>${icon('trash', 'size-4')}Delete my account</button>`)}
    </div>`;
  reveal();
}

// A new theme spreads out from where you clicked (or from the card, when chosen with the keyboard).
let pointer = null;
page.addEventListener('pointerdown', (e) => { if (e.target.closest('.theme-card')) pointer = { x: e.clientX, y: e.clientY }; });
page.addEventListener('change', (e) => {
  if (e.target.name !== 'theme') return;
  const r = e.target.closest('.theme-card').getBoundingClientRect();
  setTheme(e.target.value, pointer || { x: r.left + r.width / 2, y: r.top + r.height / 2 });
  pointer = null;
});

page.addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = e.target.querySelector('button');
  if (e.target.id === 'profile') {
    const name = $('#p-name').value.trim();
    if (!name) return toast('Enter your name.', 'error');
    busy(button, true, 'Saving');
    try { await api('/auth/me', { method: 'PATCH', body: { name } }); await refreshShell(); toast('Name saved.', 'success'); } catch (err) { toast(err.message, 'error'); }
    busy(button, false);
  }
  if (e.target.id === 'password') {
    const current = $('#pw-old').value;
    const next = $('#pw-new').value;
    if (next.length < 8) return toast('The new password needs at least 8 characters.', 'error');
    busy(button, true, 'Changing');
    try {
      const res = await api('/auth/password', { method: 'POST', body: { current_password: current, new_password: next } });
      auth.set(res.token);
      e.target.reset();
      toast('Password changed. Other devices are logged out.', 'success');
    } catch (err) { toast(err.message, 'error'); }
    busy(button, false);
  }
});

page.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if ('export' in t.dataset) {
    busy(t, true, 'Preparing');
    try { await download('/export', `studymate-export-${new Date().toISOString().slice(0, 10)}.json`); } catch (err) { toast(err.message, 'error'); }
    busy(t, false);
  }
  if ('logoutHere' in t.dataset) logout();
  if ('logoutAll' in t.dataset) {
    try {
      const res = await api('/auth/logout-all', { method: 'POST' });
      auth.set(res.token);
      toast('Every other device is logged out.', 'success');
    } catch (err) { toast(err.message, 'error'); }
  }
  if ('delete' in t.dataset) {
    const d = modal({
      title: 'Delete your account?',
      body: `<form class="flex flex-col gap-4">
        <p class="text-[15px] leading-6 text-haze">All your courses, lessons, flashcards, quiz results and chats will be deleted. Download your data first if you want to keep anything.</p>
        <div><label class="label" for="del-pw">Type your password to confirm</label><input id="del-pw" type="password" class="field" autocomplete="current-password" required></div>
        <div class="flex justify-end gap-2"><button type="button" class="btn-ghost btn-sm" data-cancel>Cancel</button><button class="btn-danger btn-sm">Delete everything</button></div>
      </form>`,
    });
    $('[data-cancel]', d).onclick = () => d.close();
    $('form', d).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        await api('/auth/me', { method: 'DELETE', body: { password: $('#del-pw', d).value } });
        auth.clear();
        location.href = '../';
      } catch (err) { toast(err.message, 'error'); }
    });
  }
});

try {
  const home = await startShell('settings');
  const health = await api('/health', { withAuth: false }).catch(() => null);
  render(home.user, health);
} catch (err) {
  if (err?.status !== 401) fail(err);
}
