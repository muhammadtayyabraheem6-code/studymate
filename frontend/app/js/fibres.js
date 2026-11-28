// The band at the top of Home: one bundle of glowing fibres per course, drawn with WebGL1.
// Thousands of thin lines are added on top of each other (additive blending), so where fibres cross
// they glow; a blurred copy drawn underneath gives the soft light around them (bloom).
// The course you study next is pinched into one bright knot, in the theme's accent colour.
//
//   const fx = mountFibres(hero, canvas, knot, { bundles: [{ color: '#54a0fe' }, ...], today: 2, band });
//   fx.boost(true)   // the knot beats faster while its notes are being made
//
// band() tells a tall (phone) band where the words end and the buttons begin, as fractions of its
// height, so the fibres run in the gap between them instead of under the words.
//
// It only draws while the band is on screen, and draws one still frame when the system asks for
// less motion. Without WebGL the band keeps its plain background (the host gets class "nogl").
import { reduced } from './motion.js';

const MAX = 8; // bundles drawn; more courses than this share the remaining look
const SEG = 84; // pieces per fibre
const KNOT_T = 0.74; // where along today's bundle the knot sits

// Paths in canvas units: x from 0 to 1 (times the band's aspect), y from 0 (top) to 1 (bottom).
// Wide bands keep the left side quiet for the words; tall (phone) bands use the lower half.
// Path 2 is the one that carries today's knot.
const WIDE = [
  [[-0.05, 0.16], [0.32, 0.02], [0.6, 0.62], [1.05, 0.26]],
  [[-0.05, 0.36], [0.36, 0.74], [0.62, 0.16], [1.05, 0.52]],
  [[-0.05, 0.94], [0.4, 0.98], [0.56, 0.1], [1.05, 0.38]],
  [[-0.05, 0.66], [0.3, 0.36], [0.7, 0.98], [1.05, 0.8]],
  [[-0.05, 0.06], [0.42, 0.44], [0.66, 0.86], [1.05, 0.66]],
  [[-0.05, 0.82], [0.34, 0.58], [0.64, 0.3], [1.05, 0.12]],
  [[-0.05, 0.5], [0.28, 0.9], [0.74, 0.4], [1.05, 0.92]],
  [[-0.05, 0.26], [0.46, 0.16], [0.6, 0.94], [1.05, 0.06]],
];
const TALL = [
  [[-0.1, 0.58], [0.35, 0.52], [0.7, 0.86], [1.1, 0.66]],
  [[-0.1, 0.66], [0.4, 0.86], [0.6, 0.6], [1.1, 0.74]],
  [[-0.1, 0.9], [0.3, 0.92], [0.55, 0.6], [1.1, 0.72]],
  [[-0.1, 0.8], [0.3, 0.66], [0.7, 0.95], [1.1, 0.84]],
  [[-0.1, 0.7], [0.45, 0.62], [0.62, 0.92], [1.1, 0.58]],
  [[-0.1, 0.94], [0.38, 0.7], [0.66, 0.8], [1.1, 0.9]],
  [[-0.1, 0.62], [0.3, 0.8], [0.72, 0.66], [1.1, 0.96]],
  [[-0.1, 0.86], [0.5, 0.56], [0.6, 0.98], [1.1, 0.78]],
];

