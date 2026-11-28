// The semester map: one line per course, one stop per topic.
// Filled stops are done, ringed stops are started, hollow stops are still ahead.
// When it first appears the lines draw themselves and the stops fill in along them (the .map-in rules
// in app.css). Later redraws are instant.
import { badge, colorOf, esc } from './ui.js';

const UNIT_GAP = 0.7; // extra room between units, measured in stops
const STATUS = { done: 'Done', started: 'Started', todo: 'Not started' };

export function semesterMap(container, courses, opts = {}) {
  const {
    resumeTopicId = null,
    resumeHref = null,
    nextTopicId = null,
    href = (course, topic) => `course.html?id=${course.id}#topic-${topic.id}`,
    labels: showLabels = true,
    intro = true,
  } = opts;
  container.classList.add('map', 'relative');
  let frame = 0;
  // The intro runs once. A redraw in the middle of it (the window changed size) carries on from the
  // same moment: --skip shifts every delay back by the time already gone.
  // A short lead lets the panel around the map fade in before the first line starts drawing.
  const lead = 220;
  const born = performance.now();
  if (intro) {
    container.classList.add('map-in');
    setTimeout(() => container.classList.remove('map-in'), 4200 + lead);
  }

  function draw() {
    const W = Math.floor(container.clientWidth);
    if (!W) return;
    container.style.setProperty('--skip', `${Math.round(performance.now() - born) - lead}ms`);
    const narrow = W < 720;
    const labelW = narrow || !showLabels ? 0 : 236;
    const pad = narrow || !showLabels ? 8 : 18;
    const rowH = !showLabels ? 44 : narrow ? 72 : 56;
    const lineY = !showLabels ? 22 : narrow ? 50 : 30;
    const top = showLabels ? 8 : 30; // room for a tag above a lone line

    const rows = courses.map((c) => {
      let pos = 0;
      let unit = null;
      const stops = c.topics.map((t) => {
        if (unit !== null && t.unit_index !== unit) pos += UNIT_GAP;
        unit = t.unit_index;
        return pos++;
      });
      return { c, stops, span: stops.length ? stops[stops.length - 1] : 0 };
    });
    const maxSpan = Math.max(1, ...rows.map((r) => r.span));
    const maxStops = Math.max(1, ...rows.map((r) => r.stops.length));
    const step = Math.min(34, (W - labelW - pad * 2 - 10) / maxSpan);
    const R = Math.max(3, Math.min(6.5, step * 0.28));
    // When the last stop has lit up: the Resume and Next tags pop in then.
    const end = 300 + (rows.length - 1) * 90 + maxStops * 28 + 400;
    // On phones the Resume/Next tags hang below their line, so those rows get extra room.
    const rowTop = [];
    let H = top;
    rows.forEach(({ c }) => {
      rowTop.push(H);
      const tagged = c.topics.some((t) => t.id === resumeTopicId || t.id === nextTopicId);
      H += rowH + (narrow && tagged ? 24 : 0);
    });

    let base = '';
    let lit = '';
    let hits = '';
    let labels = '';
    let extras = '';
    const tags = [];

    rows.forEach(({ c, stops }, k) => {
      const col = colorOf(c).hex;
      const vars = `--c:${col};--k:${k}`;
      const y = rowTop[k] + lineY;
      const x = (p) => labelW + pad + p * step;
      if (showLabels) labels += narrow
        ? `<div class="map-label absolute inset-x-0 flex items-center gap-2.5" style="top:${rowTop[k] + 6}px;--k:${k}">${badge(c)}
             <a href="course.html?id=${c.id}" class="wd-87 min-w-0 flex-1 truncate text-[15px] font-semibold hover:underline">${esc(c.name)}</a>
             <span class="tnum text-[12px] text-haze">${c.topics_covered}/${c.topics_total}</span></div>`
        : `<div class="map-label absolute left-0 flex items-center gap-3" style="top:${y - 20}px;width:${labelW}px;--k:${k}">${badge(c)}
             <span class="min-w-0"><a href="course.html?id=${c.id}" class="wd-87 block truncate text-[15px] leading-5 font-semibold hover:underline">${esc(c.name)}</a>
             <span class="tnum block text-[12px] leading-4 text-haze">${c.topics_covered} of ${c.topics_total} topics</span></span></div>`;

      if (!stops.length) {
        base += `<line x1="${x(0)}" y1="${y}" x2="${W - 12}" y2="${y}" stroke="${col}" stroke-opacity=".3" stroke-width="2" stroke-dasharray="2 7" stroke-linecap="round"/>`;
        labels += `<a href="course.html?id=${c.id}" class="absolute text-[13px] text-haze hover:text-snow" style="left:${x(0) + 6}px;top:${y + 8}px">No outline yet. Open the course to add topics.</a>`;
        return;
      }
      let rowBase = `<line class="ln" pathLength="1" x1="${x(0)}" y1="${y}" x2="${x(stops[stops.length - 1])}" y2="${y}"/>`;
      let rowLit = '';
      let rowHits = '';
      c.topics.forEach((t, i) => {
        const cx = x(stops[i]);
        const on = t.status !== 'todo';
        const st = `style="--i:${i}"`;
        if (i > 0 && on && c.topics[i - 1].status !== 'todo') {
          rowLit += `<line class="ln-lit" pathLength="1" ${st} x1="${x(stops[i - 1])}" y1="${y}" x2="${cx}" y2="${y}"/>`;
        }
        if (t.status === 'done') rowLit += `<circle class="st st-done" ${st} cx="${cx}" cy="${y}" r="${R}"/>`;
        else if (t.status === 'started') rowLit += `<g class="st" ${st}><circle class="st-on" cx="${cx}" cy="${y}" r="${R}"/><circle class="st-core" cx="${cx}" cy="${y}" r="${R * 0.42}"/></g>`;
        else rowBase += `<circle class="st st-off" ${st} cx="${cx}" cy="${y}" r="${R}"/>`;

        if (t.id === resumeTopicId) {
          // A ring that keeps breathing marks where you stopped.
          const s = (R + 4.5) * 2;
          extras += `<span class="map-ping" style="width:${s}px;height:${s}px;left:${cx - s / 2}px;top:${y - s / 2}px;--end:${end}ms"></span>`;
          tags.push({ kind: 'resume', text: `Resume: ${t.title}`, x: cx, y, href: resumeHref || href(c, t) });
        } else if (t.id === nextTopicId) {
          rowBase += `<circle class="st st-next" ${st} cx="${cx}" cy="${y}" r="${R + 4.5}"/>`;
          tags.push({ kind: 'next', text: `Next: ${t.title}`, x: cx, y, href: href(c, t) });
        }
        const label = `${t.title}. ${c.name}, ${t.unit}. ${STATUS[t.status]}.`;
        rowHits += `<a href="${href(c, t)}" aria-label="${esc(label)}" data-tip="${esc(t.title)}" data-sub="${esc(`${t.unit} · ${STATUS[t.status]}`)}" data-x="${cx}" data-y="${y}">
          <circle class="hit" cx="${cx}" cy="${y}" r="${Math.max(R + 5, Math.min(14, step / 2))}"/><circle class="halo" cx="${cx}" cy="${y}" r="${R + 4}"/></a>`;
      });
      base += `<g style="${vars}">${rowBase}</g>`;
      lit += `<g style="${vars}">${rowLit}</g>`;
      hits += `<g style="${vars}">${rowHits}</g>`;
    });

    container.innerHTML = `
      <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="block" role="group" aria-label="Semester map">
        <g>${base}</g><g>${lit}</g><g>${hits}</g>
      </svg>
      ${labels}
      ${extras}
      ${tags.map((t, i) => `<a data-tag="${i}" href="${t.href}" class="map-tag wd-87 absolute rounded-[6px] px-2 py-0.5 text-[12px] leading-4 font-semibold whitespace-nowrap ${t.kind === 'resume' ? 'bg-accent text-on-accent' : 'glass text-snow'}" style="left:0;top:0;visibility:hidden;--end:${end}ms">${esc(t.text)}</a>`).join('')}
      <div data-maptip class="map-tip glass pointer-events-none absolute z-10 max-w-[260px] rounded-[10px] px-3 py-2 text-[13px] leading-5" style="left:0;top:0"></div>`;

    // Tags sit above their stop (below on phones) and never run off the edge.
    tags.forEach((t, i) => {
      const el = container.querySelector(`[data-tag="${i}"]`);
      const w = el.offsetWidth;
      const left = Math.max(0, Math.min(t.x - 12, W - w - 2));
      const topPx = narrow ? t.y + R + 7 : t.y - R - 27;
      el.style.left = `${left}px`;
      el.style.top = `${topPx}px`;
      el.style.transformOrigin = `${Math.min(w, Math.max(0, t.x - left))}px ${narrow ? 'top' : 'bottom'}`;
      el.style.visibility = 'visible';
    });
  }

  const tip = () => container.querySelector('[data-maptip]');
  function showTip(a) {
    const el = tip();
    if (!el) return;
    el.innerHTML = `<p class="font-semibold">${a.dataset.tip}</p><p class="text-[12px] text-haze">${a.dataset.sub}</p>`;
    const x = Number(a.dataset.x);
    const y = Number(a.dataset.y);
    const w = el.offsetWidth;
    el.style.left = `${Math.max(0, Math.min(x - w / 2, container.clientWidth - w))}px`;
    el.style.top = `${y + 14}px`;
    el.dataset.on = '';
  }
  const hideTip = () => { const el = tip(); if (el) delete el.dataset.on; };
  container.addEventListener('pointerover', (e) => { const a = e.target.closest('a[data-tip]'); if (a) showTip(a); });
  container.addEventListener('pointerout', (e) => { if (e.target.closest('a[data-tip]')) hideTip(); });
  container.addEventListener('focusin', (e) => { const a = e.target.closest('a[data-tip]'); if (a) showTip(a); });
  container.addEventListener('focusout', hideTip);

  const ro = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(draw);
  });
  ro.observe(container);
  draw();
  return { redraw: draw, destroy: () => ro.disconnect() };
}
