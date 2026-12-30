import { CORE_SCHEMA, YAML11_SCHEMA, dump, load } from 'js-yaml';
import { isMap } from '../shared/edit.js';
import { decodeBase64 } from './util.js';

export const toYaml = (obj) => dump(obj, { lineWidth: -1, noRefs: true });

// Reads one edited object. Errors name the line but never quote it, since it may hold a secret.
function yamlAdvice(reason) {
  if (/tab/i.test(reason)) return 'Use spaces instead of tabs.';
  if (/duplicat/i.test(reason)) return 'The same name is there twice.';
  if (/indent/i.test(reason)) return 'Check the spaces at the start of the line.';
  return 'Check for missing spaces, colons, quotes or brackets.';
}

export function parseYaml(text) {
  let obj;
  try {
    obj = load(text, { schema: CORE_SCHEMA });
  } catch (err) {
    throw new Error(`There is a mistake in the YAML${err.mark ? ` near line ${err.mark.line + 1}` : ''}. ${yamlAdvice(err.reason || '')}`);
  }
  if (!isMap(obj) || !isMap(obj.metadata)) throw new Error('The "metadata" part is missing. Put it back, and keep only one item in the editor.');
  let old;
  try {
    old = load(text, { schema: YAML11_SCHEMA });
  } catch {
    return obj;
  }
  rejectOctal(obj, old, []);
  return obj;
}

// kubectl reads 0400 as octal, current YAML as four hundred. Guessing wrong would change file permissions.
function rejectOctal(now, old, path) {
  if (typeof now === 'number' && typeof old === 'number' && now !== old) throw new Error(`"${path.at(-1)}" starts with 0, which can be read in two ways. Write 0o${now} for octal, or ${now} for a plain number.`);
  if (now && old && typeof now === 'object' && typeof old === 'object') for (const key of Object.keys(now)) rejectOctal(now[key], old[key], [...path, key]);
}

// Secrets are shown with readable values under `data`. Binary values stay base64.
export const mapData = (obj, fn) => ({ ...obj, data: obj.data && Object.fromEntries(Object.entries(obj.data).map(([k, v]) => [k, fn(v, k)])) });
const isBinary = (value) => decodeBase64(value).includes('\uFFFD');
export const plainSecret = (obj) => mapData(obj, (value) => (isBinary(value) ? value : decodeBase64(value)));

// The reverse of plainSecret, for a secret that was `original` before editing.
export function encodeSecret(edited, original) {
  if (!isMap(edited.data)) return edited;
  return mapData(edited, (value, key) => {
    if (typeof value !== 'string') throw new Error(`"${key}" must be text. Put the value in quotes.`);
    const was = original.data?.[key];
    if (was !== undefined && (isBinary(was) || decodeBase64(was) === value)) return isBinary(was) ? value : was;
    return btoa(Array.from(new TextEncoder().encode(value), (byte) => String.fromCharCode(byte)).join(''));
  });
}

const CONTEXT = 2;
const MAX_CELLS = 4e6;

// Changed lines with a little context: [{ type: ' ' | '+' | '-' | '…', text }].
export function lineDiff(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  const rows = [...a.slice(0, start).map((text) => ({ type: ' ', text })), ...middle(x, y), ...a.slice(a.length - end).map((text) => ({ type: ' ', text }))];
  const near = rows.map((_, i) => rows.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some((r) => r.type !== ' '));
  return rows.flatMap((row, i) => (near[i] ? [row] : near[i - 1] ? [{ type: '…', text: '' }] : [])).filter((row, i, all) => row.type !== '…' || i < all.length - 1);
}

// Longest common subsequence. Very large rewrites are shown as one removed and one added block.
function middle(x, y) {
  const removed = (lines) => lines.map((text) => ({ type: '-', text }));
  const added = (lines) => lines.map((text) => ({ type: '+', text }));
  const w = y.length + 1;
  if ((x.length + 1) * w > MAX_CELLS) return [...removed(x), ...added(y)];
  const len = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) len[i * w + j] = x[i] === y[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
  const rows = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      rows.push({ type: ' ', text: x[i++] });
      j++;
    } else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) rows.push(...removed([x[i++]]));
    else rows.push(...added([y[j++]]));
  }
  return [...rows, ...removed(x.slice(i)), ...added(y.slice(j))];
}