const VS = `
precision highp float;
attribute float a_t; attribute vec4 a_s; attribute float a_b;
uniform float u_time, u_boost, u_aspect, u_wide, u_top; uniform vec2 u_mouse; uniform vec3 u_acc;
uniform vec2 u_c[${MAX * 4}]; uniform vec3 u_col[${MAX}]; uniform float u_int[${MAX}], u_gt[${MAX}], u_gk[${MAX}], u_sp[${MAX}], u_pin[${MAX}];
varying vec3 v_c; varying float v_a;
vec2 bz(vec2 a,vec2 b,vec2 c,vec2 d,float t){float u=1.-t;return u*u*u*a+3.*u*u*t*b+3.*u*t*t*c+t*t*t*d;}
vec2 dbz(vec2 a,vec2 b,vec2 c,vec2 d,float t){float u=1.-t;return 3.*u*u*(b-a)+6.*u*t*(c-b)+3.*t*t*(d-c);}
void main(){
  int b=int(a_b+.5);
  vec2 p0=u_c[b*4],p1=u_c[b*4+1],p2=u_c[b*4+2],p3=u_c[b*4+3];
  float t=a_t; vec2 c=bz(p0,p1,p2,p3,t); vec2 T=normalize(dbz(p0,p1,p2,p3,t)); vec2 N=vec2(-T.y,T.x);
  float sp=1.+u_boost*1.6;
  float ang=a_s.y+5.*t+u_time*(.22+.3*a_s.z)*sp;
  float wob=sin(t*7.+a_s.z*6.283+u_time*.5)*.25;
  float g=exp(-pow((t-u_gt[b])*8.,2.));
  float pin=u_pin[b];
  float r=u_sp[b]*(a_s.x+wob*.3)*(1.-.62*g*pin);
  vec2 p=c+N*cos(ang)*r+u_mouse*(.012+.028*a_s.x);
  gl_Position=vec4(p.x/u_aspect*2.-1.,1.-p.y*2.,0.,1.);
  float ends=smoothstep(0.,.06,t)*smoothstep(1.,.93,t);
  float pulse=.6+.4*sin(t*22.-u_time*(1.2+a_s.z)*sp+a_s.y*3.);
  float bri=.25+1.3*pow(fract(a_s.z*13.7+a_s.y*.37),5.);
  float xm=smoothstep(.28*u_aspect,.66*u_aspect,p.x), ym=smoothstep(u_top-.04,u_top+.12,p.y);
  v_a=ends*pulse*bri*u_int[b]*(1.+g*u_gk[b]*(1.+u_boost*1.2))*(.16+.84*mix(ym,xm,u_wide));
  v_c=mix(u_col[b],u_acc,g*pin);
}`;
const FS = 'precision mediump float; varying vec3 v_c; varying float v_a; void main(){gl_FragColor=vec4(v_c*v_a,1.);}';
const QVS = 'attribute vec2 a_q; varying vec2 v_uv; void main(){v_uv=a_q*.5+.5; gl_Position=vec4(a_q,0.,1.);}';
const BLUR = `precision mediump float; uniform sampler2D u_tex; uniform vec2 u_dir; varying vec2 v_uv;
void main(){vec3 s=texture2D(u_tex,v_uv).rgb*.227;
s+=texture2D(u_tex,v_uv+u_dir*1.385).rgb*.316; s+=texture2D(u_tex,v_uv-u_dir*1.385).rgb*.316;
s+=texture2D(u_tex,v_uv+u_dir*3.231).rgb*.07; s+=texture2D(u_tex,v_uv-u_dir*3.231).rgb*.07; gl_FragColor=vec4(s,1.);}`;
const COPY = 'precision mediump float; uniform sampler2D u_tex; uniform float u_k; varying vec2 v_uv; void main(){gl_FragColor=vec4(texture2D(u_tex,v_uv).rgb*u_k,1.);}';

/** '#c5f04a' or '#abc' -> [r, g, b] from 0 to 1. */
function rgb(hex, fallback = [0.77, 0.94, 0.29]) {
  const m = String(hex || '').trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return fallback;
  const h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
}

