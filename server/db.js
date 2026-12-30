import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { AUDIT_KEEP_DAYS } from '../shared/audit.js';
import { KINDS } from '../shared/kinds.js';

// KubeAtrium was called kubeglass before. Data kept under that name is used where it is.
const DIR = process.env.KUBEATRIUM_HOME || ['.kubeatrium', '.kubeglass'].map((d) => path.join(homedir(), d)).find(hasDatabase) || path.join(homedir(), '.kubeatrium');
const FILE = path.join(DIR, !existsSync(path.join(DIR, 'kubeatrium.db')) && existsSync(path.join(DIR, 'kubeglass.db')) ? 'kubeglass.db' : 'kubeatrium.db');
// Where KubeAtrium kept its data before it had a database.
const OLD_USERS = path.join(DIR, 'auth.json');
const OLD_AUDIT = path.join(DIR, 'audit.log');
const SCHEMA_VERSION = 3; // 1 could hold traces of deleted data, 2 had no uploaded configs
const CONFIGS_TABLE = 'CREATE TABLE configs (file TEXT PRIMARY KEY, content TEXT NOT NULL, uploaded_by TEXT NOT NULL, at INTEGER NOT NULL) STRICT;';

const db = open();

function hasDatabase(dir) {
  return ['kubeatrium.db', 'kubeglass.db'].some((file) => existsSync(path.join(dir, file)));
}

function open() {
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  closeSync(openSync(FILE, 'a', 0o600)); // SQLite would create it readable by others, and gives its side files the same mode
  chmodSync(FILE, 0o600);
  const opened = new DatabaseSync(FILE, { timeout: 5000 });
  opened.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
  return opened;
}

