import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DIR } from './auth.js';
import { describeError } from './kube.js';

const FILE = path.join(DIR, 'audit.log');
const MAX_RETURNED = 1000;

// One JSON object per line, only ever appended to.
export function record(entry) {
  try {
    appendFileSync(FILE, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
  } catch (err) {
    console.error('kubeglass: could not write the audit log:', err.message, entry);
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

// Newest first.
export function readAudit() {
  let lines = [];
  try {
    lines = readFileSync(FILE, 'utf8').split('\n').filter(Boolean);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const entries = lines.slice(-MAX_RETURNED).reverse().flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return []; // a line cut short by a crash
    }
  });
  return { entries, total: lines.length, file: FILE };
}
