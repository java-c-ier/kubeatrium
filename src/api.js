import { NOT_RUNNING, plain } from './messages.js';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Relative to the page, which may be served under a path by a reverse proxy. There is only one page, so this is always its folder.
const fromPage = (path) => new URL(`.${path}`, document.baseURI);

export async function api(path, { method = 'GET', body, query = {} } = {}) {
  const params = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  const qs = params.toString();
  const res = await fetch(fromPage(`/api${path}${qs ? `?${qs}` : ''}`), {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => { throw new ApiError(0, NOT_RUNNING); });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) window.dispatchEvent(new Event('kubeatrium:unauthorized'));
  if (!res.ok) throw new ApiError(res.status, data.message ? plain(data.message) : NOT_RUNNING); // without a message, it came from the proxy
  return data;
}

export function resourcePath(kind, namespace, name) {
  return `/resources/${kind}/${encodeURIComponent(namespace || '_')}/${encodeURIComponent(name)}`;
}

export function wsUrl(path, params) {
  const url = fromPage(`${path}?${new URLSearchParams(params)}`);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}
