export { podStatus, statusTone } from '../shared/status.js';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function age(ts) {
  if (!ts) return '';
  const s = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000));
  if (s < MINUTE) return `${s}s`;
  if (s < HOUR) return `${Math.floor(s / MINUTE)}m`;
  if (s < DAY) return `${Math.floor(s / HOUR)}h`;
  return `${Math.floor(s / DAY)}d`;
}

export function compact(n) {
  return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

export const countOf = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Names administrators gave to clusters, by context id. Set by AuthGate before anything renders.
let clusterNames = {};
export const setClusterNames = (names) => { clusterNames = names; };
export const isRenamed = (id) => Object.hasOwn(clusterNames, id);

// What to call a context on screen. Never use it to identify one.
export function shortContext(name) {
  if (isRenamed(name)) return clusterNames[name];
  const arn = name.match(/^arn:aws:eks:[^:]+:\d+:cluster\/(.+)$/);
  return arn ? arn[1] : name;
}

export function initials(name) {
  const parts = shortContext(name).split(/[-_.\s/]+/).filter(Boolean);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || parts[0]?.[1] || '')).toUpperCase();
}

export function isProd(ctx) {
  // The original name always counts, so renaming can add this protection but never remove it.
  return /prod/i.test(ctx?.name || '') || /prod/i.test(shortContext(ctx?.name || '')) || /prod/i.test(ctx?.cluster || '');
}

const PALETTE = ['#3d90ce', '#7a5ac8', '#2fa37f', '#d0782a', '#c94f7c', '#4a9fa8', '#9a8a2b', '#5c6bc0'];
export function colorFor(name) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

// Contexts from other files in ~/.kube are called "name [file]" (see server/kube.js).
function splitContext(id) {
  const m = id.match(/^(.*) \[(.+)\]$/);
  return m ? { name: m[1], file: m[2] } : { name: id };
}

// Clusters often share a context name, so those from another file go by the file's name.
export const contextInitials = (id) => initials((!isRenamed(id) && splitContext(id).file) || id);

// Builds a copy-pasteable kubectl command for the given context.
export function kubectl(context, ...args) {
  const { name, file } = splitContext(context);
  return ['kubectl', ...args.filter(Boolean), ...(file ? ['--kubeconfig', `~/.kube/${quote(file)}`] : []), '--context', quote(name)].join(' ');
}

export function nsFlag(namespace) {
  return namespace ? `-n ${quote(namespace)}` : '-A';
}

function quote(s) {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// Where the browser opens a port forward. Cookies are shared by every port of a host, so using kubeglass's own host name
// would hand the session to whatever runs in the pod.
export const forwardHost = (port) => `${location.hostname === '127.0.0.1' ? 'localhost' : '127.0.0.1'}:${port}`;

export function decodeBase64(value) {
  try {
    const bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return value;
  }
}

export function storage(key, fallback) {
  try {
    const v = localStorage.getItem(`kubeglass.${key}`);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}

export function store(key, value) {
  try {
    localStorage.setItem(`kubeglass.${key}`, JSON.stringify(value));
  } catch {
    // storage unavailable (private mode); preferences just won't persist
  }
}

export function selectorString(matchLabels) {
  return Object.entries(matchLabels || {}).map(([k, v]) => `${k}=${v}`).join(',');
}
