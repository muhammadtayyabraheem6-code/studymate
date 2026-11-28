// StudyMate landing page: the fibres (WebGL), the sections that open as you scroll, and sign up.
// A plain script loaded at the end of the page, so everything it needs is already there.
{
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (s, r = document) => r.querySelector(s);

/* header: slides away while scrolling down, comes back when scrolling stops */
const top = $('#top');
let lastY = scrollY, idle = 0;
addEventListener('scroll', () => {
  const y = scrollY;
  if (y > 90 && y > lastY + 2) top.classList.add('hide');
  else if (y < lastY - 2) top.classList.remove('hide');
  lastY = y;
  clearTimeout(idle);
  idle = setTimeout(() => top.classList.remove('hide'), 380);
}, { passive: true });

/* reveal in rhythm */
const io = new IntersectionObserver((list) => {
  for (const e of list) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
}, { rootMargin: '0px 0px -8% 0px' });
document.querySelectorAll('.rv, .dash, .ring').forEach((el) => io.observe(el));

/* course line: the sample outline of Design and Analysis of Algorithms */
const units = [['foundations', 3], ['divide and conquer', 4], ['greedy', 4], ['dynamic programming', 4], ['graphs', 5]];
let k = 0;
$('#units').innerHTML = units.map(([name, n]) => {
  let dots = '';
  for (let j = 0; j < n; j++, k++) dots += `<i class="${k < 6 ? 'ok' : k === 6 ? 'now' : ''}"></i>`;
  return `<div class="unit" style="--n:${n}" title="${name}"><div class="ds">${dots}</div></div>`;
}).join('');

/* flashcard */
const fc = $('#fc');
const flip = () => fc.classList.toggle('flip');
fc.addEventListener('click', flip);
fc.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });

/* hero panel: wires between the nodes, drawn from where the nodes really are */
const graph = $('#graph'), wires = $('#wires');
const drawWires = () => {
  const g = graph.getBoundingClientRect();
  const at = (n) => graph.querySelector(`[data-n="${n}"]`).getBoundingClientRect();
  const link = (a, b) => {
    const A = at(a), B = at(b);
    const side = B.left > A.right - 4;
    let d;
    if (side) {
      const x1 = A.right - g.left, y1 = A.top + A.height / 2 - g.top, x2 = B.left - g.left, y2 = B.top + B.height / 2 - g.top, m = (x2 - x1) / 2;
      d = `M${x1} ${y1}C${x1 + m} ${y1} ${x2 - m} ${y2} ${x2} ${y2}`;
    } else {
      const x1 = A.left + A.width / 2 - g.left, y1 = A.bottom - g.top, x2 = B.left + B.width / 2 - g.left, y2 = B.top - g.top, m = (y2 - y1) / 2;
      d = `M${x1} ${y1}C${x1} ${y1 + m} ${x2} ${y2 - m} ${x2} ${y2}`;
    }
    return d;
  };
  const pairs = [['src', 'topic', ''], ['topic', 'o1', ''], ['topic', 'o2', ''], ['topic', 'o3', 'fast']];
  wires.innerHTML = pairs.map(([a, b, c]) => { const d = link(a, b); return `<path class="base" d="${d}"/><path class="flow ${c}" d="${d}"/>`; }).join('');
};
const wro = new ResizeObserver(drawWires);
wro.observe(graph);

/* hero panel follows the mouse a little */
const panel = $('#panel');
if (!reduce && matchMedia('(pointer: fine)').matches) {
  addEventListener('pointermove', (e) => {
    if (innerWidth < 980) return;
    const x = e.clientX / innerWidth - 0.5, y = e.clientY / innerHeight - 0.5;
    panel.style.setProperty('--ry', `${-9 + x * 7}deg`);
    panel.style.setProperty('--rx', `${3 - y * 5}deg`);
  }, { passive: true });
}

