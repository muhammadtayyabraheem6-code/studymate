// Talking to the StudyMate server. Every page goes through api() so errors read the same way.
const TOKEN_KEY = 'studymate.token';

export const auth = {
  get token() {
    try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
  },
  set(token) {
    try { localStorage.setItem(TOKEN_KEY, token); } catch { /* private mode: this tab only */ }
  },
  clear() {
    try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
  },
};

export class ApiError extends Error {
  constructor(status, message, data = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/** Minutes ahead of UTC, e.g. 300 in Pakistan. The server uses it to know when your day starts. */
export const tzOffset = () => -new Date().getTimezoneOffset();

export function goLogin() {
  const next = location.pathname + location.search + location.hash;
  location.replace(`login.html?next=${encodeURIComponent(next)}`);
}

function readError(status, data) {
  if (data && typeof data.detail === 'string') return data.detail;
  if (status === 413) return 'This file is too large.';
  if (status >= 500) return 'Something went wrong on the server. Please try again.';
  return `Request failed (${status}).`;
}

function handle401(withAuth) {
  if (withAuth && auth.token) {
    auth.clear();
    goLogin();
  }
}

export async function api(path, { method = 'GET', body, signal, withAuth = true } = {}) {
  const headers = {};
  if (withAuth && auth.token) headers.Authorization = `Bearer ${auth.token}`;
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: payload, signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, 'Cannot reach the StudyMate server. Is it still running?');
  }
  const data = await res.json().catch(() => null);
  if (res.status === 401) handle401(withAuth);
  if (!res.ok) throw new ApiError(res.status, readError(res.status, data), data);
  return data;
}

/**
 * POST whose answer arrives line by line (the tutor writing its reply): yields one object per line.
 * Errors before the first line throw an ApiError like api() does.
 */
export async function* streamLines(path, { body, signal } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  let res;
  try {
    res = await fetch(`/api${path}`, { method: 'POST', headers, body: JSON.stringify(body), signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, 'Cannot reach the StudyMate server. Is it still running?');
  }
  if (res.status === 401) handle401(true);
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, readError(res.status, data), data);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    let chunk;
    try {
      chunk = await reader.read();
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      throw new ApiError(0, 'The connection to the server dropped in the middle of the answer.');
    }
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line) yield JSON.parse(line);
    }
  }
  if (buffer.trim()) yield JSON.parse(buffer);
}

/** Multipart upload with real progress, for files and lecture recordings. */
export function upload(path, form, { onProgress, onSent } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}`);
    if (auth.token) xhr.setRequestHeader('Authorization', `Bearer ${auth.token}`);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total, e.loaded, e.total); };
    xhr.upload.onload = () => onSent && onSent();
    xhr.onerror = () => reject(new ApiError(0, 'The upload stopped. Check that the server is running, then try again.'));
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status === 401) handle401(true);
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, readError(xhr.status, data), data));
    };
    xhr.send(form);
  });
}

/** Download a file the server makes (the data export) with the login token attached. */
export async function download(path, filename) {
  const res = await fetch(`/api${path}`, { headers: { Authorization: `Bearer ${auth.token}` } });
  if (!res.ok) throw new ApiError(res.status, readError(res.status, await res.json().catch(() => null)));
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