export function mountFibres(host, canvas, knot, { bundles = [], today = -1, band = null } = {}) {
  const none = { boost() {}, destroy() {}, relayout() {} };
  const gl = canvas.getContext('webgl', { antialias: true, alpha: false, preserveDrawingBuffer: false });
  if (!gl) { host.classList.add('nogl'); return none; }

  const list = bundles.slice(0, MAX);
  if (!list.length) list.push({ color: '#54a0fe' }, { color: '#3add9e' }, { color: '#b58bf9' });
  const NB = list.length;
  const hasKnot = today >= 0 && today < NB;
  // Today's bundle takes the path made for the knot; the others take the rest in order.
  const order = [];
  for (let i = 0, k = 0; i < NB; i++) {
    if (hasKnot && i === today) order.push(2);
    else { if (hasKnot && k === 2) k++; order.push(k++); }
  }
  const PER = innerWidth < 760 ? Math.round(46 * Math.min(1, 5 / NB)) : Math.round(80 * Math.min(1, 6 / NB));

  const sh = (type, src) => {
    const o = gl.createShader(type);
    gl.shaderSource(o, src);
    gl.compileShader(o);
    if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o));
    return o;
  };
  const prog = (v, f) => {
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, v));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, f));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  };

  let raf = 0;
  let visible = true;
  let alive = true;
  let boostTarget = 0;
  const ro = new ResizeObserver(() => resize());
  const io = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    cancelAnimationFrame(raf);
    if (visible && alive) raf = requestAnimationFrame(frame);
  });
  let resize = () => {};
  let frame = () => {};

  try {
    const pF = prog(VS, FS);
    const pB = prog(QVS, BLUR);
    const pC = prog(QVS, COPY);
    const loc = (p, n) => gl.getUniformLocation(p, n);

    // Every fibre gets its own radius, angle, speed and brightness, the same on every visit.
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const verts = new Float32Array(NB * PER * SEG * 2 * 6);
    let o = 0;
    for (let b = 0; b < NB; b++) {
      for (let f = 0; f < PER; f++) {
        const s = [Math.sqrt(rnd()), rnd() * 6.283, rnd(), rnd()];
        for (let j = 0; j < SEG; j++) {
          for (const t of [j / SEG, (j + 1) / SEG]) {
            verts[o++] = t; verts[o++] = s[0]; verts[o++] = s[1]; verts[o++] = s[2]; verts[o++] = s[3]; verts[o++] = b;
          }
        }
      }
    }
    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    const qb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, qb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    const target = () => ({ t: gl.createTexture(), fb: gl.createFramebuffer(), w: 2, h: 2 });
    const A = target();
    const B = target();
    const size = (T, w, h) => {
      T.w = w; T.h = h;
      gl.bindTexture(gl.TEXTURE_2D, T.t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, T.t, 0);
    };

    // Colours come from the page, so the band follows the colour theme.
    const css = getComputedStyle(host);
    const accent = rgb(css.getPropertyValue('--color-accent'));
    const ink = rgb(css.getPropertyValue('--color-ink'), [0.024, 0.031, 0.027]);
    const cols = new Float32Array(MAX * 3);
    list.forEach((b, i) => cols.set(rgb(b.color, [0.33, 0.63, 1]), i * 3));
    const others = 0.2 * Math.min(1, 3.5 / Math.max(1, NB - 1));
    const ints = new Float32Array(MAX); const gts = new Float32Array(MAX); const gks = new Float32Array(MAX);
    const sps = new Float32Array(MAX); const pins = new Float32Array(MAX);
    for (let i = 0; i < NB; i++) {
      const isToday = hasKnot && i === today;
      ints[i] = isToday ? 0.62 : others;
      gts[i] = isToday ? KNOT_T : 0.48 + ((i * 0.137) % 0.18);
      gks[i] = isToday ? 2.2 : 0.6;
      sps[i] = isToday ? 0.1 : 0.07;
      pins[i] = isToday ? 1 : 0;
    }

    let W = 2; let H = 2; let aspect = 1; let top = 0.5;
    const ctrl = new Float32Array(MAX * 8);
    const layout = () => {
      const wide = aspect > 1.3;
      // Tall bands: the paths are drawn for y from .5 to 1 and moved into the gap band() reports.
      let lo = 0.5; let hi = 1;
      if (!wide && band) {
        const b = band();
        if (b && Number.isFinite(b.top) && Number.isFinite(b.bottom) && b.bottom > b.top) { lo = b.top; hi = b.bottom; }
      }
      top = wide ? 0.5 : lo;
      const fit = (y) => (wide ? y : lo + ((y - 0.5) / 0.5) * (hi - lo));
      const paths = wide ? WIDE : TALL;
      for (let i = 0; i < NB; i++) {
        paths[order[i]].forEach(([x, y], k) => { ctrl[(i * 4 + k) * 2] = x * aspect; ctrl[(i * 4 + k) * 2 + 1] = fit(y); });
      }
      if (!knot) return;
      if (!hasKnot) { knot.hidden = true; return; }
      // The "today" ring sits on the knot: the point at KNOT_T along today's path.
      const q = paths[2]; const t = KNOT_T; const u = 1 - t;
      const at = (d) => u * u * u * q[0][d] + 3 * u * u * t * q[1][d] + 3 * u * t * t * q[2][d] + t * t * t * q[3][d];
      knot.hidden = false;
      knot.style.setProperty('--kx', `${at(0) * 100}%`);
      knot.style.setProperty('--ky', `${fit(at(1)) * 100}%`);
    };

    resize = () => {
      const r = host.getBoundingClientRect();
      const dpr = Math.min(devicePixelRatio || 1, 1.5);
      W = Math.max(2, Math.round(r.width * dpr));
      H = Math.max(2, Math.round(r.height * dpr));
      aspect = r.width / Math.max(1, r.height);
      canvas.width = W; canvas.height = H;
      size(A, Math.max(2, W >> 2), Math.max(2, H >> 2));
      size(B, Math.max(2, W >> 2), Math.max(2, H >> 2));
      layout();
      if (reduced()) requestAnimationFrame(frame); // one still frame at the new size
    };

    let mx = 0; let my = 0; let sx = 0; let sy = 0; let boost = 0;
    const move = (e) => { const r = host.getBoundingClientRect(); mx = (e.clientX - r.left) / r.width - 0.5; my = (e.clientY - r.top) / r.height - 0.5; };
    const leave = () => { mx = 0; my = 0; };
    host.addEventListener('pointermove', move);
    host.addEventListener('pointerleave', leave);

    const draw = (time, gain) => {
      gl.useProgram(pF);
      gl.bindBuffer(gl.ARRAY_BUFFER, vb);
      const aT = gl.getAttribLocation(pF, 'a_t'); const aS = gl.getAttribLocation(pF, 'a_s'); const aB = gl.getAttribLocation(pF, 'a_b');
      gl.enableVertexAttribArray(aT); gl.vertexAttribPointer(aT, 1, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(aS); gl.vertexAttribPointer(aS, 4, gl.FLOAT, false, 24, 4);
      gl.enableVertexAttribArray(aB); gl.vertexAttribPointer(aB, 1, gl.FLOAT, false, 24, 20);
      gl.uniform1f(loc(pF, 'u_time'), time);
      gl.uniform1f(loc(pF, 'u_wide'), aspect > 1.3 ? 1 : 0);
      gl.uniform1f(loc(pF, 'u_boost'), boost);
      gl.uniform1f(loc(pF, 'u_aspect'), aspect);
      gl.uniform1f(loc(pF, 'u_top'), top);
      gl.uniform2f(loc(pF, 'u_mouse'), sx * 0.06, sy * 0.06);
      gl.uniform3fv(loc(pF, 'u_acc'), accent);
      gl.uniform2fv(loc(pF, 'u_c'), ctrl);
      gl.uniform3fv(loc(pF, 'u_col'), cols);
      gl.uniform1fv(loc(pF, 'u_int'), ints.map((v) => v * gain));
      gl.uniform1fv(loc(pF, 'u_gt'), gts);
      gl.uniform1fv(loc(pF, 'u_gk'), gks);
      gl.uniform1fv(loc(pF, 'u_sp'), sps);
      gl.uniform1fv(loc(pF, 'u_pin'), pins);
      gl.drawArrays(gl.LINES, 0, NB * PER * SEG * 2);
      gl.disableVertexAttribArray(aS); gl.disableVertexAttribArray(aB);
    };
    const quad = (p) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, qb);
      const a = gl.getAttribLocation(p, 'a_q');
      gl.enableVertexAttribArray(a);
      gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    frame = (now) => {
      if (!alive) return;
      const time = (reduced() ? 4000 : now) / 1000;
      sx += (mx - sx) * 0.06; sy += (my - sy) * 0.06; boost += (boostTarget - boost) * 0.04;
      // 1. the fibres, small, into A; 2. blur A both ways twice; 3. the blur, then the sharp fibres on top
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, A.fb); gl.viewport(0, 0, A.w, A.h);
      gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
      draw(time, 0.7);
      gl.disable(gl.BLEND);
      gl.useProgram(pB); gl.uniform1i(loc(pB, 'u_tex'), 0); gl.activeTexture(gl.TEXTURE0);
      for (let k = 0; k < 2; k++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, B.fb); gl.viewport(0, 0, B.w, B.h); gl.bindTexture(gl.TEXTURE_2D, A.t);
        gl.uniform2f(loc(pB, 'u_dir'), (1 + k) / A.w, 0); quad(pB);
        gl.bindFramebuffer(gl.FRAMEBUFFER, A.fb); gl.viewport(0, 0, A.w, A.h); gl.bindTexture(gl.TEXTURE_2D, B.t);
        gl.uniform2f(loc(pB, 'u_dir'), 0, (1 + k) / A.h); quad(pB);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);
      gl.clearColor(ink[0], ink[1], ink[2], 1); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(pC); gl.uniform1i(loc(pC, 'u_tex'), 0); gl.uniform1f(loc(pC, 'u_k'), 1.0);
      gl.bindTexture(gl.TEXTURE_2D, A.t); quad(pC);
      draw(time, 0.5);
      if (!reduced() && visible) raf = requestAnimationFrame(frame);
    };

    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); alive = false; cancelAnimationFrame(raf); host.classList.add('nogl'); });
    ro.observe(host);
    resize();
    io.observe(host);
    raf = requestAnimationFrame(frame);

    return {
      relayout() { layout(); if (reduced()) requestAnimationFrame(frame); },
      boost(on) {
        boostTarget = on ? 1 : 0;
        if (reduced()) requestAnimationFrame(frame);
      },
      destroy() {
        alive = false;
        cancelAnimationFrame(raf);
        ro.disconnect(); io.disconnect();
        host.removeEventListener('pointermove', move);
        host.removeEventListener('pointerleave', leave);
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      },
    };
  } catch (err) {
    console.warn('StudyMate fibres:', err);
    ro.disconnect(); io.disconnect();
    host.classList.add('nogl');
    return none;
  }
}