/* lime panel opens while its section scrolls past; the last words decode once */
const ex = $('.expand'), exPanel = $('#exPanel'), exIn = $('#exIn'), scr = $('#scr');
let decoded = false;
const decode = () => {
  decoded = true;
  const text = scr.textContent, glyphs = 'abcdefghijklmnopqrstuvwxyz';
  const t0 = performance.now(), dur = 900;
  const step = (now) => {
    const p = Math.min(1, (now - t0) / dur), keep = Math.floor(p * text.length);
    scr.textContent = text.split('').map((ch, i) => (i < keep || ch === ' ' || ch === '.') ? ch : glyphs[(Math.random() * 26) | 0]).join('');
    if (p < 1) requestAnimationFrame(step); else scr.textContent = text;
  };
  if (reduce) return;
  requestAnimationFrame(step);
};
const openPanel = () => {
  const r = ex.getBoundingClientRect();
  const span = r.height - innerHeight;
  const p = Math.max(0, Math.min(1, -r.top / (span * 0.7)));
  const e = 1 - Math.pow(1 - p, 3);
  exPanel.style.setProperty('--cy', `${(1 - e) * 44}%`);
  exPanel.style.setProperty('--cx', `${(1 - e) * 46}%`);
  exIn.style.setProperty('--o', Math.max(0, (e - 0.55) / 0.45).toFixed(3));
  if (e > 0.85 && !decoded) decode();
};
addEventListener('scroll', openPanel, { passive: true });
addEventListener('resize', openPanel);
openPanel();

/* numbers count up once */
const nio = new IntersectionObserver((list) => {
  for (const e of list) {
    if (!e.isIntersecting) continue;
    nio.unobserve(e.target);
    const to = +e.target.dataset.to, suf = e.target.dataset.suffix || '', t0 = performance.now();
    if (reduce) continue;
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / 1400), v = Math.round(to * (1 - Math.pow(1 - p, 3)));
      e.target.textContent = v.toLocaleString() + suf;
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}, { threshold: 0.5 });
document.querySelectorAll('.n-v').forEach((el) => nio.observe(el));

/* sign up: the app's sign-up page, with the email already filled in */
$('#join').addEventListener('submit', (e) => {
  e.preventDefault();
  const email = $('#email').value.trim();
  location.href = `app/login.html${email ? `?email=${encodeURIComponent(email)}` : ''}#signup`;
});

/* someone already logged in gets one button into the app instead of "Log in" and "Get started" */
try {
  if (localStorage.getItem('studymate.token')) {
    document.querySelectorAll('[data-out]').forEach((a) => { a.hidden = true; });
    document.querySelectorAll('[data-in]').forEach((a) => { a.hidden = false; });
  }
} catch (err) { /* storage blocked: keep the sign-up buttons */ }