// All or nothing.
function transaction(run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

prepareSchema();
dropOldAudit();
// SQLite keeps recent changes in a side file until the database is closed. Closing it means one file holds everything.
process.on('exit', () => db.close());

// Overwrites what earlier versions of changed rows left in the side file. Deleted rows themselves are overwritten by secure_delete.
function eraseLeftovers() {
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
}

function prepareSchema() {
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (version > SCHEMA_VERSION) throw new Error(`${FILE} was written by a newer KubeAtrium. Update KubeAtrium to use it.`);
  if (version === 1) {
    db.exec('VACUUM'); // rewrites the file without the space deleted rows left behind
    eraseLeftovers();
  }
  const moved = transaction(() => {
    if (version > 0) {
      if (version < 3) db.exec(`${CONFIGS_TABLE} PRAGMA user_version = ${SCHEMA_VERSION};`);
      return [];
    }
    db.exec(`
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      CREATE TABLE users (
        id TEXT PRIMARY KEY, position INTEGER NOT NULL, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password TEXT NOT NULL,
        admin INTEGER NOT NULL, active INTEGER NOT NULL, version INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE rules (
        user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE, position INTEGER NOT NULL,
        context TEXT NOT NULL, namespaces TEXT NOT NULL, permissions TEXT NOT NULL, PRIMARY KEY (user_id, position)
      ) STRICT;
      CREATE TABLE clusters (context TEXT PRIMARY KEY, name TEXT, hidden INTEGER NOT NULL) STRICT;
      CREATE TABLE ended_sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL) STRICT;
      CREATE TABLE audit (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, action TEXT NOT NULL, search TEXT NOT NULL, entry TEXT NOT NULL) STRICT;
      CREATE INDEX audit_at ON audit (at);
      CREATE INDEX audit_action ON audit (action, at);
      ${CONFIGS_TABLE}
      PRAGMA user_version = ${SCHEMA_VERSION};
    `);
    const files = [importUsers(), importAudit()].filter(Boolean);
    db.prepare("INSERT OR IGNORE INTO settings VALUES ('secret', ?)").run(randomBytes(48).toString('hex'));
    return files;
  });
  // Only once everything is safely stored. Renamed, so that deleting the database later does not bring old users back.
  for (const file of moved) renameSync(file, `${file}.bak`);
  if (moved.length) console.log(`KubeAtrium: moved users, access rules and the audit log into ${FILE}. The old files are kept as .bak.`);
}

// An unreadable file must stop startup: starting without its users would reopen the administrator setup.
function importUsers() {
  if (!existsSync(OLD_USERS)) return null;
  let old;
  try {
    old = JSON.parse(readFileSync(OLD_USERS, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read ${OLD_USERS}: ${err.message}`);
  }
  db.prepare("INSERT INTO settings VALUES ('secret', ?)").run(old.secret);
  writeUsers(old.users.map((u) => ({ ...u, name: u.name || '', active: u.active !== false })));
  writeClusters(old.clusterNames || {}, old.removedClusters || []);
  for (const [id, expires] of Object.entries(old.endedSessions || {})) writeEndedSession(id, expires);
  return OLD_USERS;
}

function importAudit() {
  if (!existsSync(OLD_AUDIT)) return null;
  for (const line of readFileSync(OLD_AUDIT, 'utf8').split('\n').filter(Boolean)) {
    try {
      addAudit(JSON.parse(line));
    } catch {
      console.warn('KubeAtrium: skipped an unreadable line of the old audit log');
    }
  }
  return OLD_AUDIT;
}

function writeUsers(users) {
  db.exec('DELETE FROM users');
  const addUser = db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const addRule = db.prepare('INSERT INTO rules VALUES (?, ?, ?, ?, ?)');
  users.forEach((u, i) => {
    addUser.run(u.id, i, u.username, u.name, u.password, Number(u.admin), Number(u.active), u.version);
    u.grants.forEach((g, j) => addRule.run(u.id, j, g.context, JSON.stringify(g.namespaces), JSON.stringify(g.permissions)));
  });
}

function writeClusters(names, hidden) {
  db.exec('DELETE FROM clusters');
  const add = db.prepare('INSERT INTO clusters VALUES (?, ?, ?)');
  for (const context of new Set([...Object.keys(names), ...hidden])) add.run(context, names[context] ?? null, Number(hidden.includes(context)));
}

function writeEndedSession(id, expires) {
  db.prepare('INSERT OR REPLACE INTO ended_sessions VALUES (?, ?)').run(id, expires);
}

export function saveUsers(users) {
  transaction(() => writeUsers(users));
  eraseLeftovers(); // a deleted user or an old password must not stay readable in the files
}
export const saveClusters = (names, hidden) => transaction(() => writeClusters(names, hidden));
export const saveClusterOrder = (ids) => transaction(() => {
  db.prepare("INSERT OR REPLACE INTO settings VALUES ('clusterOrder', ?)").run(JSON.stringify(ids));
});
export const saveEndedSession = (id, expires) => transaction(() => {
  db.prepare('DELETE FROM ended_sessions WHERE expires <= ?').run(Date.now()); // their tokens have expired anyway
  writeEndedSession(id, expires);
});

// Uploaded kubeconfig files. They hold credentials, so nothing of a replaced or deleted one may stay in the database files.
export const loadConfigs = () => db.prepare('SELECT * FROM configs ORDER BY file').all().map((c) => ({ file: c.file, content: c.content, uploadedBy: c.uploaded_by, at: c.at }));
export function saveConfig({ file, content, uploadedBy }) {
  db.prepare('INSERT OR REPLACE INTO configs VALUES (?, ?, ?, ?)').run(file, content, uploadedBy, Date.now());
  eraseLeftovers();
}
export function deleteConfig(file) {
  db.prepare('DELETE FROM configs WHERE file = ?').run(file);
  eraseLeftovers();
}

// Everything but the audit log and uploaded configs. Read once at startup and kept in memory, since every request needs it.
export function loadState() {
  const rules = Map.groupBy(db.prepare('SELECT * FROM rules ORDER BY position').all(), (r) => r.user_id);
  const users = db.prepare('SELECT * FROM users ORDER BY position').all().map(({ position, ...u }) => ({
    ...u,
    admin: !!u.admin,
    active: !!u.active,
    grants: (rules.get(u.id) || []).map((r) => ({ context: r.context, namespaces: JSON.parse(r.namespaces), permissions: JSON.parse(r.permissions) })),
  }));
  const clusters = db.prepare('SELECT * FROM clusters').all();
  return {
    secret: db.prepare("SELECT value FROM settings WHERE key = 'secret'").get().value,
    users,
    clusterNames: Object.fromEntries(clusters.filter((c) => c.name !== null).map((c) => [c.context, c.name])),
    clusterOrder: JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'clusterOrder'").get()?.value || '[]'),
    hiddenClusters: clusters.filter((c) => c.hidden).map((c) => c.context),
    endedSessions: Object.fromEntries(db.prepare('SELECT * FROM ended_sessions WHERE expires > ?').all(Date.now()).map((s) => [s.id, s.expires])),
  };
}

// Run at startup and with every use of the log, so no timer is needed and nobody is shown an entry past its time.
function dropOldAudit() {
  db.prepare('DELETE FROM audit WHERE at < ?').run(Date.now() - AUDIT_KEEP_DAYS * 24 * 60 * 60 * 1000);
}

export function addAudit({ at, ...entry }) {
  const contexts = [entry.context, ...(entry.clusters || entry.rules || []).map((c) => c.context)];
  const words = [entry.user, entry.kind && `${KINDS[entry.kind]?.kind}/${entry.name}`, entry.target && `user/${entry.target}`, entry.namespace, entry.container, entry.address, entry.error, ...(entry.changed || []), ...contexts];
  const time = Date.parse(at);
  if (Number.isNaN(time)) throw new Error('An audit entry needs a time');
  db.prepare('INSERT INTO audit (at, action, search, entry) VALUES (?, ?, ?, ?)').run(time, entry.action, words.filter(Boolean).join(' ').toLowerCase(), JSON.stringify(entry));
  dropOldAudit();
}

// One page of entries, newest first. Each of `terms` must match; a term is a list of alternatives. `from` and `to` are times in milliseconds.
export function findAudit({ action, terms = [], from, to, page = 1, limit }) {
  dropOldAudit();
  const where = [];
  const values = [];
  const add = (sql, ...args) => {
    where.push(sql);
    values.push(...args);
  };
  if (action) add('action = ?', action);
  if (from !== undefined) add('at >= ?', from);
  if (to !== undefined) add('at < ?', to);
  for (const term of terms) add(`(${term.map(() => 'instr(search, ?) > 0').join(' OR ')})`, ...term);
  const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const { matching } = db.prepare(`SELECT count(*) AS matching FROM audit ${filter}`).get(...values);
  const pages = Math.max(1, Math.ceil(matching / limit));
  const shown = Math.min(page, pages);
  const rows = db.prepare(`SELECT id, at, entry FROM audit ${filter} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`).all(...values, limit, (shown - 1) * limit);
  return { matching, page: shown, pages, size: limit, entries: rows.map((r) => ({ id: r.id, at: new Date(r.at).toISOString(), ...JSON.parse(r.entry) })) };
}
