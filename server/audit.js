import { DEFAULT_PAGE_SIZE, PAGE_SIZES } from '../shared/audit.js';
import { getClusterNames } from './auth.js';
import { addAudit, findAudit } from './db.js';
import { describeError, httpError } from './kube.js';

const MAX_TERMS = 10;

export function record(entry) {
  try {
    addAudit({ at: new Date().toISOString(), ...entry });
  } catch (err) {
    console.error('KubeAtrium: could not write the audit log:', err.message, entry);
  }
}

// Runs an authorized action and records the outcome. `run` may add to `entry` what is only known afterwards. Failures count too: a request that timed out may still have worked.
export async function audited(entry, run) {
  try {
    const result = await run();
    record(entry);
    return result;
  } catch (err) {
    record({ ...entry, error: describeError(err).message });
    throw err;
  }
}

// One page, newest first. `q` holds words that must all match, `from` and `to` are ISO times.
export function readAudit({ q, action, from, to, page, size }) {
  const names = Object.entries(getClusterNames()).map(([context, name]) => [context.toLowerCase(), name.toLowerCase()]);
  // Entries keep a cluster's original name, but people search for the one they gave it.
  const terms = String(q ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, MAX_TERMS)
    .map((word) => [word, ...names.filter(([, name]) => name.includes(word)).map(([context]) => context)]);
  return findAudit({
    action: action && String(action),
    terms,
    from: time(from),
    to: time(to),
    page: Math.max(Math.trunc(Number(page)) || 1, 1),
    limit: PAGE_SIZES.includes(Number(size)) ? Number(size) : DEFAULT_PAGE_SIZE,
  });
}

function time(value) {
  if (!value) return undefined;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw httpError(400, 'Invalid date');
  return ms;
}
