import { api, auth } from '../api.js';
import { mountFibres } from '../fibres.js';
import { wordmark } from '../icons.js';
import { initMotion, replay } from '../motion.js';
import { $, COLORS, busy, icon, params } from '../ui.js';

// Log in and sign up. On wide screens the left side has the landing page's glowing fibres, one
// bundle per course colour, running between the name at the top and the words at the bottom.
const page = $('#page');
page.innerHTML = `
  <section id="band" class="login-band relative hidden flex-col justify-between overflow-hidden p-12 lg:flex">
    <canvas id="fx" aria-hidden="true"></canvas>
    <a href="../" id="band-top" class="relative flex w-fit items-center gap-2.5">${wordmark('size-9', 'text-[23px]')}</a>
    <div id="band-words" class="relative max-w-[560px]">
      <p class="pg-kicker">notes, flashcards and a quiz from every lecture</p>
      <h1 class="pg-h1 mt-3 text-[clamp(42px,4.4vw,62px)]">Your semester, <span class="pg-it">untangled.</span></h1>
      <p class="pg-sub text-[17px] leading-7">Log in to see what is next, review today's cards, and ask questions across all your notes.</p>
    </div>
  </section>
  <section class="flex items-center justify-center px-6 py-10 max-sm:px-4">
    <div class="w-full max-w-[430px]">
      <a href="../" class="mb-10 flex items-center gap-2.5 lg:hidden">${wordmark('size-9', 'text-[23px]')}</a>
      <div class="glass enter rounded-[26px] p-8 max-sm:p-6">
        <div class="flex gap-1 rounded-full bg-mist/[0.04] p-1" role="tablist" aria-label="Account" data-tabs="account">
          <button type="button" role="tab" class="tab flex-1" data-mode="login">Log in</button>
          <button type="button" role="tab" class="tab flex-1" data-mode="signup">Create account</button>
        </div>
        <h2 id="heading" class="pg-h2 mt-7 text-[30px]"></h2>
        <p id="subheading" class="mt-2 text-[15px] text-haze"></p>
        <form id="form" class="mt-6 flex flex-col gap-4" novalidate>
          <div data-signup>
            <label class="label" for="name">Your name</label>
            <input id="name" name="name" class="field" autocomplete="name" maxlength="80">
          </div>
          <div>
            <label class="label" for="email">Email</label>
            <input id="email" name="email" type="email" class="field" autocomplete="email" maxlength="254" required>
          </div>
          <div>
            <label class="label" for="password">Password</label>
            <div class="relative">
              <input id="password" name="password" type="password" class="field pr-20" maxlength="200" required>
              <button type="button" id="reveal" class="btn-quiet btn-xs absolute top-1/2 right-1.5 -translate-y-1/2">Show</button>
            </div>
            <p data-signup class="hint mt-1.5">At least 8 characters.</p>
          </div>
          <p id="error" role="alert" class="hidden rounded-[12px] border border-coral/45 bg-coral/[0.07] px-4 py-2.5 text-[14px] leading-5"></p>
          <button id="submit" class="btn-light mt-1 w-full"></button>
        </form>
      </div>
      <p class="mt-6 text-center text-[14px] text-haze"><a href="../" class="hover:text-snow">${icon('back', 'mr-1 inline size-4 align-[-3px]')}Back to the StudyMate home page</a></p>
    </div>
  </section>`;

// The fibres only on screens wide enough to show the left side.
if (matchMedia('(min-width: 1024px)').matches) {
  const band = $('#band');
  mountFibres(band, $('#fx'), null, {
    bundles: ['blue', 'emerald', 'amber', 'coral', 'violet'].map((k) => ({ color: COLORS[k].hex })),
    band: () => {
      const box = band.getBoundingClientRect();
      const top = ($('#band-top').getBoundingClientRect().bottom - box.top + 40) / box.height;
      const bottom = ($('#band-words').getBoundingClientRect().top - box.top - 16) / box.height;
      return { top: Math.max(0.12, top), bottom: Math.min(0.8, Math.max(top + 0.25, bottom)) };
    },
  });
}

let mode = location.hash === '#signup' ? 'signup' : 'login';
const form = $('#form');
const error = $('#error');

function setMode(next) {
  mode = next;
  document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === mode)));
  document.querySelectorAll('[data-signup]').forEach((el) => el.classList.toggle('hidden', mode !== 'signup'));
  $('#heading').textContent = mode === 'signup' ? 'Create your account.' : 'Welcome back.';
  $('#subheading').textContent = mode === 'signup' ? 'One account keeps all your courses and notes together.' : 'Log in with the email you signed up with.';
  $('#submit').textContent = mode === 'signup' ? 'Create account' : 'Log in';
  $('#password').autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
  document.title = `${mode === 'signup' ? 'Create account' : 'Log in'} · StudyMate`;
  history.replaceState(null, '', `${location.pathname}${location.search}${mode === 'signup' ? '#signup' : ''}`);
  error.classList.add('hidden');
}

document.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
$('#reveal').addEventListener('click', (e) => {
  const input = $('#password');
  input.type = input.type === 'password' ? 'text' : 'password';
  e.currentTarget.textContent = input.type === 'password' ? 'Show' : 'Hide';
});

function destination() {
  const next = params.get('next') || '';
  return next.startsWith('/app/') && !next.startsWith('/app/login') ? next : './';
}

function showError(message) {
  error.textContent = message;
  error.classList.remove('hidden');
  replay(error, 'shake');
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#name').value.trim();
  const email = $('#email').value.trim();
  const password = $('#password').value;
  if (mode === 'signup' && !name) return showError('Enter your name.');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return showError('Enter a valid email address.');
  if (mode === 'signup' && password.length < 8) return showError('Your password needs at least 8 characters.');
  if (!password) return showError('Enter your password.');
  error.classList.add('hidden');
  const button = $('#submit');
  busy(button, true, mode === 'signup' ? 'Creating your account' : 'Logging in');
  try {
    const body = mode === 'signup' ? { name, email, password } : { email, password };
    const res = await api(`/auth/${mode}`, { method: 'POST', body, withAuth: false });
    auth.set(res.token);
    location.replace(destination());
  } catch (err) {
    busy(button, false);
    showError(err.message);
  }
});

setMode(mode);
initMotion();
// The landing page's sign-up box sends the email along (login.html?email=...#signup).
const given = (params.get('email') || '').trim();
if (given && given.length <= 254) $('#email').value = given;
$(mode === 'signup' ? '#name' : '#email').focus();

// Already logged in on this browser? Go straight to the app.
if (auth.token) {
  fetch('/api/auth/me', { headers: { Authorization: `Bearer ${auth.token}` } })
    .then((r) => (r.ok ? location.replace(destination()) : auth.clear()))
    .catch(() => { /* server down: the form will say so on submit */ });
}