/* ---------- the fibres: WebGL, hundreds of hair-thin lines with a soft bloom ---------- */
const cv = $('#fx');
const gl = cv.getContext('webgl', { antialias: true, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
if (!gl) { document.documentElement.classList.add('nogl'); }
else {
  const small = innerWidth < 760;
  const FIB = small ? 150 : 280, SEG = small ? 70 : 96;
  const VS = `
attribute float a_t; attribute vec4 a_s;
uniform float u_time, u_aspect, u_spread, u_flare, u_twist, u_gain, u_flat;
uniform vec3 u_p0, u_p1, u_p2, u_p3; uniform vec2 u_rot;
varying vec3 v_c; varying float v_a;
vec3 bz(float t){float u=1.-t;return u*u*u*u_p0+3.*u*u*t*u_p1+3.*u*t*t*u_p2+t*t*t*u_p3;}
vec3 dbz(float t){float u=1.-t;return 3.*u*u*(u_p1-u_p0)+6.*u*t*(u_p2-u_p1)+3.*t*t*(u_p3-u_p2);}
void main(){
  float t=a_t; vec3 c=bz(t); vec3 T=normalize(dbz(t));
  vec3 up=abs(T.y)>.92?vec3(1.,0.,0.):vec3(0.,1.,0.);
  vec3 N=normalize(cross(T,up)); vec3 B=cross(T,N);
  float ang=a_s.y+u_twist*t+u_time*(.12+.2*a_s.z);
  float wob=sin(t*8.+a_s.z*6.283+u_time*.6)*.22;
  float e=abs(t-.5)*2.;
  float r=u_spread*(a_s.x+wob*.35)*(1.+u_flare*e*e);
  vec3 p=c+N*cos(ang)*r+B*sin(ang)*r*u_flat;
  float cy=cos(u_rot.x),sy=sin(u_rot.x); p=vec3(cy*p.x+sy*p.z,p.y,-sy*p.x+cy*p.z);
  float cx=cos(u_rot.y),sx=sin(u_rot.y); p=vec3(p.x,cx*p.y-sx*p.z,sx*p.y+cx*p.z);
  float z=p.z+3.2;
  gl_Position=vec4(p.x*2.2/z/u_aspect,p.y*2.2/z,0.,1.);
  float ends=smoothstep(0.,.14,t)*smoothstep(1.,.8,t);
  float pulse=.55+.45*sin(t*24.-u_time*(1.4+a_s.z)+a_s.y*3.);
  float near=clamp(1.7-z*.36,.3,1.25);
  float bri=.22+1.5*pow(fract(a_s.z*13.7+a_s.y*.37),5.);
  v_a=ends*pulse*near*bri*(.55+.45*(1.-a_s.x))*u_gain;
  vec3 lime=vec3(.77,.94,.29),yel=vec3(.95,.99,.62),cyan=vec3(.33,.82,.86),blue=vec3(.3,.48,.95);
  float h=a_s.w;
  v_c=h<.55?mix(yel,lime,h/.55):(h<.82?mix(lime,cyan,(h-.55)/.27):mix(cyan,blue,(h-.82)/.18));
}`;
  const FS = `precision mediump float; varying vec3 v_c; varying float v_a; void main(){gl_FragColor=vec4(v_c*v_a,1.);}`;
  const DUST_VS = `
attribute vec4 a_d; uniform float u_time, u_aspect, u_gain; uniform vec2 u_rot; varying float v_a;
void main(){
  vec3 p=vec3(a_d.x+sin(u_time*.05+a_d.w*6.)*.08,a_d.y+mod(u_time*.02*(.5+a_d.w),3.)-1.5,a_d.z);
  p.y=mod(p.y+1.6,3.2)-1.6;
  float cy=cos(u_rot.x),sy=sin(u_rot.x); p=vec3(cy*p.x+sy*p.z,p.y,-sy*p.x+cy*p.z);
  float z=p.z+3.2; gl_Position=vec4(p.x*2.2/z/u_aspect,p.y*2.2/z,0.,1.);
  gl_PointSize=(1.2+2.2*a_d.w)*2.2/z*1.4; v_a=(.15+.5*a_d.w)*u_gain;
}`;
  const DUST_FS = `precision mediump float; varying float v_a; void main(){vec2 q=gl_PointCoord-.5; float d=1.-smoothstep(.1,.5,length(q)); gl_FragColor=vec4(vec3(.86,.96,.66)*d*v_a,1.);}`;
  const QUAD_VS = `attribute vec2 a_q; varying vec2 v_uv; void main(){v_uv=a_q*.5+.5; gl_Position=vec4(a_q,0.,1.);}`;
  const BLUR_FS = `precision mediump float; uniform sampler2D u_tex; uniform vec2 u_dir; varying vec2 v_uv;
void main(){vec3 s=texture2D(u_tex,v_uv).rgb*.227;
s+=texture2D(u_tex,v_uv+u_dir*1.385).rgb*.316; s+=texture2D(u_tex,v_uv-u_dir*1.385).rgb*.316;
s+=texture2D(u_tex,v_uv+u_dir*3.231).rgb*.07; s+=texture2D(u_tex,v_uv-u_dir*3.231).rgb*.07;
gl_FragColor=vec4(s,1.);}`;
  const COPY_FS = `precision mediump float; uniform sampler2D u_tex; uniform float u_k; varying vec2 v_uv; void main(){gl_FragColor=vec4(texture2D(u_tex,v_uv).rgb*u_k,1.);}`;

  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const prog = (vs, fs) => { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; };
  try {
    const pFib = prog(VS, FS), pDust = prog(DUST_VS, DUST_FS), pBlur = prog(QUAD_VS, BLUR_FS), pCopy = prog(QUAD_VS, COPY_FS);
    const U = (p) => new Proxy({}, { get: (o, n) => o[n] || (o[n] = gl.getUniformLocation(p, n)) });
    const uF = U(pFib), uD = U(pDust), uB = U(pBlur), uC = U(pCopy);

    /* fibre geometry: each segment as two vertices, one draw call for everything */
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const verts = new Float32Array(FIB * SEG * 2 * 5);
    let o = 0;
    for (let f = 0; f < FIB; f++) {
      const s = [Math.sqrt(rnd()), rnd() * 6.283, rnd(), Math.pow(rnd(), 1.4)];
      for (let j = 0; j < SEG; j++) for (const t of [j / SEG, (j + 1) / SEG]) { verts[o++] = t; verts[o++] = s[0]; verts[o++] = s[1]; verts[o++] = s[2]; verts[o++] = s[3]; }
    }
    const fibBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, fibBuf); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    const DUST = small ? 160 : 320, dust = new Float32Array(DUST * 4);
    for (let d = 0; d < DUST; d++) { dust[d * 4] = (rnd() - .5) * 6; dust[d * 4 + 1] = (rnd() - .5) * 3.2; dust[d * 4 + 2] = (rnd() - .5) * 2.4; dust[d * 4 + 3] = rnd(); }
    const dustBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, dustBuf); gl.bufferData(gl.ARRAY_BUFFER, dust, gl.STATIC_DRAW);
    const quadBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    /* two small targets for the bloom */
    const target = () => { const t = gl.createTexture(), fb = gl.createFramebuffer(); return { t, fb, w: 0, h: 0 }; };
    const A = target(), Bt = target();
    const size = (T, w, h) => {
      T.w = w; T.h = h;
      gl.bindTexture(gl.TEXTURE_2D, T.t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.bindFramebuffer(gl.FRAMEBUFFER, T.fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, T.t, 0);
    };
    let W = 0, H = 0, aspect = 1;
    const resize = () => {
      const dpr = Math.min(devicePixelRatio || 1, small ? 1.25 : 1.5);
      W = Math.round(innerWidth * dpr); H = Math.round(innerHeight * dpr); aspect = innerWidth / innerHeight;
      cv.width = W; cv.height = H;
      size(A, Math.max(2, W >> 2), Math.max(2, H >> 2)); size(Bt, Math.max(2, W >> 2), Math.max(2, H >> 2));
    };
    resize(); addEventListener('resize', resize);

    /* the stream's shape at points down the page: fanned out, then bundled into one thick line, then flowing on */
    const POSES = [
      { at: 0, p: [[0.3, -2.05, 0.6], [-0.95, -0.25, 0.3], [1.2, 0.35, -0.6], [3.2, 1.65, -0.8]], spread: .44, flare: 1.9, twist: 2.4, gain: 1.15, sharp: 1, flat: .4 },
      { at: .14, p: [[0.5, -2.0, 0.3], [2.6, -0.7, -0.3], [1.5, 1.5, -1.0], [-0.6, 2.05, -0.4]], spread: .15, flare: .7, twist: 3.4, gain: .85, sharp: .85, flat: .6 },
      { at: .34, p: [[-3.0, -1.35, 0.2], [-0.9, 1.0, -0.6], [0.7, -1.0, -0.2], [3.0, 1.15, -0.6]], spread: .3, flare: 1.4, twist: 3.6, gain: .45, sharp: .5, flat: .5 },
      { at: .62, p: [[-3.1, -0.5, 0], [-1.0, 0.45, -0.5], [1.0, -0.75, -0.5], [3.1, 0.3, 0]], spread: .32, flare: .9, twist: 2.2, gain: .3, sharp: .55, flat: .35 },
      { at: 1, p: [[-3.1, -1.25, 0], [-1.0, -0.6, -0.4], [1.0, -1.45, -0.4], [3.1, -0.85, 0]], spread: .26, flare: 1.3, twist: 2.8, gain: .36, sharp: .6, flat: .45 },
    ];
    const ease = (x) => x * x * (3 - 2 * x);
    const pose = (s) => {
      let i = 0; while (i < POSES.length - 2 && s > POSES[i + 1].at) i++;
      const a = POSES[i], b = POSES[i + 1], u = ease(Math.max(0, Math.min(1, (s - a.at) / (b.at - a.at))));
      const L = (x, y) => x + (y - x) * u;
      const narrow = aspect < .8, xs = Math.max(.42, Math.min(1.05, aspect / 1.78));
      const dy = narrow ? -0.35 * (1 - Math.min(1, s / .14)) : 0;
      return {
        p: a.p.map((v, k) => [L(v[0], b.p[k][0]) * xs, L(v[1], b.p[k][1]) + dy, L(v[2], b.p[k][2])]),
        spread: L(a.spread, b.spread) * (narrow ? .7 : 1), flare: L(a.flare, b.flare), twist: L(a.twist, b.twist),
        gain: L(a.gain, b.gain) * (narrow ? .85 : 1), sharp: L(a.sharp, b.sharp), flat: L(a.flat, b.flat),
      };
    };

    let mx = 0, my = 0, rx = 0, ry = 0, sNow = 0;
    addEventListener('pointermove', (e) => { mx = e.clientX / innerWidth - .5; my = e.clientY / innerHeight - .5; }, { passive: true });
    const progress = () => Math.max(0, Math.min(1, scrollY / Math.max(1, document.documentElement.scrollHeight - innerHeight)));

    const drawFibres = (P, time, gain) => {
      gl.useProgram(pFib);
      gl.bindBuffer(gl.ARRAY_BUFFER, fibBuf);
      const aT = gl.getAttribLocation(pFib, 'a_t'), aS = gl.getAttribLocation(pFib, 'a_s');
      gl.enableVertexAttribArray(aT); gl.vertexAttribPointer(aT, 1, gl.FLOAT, false, 20, 0);
      gl.enableVertexAttribArray(aS); gl.vertexAttribPointer(aS, 4, gl.FLOAT, false, 20, 4);
      gl.uniform1f(uF.u_time, time); gl.uniform1f(uF.u_aspect, aspect); gl.uniform1f(uF.u_spread, P.spread);
      gl.uniform1f(uF.u_flare, P.flare); gl.uniform1f(uF.u_twist, P.twist); gl.uniform1f(uF.u_gain, gain * P.gain); gl.uniform1f(uF.u_flat, P.flat);
      gl.uniform3fv(uF.u_p0, P.p[0]); gl.uniform3fv(uF.u_p1, P.p[1]); gl.uniform3fv(uF.u_p2, P.p[2]); gl.uniform3fv(uF.u_p3, P.p[3]);
      gl.uniform2f(uF.u_rot, rx, ry);
      gl.drawArrays(gl.LINES, 0, FIB * SEG * 2);
      gl.disableVertexAttribArray(aS);
    };
    const quad = (p) => { gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf); const a = gl.getAttribLocation(p, 'a_q'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); };

    const frame = (now) => {
      const time = now / 1000;
      sNow += (progress() - sNow) * (reduce ? 1 : .08);
      rx += (mx * .22 - rx) * .05; ry += (my * .12 - ry) * .05;
      const P = pose(sNow);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      /* 1. fibres into the small target, blurred twice for the glow */
      gl.bindFramebuffer(gl.FRAMEBUFFER, A.fb); gl.viewport(0, 0, A.w, A.h); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
      drawFibres(P, time, .95);
      gl.disable(gl.BLEND);
      gl.useProgram(pBlur); gl.uniform1i(uB.u_tex, 0); gl.activeTexture(gl.TEXTURE0);
      for (let pass = 0; pass < 2; pass++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, Bt.fb); gl.viewport(0, 0, Bt.w, Bt.h); gl.bindTexture(gl.TEXTURE_2D, A.t); gl.uniform2f(uB.u_dir, (1 + pass) / A.w, 0); quad(pBlur);
        gl.bindFramebuffer(gl.FRAMEBUFFER, A.fb); gl.viewport(0, 0, A.w, A.h); gl.bindTexture(gl.TEXTURE_2D, Bt.t); gl.uniform2f(uB.u_dir, 0, (1 + pass) / A.h); quad(pBlur);
      }
      /* 2. the screen: dark ground, the glow, then the sharp fibres and dust on top */
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);
      gl.clearColor(6 / 255, 8 / 255, 7 / 255, 1); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(pCopy); gl.uniform1i(uC.u_tex, 0); gl.uniform1f(uC.u_k, 1.25); gl.bindTexture(gl.TEXTURE_2D, A.t); quad(pCopy);
      drawFibres(P, time, .62 * P.sharp);
      gl.useProgram(pDust); gl.bindBuffer(gl.ARRAY_BUFFER, dustBuf);
      const aD = gl.getAttribLocation(pDust, 'a_d'); gl.enableVertexAttribArray(aD); gl.vertexAttribPointer(aD, 4, gl.FLOAT, false, 0, 0);
      gl.uniform1f(uD.u_time, time); gl.uniform1f(uD.u_aspect, aspect); gl.uniform1f(uD.u_gain, .6); gl.uniform2f(uD.u_rot, rx, ry);
      gl.drawArrays(gl.POINTS, 0, DUST);
      if (!reduce) raf = requestAnimationFrame(frame);
    };
    let raf = requestAnimationFrame(frame);
    if (reduce) addEventListener('scroll', () => requestAnimationFrame(frame), { passive: true });
    document.addEventListener('visibilitychange', () => {
      cancelAnimationFrame(raf);
      if (!document.hidden && !reduce) raf = requestAnimationFrame(frame);
    });
  } catch (err) {
    document.documentElement.classList.add('nogl');
    console.warn('StudyMate fibres:', err);
  }
}
}
