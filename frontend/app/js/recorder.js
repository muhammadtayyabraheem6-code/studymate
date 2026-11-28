// Lecture recording in the browser: MediaRecorder at 32 kbps (about 14 MB an hour),
// a live input level for the meter, pause and resume, and a screen wake lock.
const TYPES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm'];

export function canRecord() {
  return window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && 'MediaRecorder' in window;
}

export function micErrorText(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Microphone access was blocked. Allow it from the icon next to the address bar, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found. Plug one in or check your sound settings.';
  if (name === 'NotReadableError') return 'The microphone is busy in another app (a call or another recorder). Close it and try again.';
  return `The recording could not start (${name || 'unknown error'}).`;
}

export class LectureRecorder {
  constructor({ onLevel = () => {}, onEnded = () => {} } = {}) {
    this.onLevel = onLevel;
    this.onEnded = onEnded;
    this.state = 'idle';
    this.chunks = [];
    this.bytes = 0;
    this.before = 0;
    this.since = 0;
    this.wake = null;
    this._visible = () => { if (document.visibilityState === 'visible' && this.state === 'recording') this.lock(); };
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    this.mime = TYPES.find((t) => MediaRecorder.isTypeSupported(t)) || '';
    this.rec = new MediaRecorder(this.stream, { ...(this.mime ? { mimeType: this.mime } : {}), audioBitsPerSecond: 32000 });
    this.rec.ondataavailable = (e) => {
      if (e.data?.size) { this.chunks.push(e.data); this.bytes += e.data.size; }
    };
    this.stream.getAudioTracks()[0]?.addEventListener('ended', () => this.onEnded());
    this.rec.start(1000);
    this.state = 'recording';
    this.since = performance.now();

    try {
      this.ctx = new AudioContext();
      const source = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      source.connect(this.analyser);
      this.buf = new Float32Array(this.analyser.fftSize);
      const tick = () => {
        if (this.state === 'stopped') return;
        this.onLevel(this.state === 'recording' ? this.level() : 0);
        this.raf = requestAnimationFrame(tick);
      };
      tick();
    } catch { /* the meter is a nicety; recording still works */ }

    document.addEventListener('visibilitychange', this._visible);
    this.lock();
  }

  level() {
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const v of this.buf) sum += v * v;
    return Math.min(1, Math.sqrt(sum / this.buf.length) * 5);
  }

  async lock() {
    try { this.wake = await navigator.wakeLock?.request('screen'); } catch { /* not supported or not allowed */ }
  }

  pause() {
    if (this.state !== 'recording') return;
    this.rec.pause();
    this.before += performance.now() - this.since;
    this.state = 'paused';
  }

  resume() {
    if (this.state !== 'paused') return;
    this.rec.resume();
    this.since = performance.now();
    this.state = 'recording';
  }

  /** Milliseconds recorded, not counting pauses. */
  get elapsed() {
    return this.before + (this.state === 'recording' ? performance.now() - this.since : 0);
  }

  get extension() {
    const t = this.rec?.mimeType || this.mime || '';
    return t.includes('ogg') ? 'ogg' : t.includes('mp4') ? 'm4a' : 'webm';
  }

  stop() {
    return new Promise((resolve) => {
      const finish = () => {
        const type = (this.rec.mimeType || this.mime || 'audio/webm').split(';')[0];
        resolve(new Blob(this.chunks, { type }));
      };
      if (this.state === 'recording') this.before += performance.now() - this.since;
      this.state = 'stopped';
      this.rec.onstop = finish;
      if (this.rec.state !== 'inactive') this.rec.stop(); else finish();
      this.stream.getTracks().forEach((t) => t.stop());
      cancelAnimationFrame(this.raf);
      this.ctx?.close().catch(() => {});
      this.wake?.release().catch(() => {});
      document.removeEventListener('visibilitychange', this._visible);
    });
  }
}

export function clock(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export const megabytes = (bytes) => `${(bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0)} MB`;
