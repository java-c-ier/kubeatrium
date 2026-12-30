import { UPLOADED } from '../shared/contexts.js';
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
  return isRenamed(name) ? clusterNames[name] : withoutArn(name);
}
const withoutArn = (name) => name.match(/^arn:aws:eks:[^:]+:\d+:cluster\/(.+)$/)?.[1] ?? name;

// For places that show the file next to the cluster: the names without the file in them. Elsewhere it has to stay, because
// clusters in different files often have the same name.
export function namesBesideFile(id, file) {
  const parts = splitContext(id);
  const original = parts.file === file ? parts.name : id;
  return { title: isRenamed(id) ? clusterNames[id] : withoutArn(original), original };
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

// Contexts from other files in ~/.kube are called "name [file]", from uploaded ones "name [uploaded/file]" (see server/kube.js).
function splitContext(id) {
  const m = id.match(/^(.*) \[(.+)\]$/);
  if (!m) return { name: id };
  const uploaded = m[2].startsWith(UPLOADED);
  return { name: m[1], uploaded, file: uploaded ? m[2].slice(UPLOADED.length) : m[2] };
}

// Clusters often share a context name, so those from another file go by the file's name.
export const contextInitials = (id) => initials((!isRenamed(id) && splitContext(id).file) || id);

// Builds a copy-pasteable kubectl command for the given context.
export function kubectl(context, ...args) {
  const { name, file, uploaded } = splitContext(context); // an uploaded file is wherever its owner keeps it
  return ['kubectl', ...args.filter(Boolean), ...(file ? ['--kubeconfig', uploaded ? quote(file) : `~/.kube/${quote(file)}`] : []), '--context', quote(name)].join(' ');
}

export function nsFlag(namespace) {
  return namespace ? `-n ${quote(namespace)}` : '-A';
}

function quote(s) {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// Where the browser opens a port forward. Cookies are shared by every port of a host, so using KubeAtrium's own host name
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
    const v = localStorage.getItem(`kubeatrium.${key}`) ?? localStorage.getItem(`kubeglass.${key}`); // saved under the app's old name
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}

export function store(key, value) {
  try {
    localStorage.setItem(`kubeatrium.${key}`, JSON.stringify(value));
  } catch {
    // storage unavailable (private mode); preferences just won't persist
  }
}

export function selectorString(matchLabels) {
  return Object.entries(matchLabels || {}).map(([k, v]) => `${k}=${v}`).join(',');
}
