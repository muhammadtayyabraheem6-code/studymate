// Parts of the Night desk design that several pages share (Home, Courses, a course page, Review):
//   topicLine()    a course as a line of dots, one per topic: lit when finished, half lit when
//                  started, the next one pulses; the track fills up to the next topic.
//   fitLabels()    keeps the label under the next dot inside its line.
//   openSections() sections marked .hm-opn open one after another as they scroll into view, and
//                  their numbers ([data-count]) count up once. The fill and dots light up then.
import { countUp, reduced } from './motion.js';
import { esc } from './ui.js';

const WORD = { done: 'done', started: 'started', todo: 'not started' };

/**
 * topics: [{ title, status }] in teaching order. name and covered describe the line for screen
 * readers; today marks the course whose next topic is the one to study now; delay staggers
 * several lines. Returns '' when there are no topics.
 */
export function topicLine(topics, { name = '', covered = 0, today = false, delay = 0 } = {}) {
  const n = topics.length;
  if (!n) return '';
  const now = topics.findIndex((t) => t.status === 'todo');
  const dots = topics.map((t, j) => {
    const cls = [t.status === 'done' ? 'ok' : t.status === 'started' ? 'half' : '', j === now ? 'now' : ''].join(' ').trim();
    const d = (0.25 + delay + (j / Math.max(1, now === -1 ? n : now)) * 1.1).toFixed(2);
    return `<i class="${cls}" style="--sd:${d}s" title="${esc(`${j + 1}. ${t.title} (${WORD[t.status] || t.status})`)}"></i>`;
  }).join('');
  const fw = now === -1 ? 100 : n > 1 && now > 0 ? ((now - 0.5) / (n - 1)) * 100 : 0;
  let lab;
  if (now >= 0) {
    const at = n > 1 ? (now / (n - 1)) * 100 : 0;
    const side = at < 22 ? 'start' : at > 78 ? 'end' : '';
    lab = `<span class="hm-lab ${today ? 'today' : ''} ${side}" style="left:${at}%" data-at="${at}">${esc(topics[now].title)}${today ? ', today' : ''}</span>`;
  } else {
    lab = '<span class="hm-lab end" style="left:100%" data-at="100">every topic covered</span>';
  }
  const said = `${name ? `${name}: ` : ''}${covered} of ${n} topics covered${now >= 0 ? `, next is ${topics[now].title}` : ''}`;
  return `
    <div class="hm-line" style="--n:${n}" role="img" aria-label="${esc(said)}">
      <span class="hm-track"></span><span class="hm-fill" style="--fw:${fw}%;--d:${(0.2 + delay).toFixed(2)}s"></span>
      <span class="hm-stops">${dots}</span>${lab}
    </div>`;
}

/** Each line's label sits under its next topic but never runs past either end of the line. */
export function fitLabels(root = document) {
  for (const lab of root.querySelectorAll('.hm-lab[data-at]')) {
    const width = lab.parentElement.clientWidth;
    const w = lab.offsetWidth;
    if (!width || !w) continue;
    const x = Math.max(-7, Math.min(width - w + 7, (Number(lab.dataset.at) / 100) * width - w / 2));
    lab.style.left = '0';
    lab.style.transform = `translateX(${Math.round(x)}px)`;
  }
}
let fitting = 0;
addEventListener('resize', () => { cancelAnimationFrame(fitting); fitting = requestAnimationFrame(() => fitLabels()); });

let opener = null;
/** Opens every .hm-opn inside root as it comes into view (all at once with reduced motion). */
export function openSections(root = document) {
  opener?.disconnect();
  const els = [...root.querySelectorAll('.hm-opn:not(.in)')];
  if (reduced() || !('IntersectionObserver' in window)) { els.forEach((el) => el.classList.add('in', 'opened')); return; }
  opener = new IntersectionObserver((list) => {
    for (const e of list) {
      if (!e.isIntersecting) continue;
      const el = e.target;
      el.classList.add('in');
      opener.unobserve(el);
      countUp(el);
      // Once open, the section stops clipping, so focus rings, menus and shadows at its edges show.
      const done = (ev) => { if (ev.target === el && ev.propertyName === 'clip-path') { el.classList.add('opened'); el.removeEventListener('transitionend', done); } };
      el.addEventListener('transitionend', done);
    }
  }, { rootMargin: '0px 0px -8% 0px' });
  els.forEach((el) => opener.observe(el));
}

/** Lines drawn after the page opened (a redraw): no waiting for a scroll, labels fitted. */
export function settleLines(root = document) {
  fitLabels(root);
  document.fonts?.ready.then(() => fitLabels(root));
}

/** A redraw of a page that is already open: its sections show at once, without opening again. */
export function markOpen(root = document) {
  root.querySelectorAll('.hm-opn').forEach((el) => el.classList.add('in', 'opened'));
}
