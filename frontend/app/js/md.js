// Markdown from the model -> safe HTML, with highlighted code and drawn diagrams.
import { marked } from '../../vendor/marked/marked.esm.js';
import DOMPurify from '../../vendor/dompurify/purify.es.mjs';

marked.setOptions({ gfm: true, breaks: false });

let hljsLoad;
let mermaidLoad;
let diagramCount = 0;

const loadHljs = () => (hljsLoad ||= import('../../vendor/highlight/highlight.min.js').then((m) => m.default));

/** Two #rrggbb colours mixed: t = 0 gives a, t = 1 gives b. */
function mix(a, b, t) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  if (!/^#[0-9a-f]{6}$/i.test(a) || !/^#[0-9a-f]{6}$/i.test(b)) return a;
  const [x, y] = [p(a), p(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

function loadMermaid() {
  mermaidLoad ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '../vendor/mermaid/mermaid.min.js';
    s.onload = () => {
      // Diagrams use the page's own colours (the theme's night and accent, the course lines).
      const css = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
      const ink = css('--color-ink', '#0b0c22');
      const night = css('--color-night', '#16183c');
      const snow = css('--color-snow', '#f5f3ee');
      const haze = css('--color-haze', '#abacc9');
      const accent = css('--color-accent', '#f5c466');
      const [blue, emerald, amber, coral, violet, cyan] = ['blue', 'emerald', 'amber', 'coral', 'violet', 'cyan']
        .map((c) => css(`--color-${c}`, '#888888'));
      const node = mix(night, blue, 0.16);
      window.mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'base',
        fontFamily: 'Archivo, ui-sans-serif, sans-serif',
        themeVariables: {
          darkMode: true,
          background: 'transparent',
          fontSize: '15px',
          primaryColor: node,
          primaryTextColor: snow,
          primaryBorderColor: blue,
          secondaryColor: mix(night, emerald, 0.16),
          secondaryTextColor: snow,
          secondaryBorderColor: emerald,
          tertiaryColor: mix(night, violet, 0.18),
          tertiaryTextColor: snow,
          tertiaryBorderColor: violet,
          lineColor: haze,
          textColor: snow,
          mainBkg: node,
          nodeBorder: blue,
          clusterBkg: mix(ink, night, 0.5),
          titleColor: snow,
          edgeLabelBackground: night,
          actorBkg: node,
          actorBorder: blue,
          actorTextColor: snow,
          signalColor: haze,
          signalTextColor: snow,
          noteBkgColor: mix(night, accent, 0.16),
          noteTextColor: snow,
          noteBorderColor: accent,
          pie1: blue, pie2: emerald, pie3: amber, pie4: coral, pie5: violet, pie6: cyan,
          pieTitleTextColor: snow, pieSectionTextColor: ink, pieLegendTextColor: snow, pieStrokeColor: ink,
        },
      });
      resolve(window.mermaid);
    };
    s.onerror = () => reject(new Error('mermaid failed to load'));
    document.head.append(s);
  });
  return mermaidLoad;
}

function addCopyButton(code) {
  const pre = code.parentElement;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'copy-btn';
  btn.textContent = 'Copy';
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.textContent);
      btn.textContent = 'Copied';
    } catch {
      btn.textContent = 'Select and copy';
    }
    setTimeout(() => { btn.textContent = 'Copy'; }, 1600);
  });
  pre.append(btn);
}

async function drawDiagrams(blocks) {
  let mermaid;
  try {
    mermaid = await loadMermaid();
  } catch {
    return; // the code stays visible as text
  }
  for (const code of blocks) {
    // Models often quote sequence-diagram participants and pie titles; Mermaid would print the quotes.
    const source = code.textContent
      .replace(/^(\s*(?:participant|actor)\s+\S+\s+as\s+)"([^"]*)"\s*$/gm, '$1$2')
      .replace(/^(\s*pie\s+(?:showData\s+)?title\s+)"([^"]*)"\s*$/gm, '$1$2');
    const id = `diagram-${++diagramCount}`;
    try {
      if ((await mermaid.parse(source, { suppressErrors: true })) === false) throw new Error('syntax');
      const { svg } = await mermaid.render(id, source);
      const fig = document.createElement('figure');
      fig.className = 'diagram';
      fig.innerHTML = svg;
      code.parentElement.replaceWith(fig);
    } catch {
      document.getElementById(id)?.remove();
      document.getElementById(`d${id}`)?.remove();
      const note = document.createElement('p');
      note.className = 'hint';
      note.textContent = 'This diagram could not be drawn, so its source is shown instead.';
      code.parentElement.after(note);
    }
  }
}

/** A quick render while an answer is still arriving: safe HTML, no code colours or diagrams yet. */
export function renderMarkdownQuick(el, markdown) {
  el.innerHTML = DOMPurify.sanitize(marked.parse(markdown || ''));
}

/** Render markdown into an element. Safe for model output: everything goes through DOMPurify. */
export async function renderMarkdown(el, markdown) {
  el.innerHTML = DOMPurify.sanitize(marked.parse(markdown || ''));
  el.querySelectorAll('a[href]').forEach((a) => {
    if (/^https?:/i.test(a.getAttribute('href'))) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
  });
  el.querySelectorAll('table').forEach((t) => {
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    t.replaceWith(wrap);
    wrap.append(t);
  });
  const blocks = [...el.querySelectorAll('pre > code')];
  const diagrams = blocks.filter((c) => c.classList.contains('language-mermaid'));
  const code = blocks.filter((c) => !c.classList.contains('language-mermaid'));
  if (code.length) {
    try {
      const hljs = await loadHljs();
      code.forEach((c) => {
        if (!/language-\w/.test(c.className)) c.classList.add('language-plaintext');
        try { hljs.highlightElement(c); } catch { /* unknown language: leave it plain */ }
        addCopyButton(c);
      });
    } catch {
      code.forEach(addCopyButton);
    }
  }
  if (diagrams.length) await drawDiagrams(diagrams);
}

/** Plain-text version of markdown, for previews. */
export function plainText(markdown, limit = 180) {
  const div = document.createElement('div');
  div.innerHTML = DOMPurify.sanitize(marked.parse(markdown || ''));
  div.querySelectorAll('pre, table, h1, h2, h3, blockquote').forEach((n) => n.remove());
  const text = div.textContent.replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}
