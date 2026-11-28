// Where you stopped in each lesson, kept in this browser (localStorage): the tab, the notes language,
// the section you were in and how far down the notes you have read. The lesson page saves it as you
// read and opens there next time; Home and the Library show how much of a lesson you have read.
const key = (id) => `studymate.read.${id}`;

/** { tab, lang, h, dy, section, fraction, furthest, at } or null. */
export function readingOf(id) {
  try { return JSON.parse(localStorage.getItem(key(id)) || 'null'); } catch { return null; }
}

export function saveReading(id, patch) {
  const next = { ...(readingOf(id) || {}), ...patch, at: Date.now() };
  try { localStorage.setItem(key(id), JSON.stringify(next)); } catch { /* full or private mode */ }
  return next;
}

/** How much of the notes you have scrolled through, 0 to 100. */
export function readPercent(id) {
  const r = readingOf(id);
  return r ? Math.round(Math.min(1, Math.max(0, r.furthest || 0)) * 100) : 0;
}

const TOP = 140; // a line this far below the top of the window counts as "where you are"

/** The heading you are under and how far you are towards the next one, so the spot survives a new window width. */
export function spotIn(article) {
  const heads = [...article.querySelectorAll('h1, h2, h3, h4')];
  const box = article.getBoundingClientRect();
  const fraction = Math.min(1, Math.max(0, (TOP - box.top) / Math.max(1, box.height)));
  const seen = Math.min(1, Math.max(0, (innerHeight - box.top) / Math.max(1, box.height)));
  let h = -1;
  heads.forEach((el, i) => { if (el.getBoundingClientRect().top <= TOP) h = i; });
  let dy = 0;
  if (h >= 0) {
    const top = heads[h].getBoundingClientRect().top;
    const end = h + 1 < heads.length ? heads[h + 1].getBoundingClientRect().top : box.bottom;
    dy = Math.min(1, Math.max(0, (TOP - top) / Math.max(1, end - top)));
  }
  return { h, dy, fraction, seen, section: h >= 0 ? heads[h].textContent.trim().slice(0, 90) : '' };
}

/** Scroll the window back to a saved spot in the notes. Returns false when there is nothing to go back to. */
export function scrollToSpot(article, spot) {
  if (!spot || (spot.fraction || 0) < 0.02) return false;
  const heads = [...article.querySelectorAll('h1, h2, h3, h4')];
  const box = article.getBoundingClientRect();
  let y;
  if (spot.h >= 0 && heads[spot.h]) {
    const top = heads[spot.h].getBoundingClientRect().top;
    const end = spot.h + 1 < heads.length ? heads[spot.h + 1].getBoundingClientRect().top : box.bottom;
    y = top + (spot.dy || 0) * (end - top);
  } else {
    y = box.top + spot.fraction * box.height;
  }
  window.scrollTo({ top: Math.max(0, scrollY + y - TOP), behavior: 'instant' });
  return true;
}
