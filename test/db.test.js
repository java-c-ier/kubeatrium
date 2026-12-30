import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';

const root = mkdtempSync(path.join(tmpdir(), 'kubeatrium-db-'));
after(() => rmSync(root, { recursive: true }));

const home = (name, files = {}) => {
  const dir = path.join(root, name);
  mkdirSync(dir);
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(dir, file), text);
  return dir;
};
// Each start gets its own process, like the real thing. `code` sees the database module as `db` and returns something to print.
const start = (dir, code) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
  console.log = console.warn = () => {};
  const db = await import(${JSON.stringify(new URL('../server/db.js', import.meta.url).href)});
  process.stdout.write(JSON.stringify(await (async () => { ${code} })() ?? null));
`], { env: { ...process.env, KUBEATRIUM_HOME: dir }, stdio: ['ignore', 'pipe', 'pipe'] }));

const DAY = 24 * 60 * 60 * 1000;
const YESTERDAY = new Date(Date.now() - DAY).toISOString().slice(0, 10);

const OLD = {
  secret: 'old-secret',
  timezone: 'Asia/Kolkata',
  users: [
    { id: '1', username: 'root', name: 'Root', password: 'salt:hash', version: 3, admin: true, grants: [], email: 'gone@example.com' },
    { id: '2', username: 'dev', password: 'salt:hash2', version: 1, admin: false, active: false, grants: [{ context: 'uat', namespaces: ['a', 'b'], permissions: { pods: ['view', 'logs'] } }, { context: 'prod', namespaces: '*', permissions: { pods: ['view'] } }] },
  ],
  clusterNames: { uat: 'UAT' },
  removedClusters: ['old', 'uat'],
  endedSessions: { live: Date.now() + 60000, over: 1 },
};
const LOG = [`{"at":"${YESTERDAY}T10:00:00.000Z","user":"root","action":"delete","context":"uat","kind":"pods","namespace":"a","name":"web"}`, '{"cut sho', `{"at":"${YESTERDAY}T11:00:00.000Z","user":"dev","action":"shell","context":"uat","kind":"pods","namespace":"a","name":"web","container":"app"}`, ''].join('\n');

test('data from before the database is moved in once', () => {
  const dir = home('move', { 'auth.json': JSON.stringify(OLD), 'audit.log': LOG });
  const read = 'return { state: db.loadState(), audit: db.findAudit({ limit: 10 }) }';
  const { state, audit } = start(dir, read);
  assert.equal(state.secret, 'old-secret', 'sessions keep working');
  assert.deepEqual(state.users, [
    { id: '1', username: 'root', name: 'Root', password: 'salt:hash', admin: true, active: true, version: 3, grants: [] },
    { id: '2', username: 'dev', name: '', password: 'salt:hash2', admin: false, active: false, version: 1, grants: OLD.users[1].grants },
  ]);
  assert.deepEqual([state.clusterNames, state.hiddenClusters.toSorted(), Object.keys(state.endedSessions)], [{ uat: 'UAT' }, ['old', 'uat'], ['live']]);
  assert.deepEqual(audit.entries.map((e) => [e.at, e.action, e.container]), [[`${YESTERDAY}T11:00:00.000Z`, 'shell', 'app'], [`${YESTERDAY}T10:00:00.000Z`, 'delete', undefined]]);
  assert.equal(readFileSync(path.join(dir, 'auth.json.bak'), 'utf8'), JSON.stringify(OLD));
  assert.equal(readFileSync(path.join(dir, 'audit.log.bak'), 'utf8'), LOG);
  assert.deepEqual([existsSync(path.join(dir, 'auth.json')), existsSync(path.join(dir, 'audit.log'))], [false, false]);
  assert.equal(statSync(path.join(dir, 'kubeatrium.db')).mode & 0o777, 0o600);
  assert.deepEqual(start(dir, read), { state, audit }, 'the next start finds the same');
});

test('after stopping, the database file alone is a complete backup', () => {
  const dir = home('stopped', { 'auth.json': JSON.stringify(OLD), 'audit.log': LOG });
  start(dir, 'process.exitCode = 0; setImmediate(() => process.exit()); return null;');
  assert.equal(existsSync(path.join(dir, 'kubeatrium.db-wal')), false);
  const copy = home('restored');
  copyFileSync(path.join(dir, 'kubeatrium.db'), path.join(copy, 'kubeatrium.db'));
  assert.deepEqual(start(copy, 'return [db.loadState().users.length, db.findAudit({ limit: 10 }).matching]'), [2, 2]);
});

// How often `text` occurs in the raw database files, whether SQLite still counts it as data or not.
const traces = (dir, text) => ['kubeatrium.db', 'kubeatrium.db-wal'].map((f) => path.join(dir, f)).filter((f) => existsSync(f)).reduce((n, f) => n + readFileSync(f, 'latin1').split(text).length - 1, 0);

test('deleted users leave no traces in the files, also while running', () => {
  const dir = home('erase', { 'auth.json': JSON.stringify(OLD) });
  const counts = start(dir, `
    const { readFileSync, existsSync } = await import('node:fs');
    const count = (text) => ['', '-wal'].map((s) => ${JSON.stringify(path.join(root, 'erase', 'kubeatrium.db'))} + s).filter(existsSync).reduce((n, f) => n + readFileSync(f, 'latin1').split(text).length - 1, 0);
    const before = count('salt:hash2');
    const [admin] = db.loadState().users;
    db.saveUsers([{ ...admin, password: 'salt:new' }]);
    return [before > 0, count('salt:hash2'), count('salt:hash'), count('salt:new') > 0];`);
  assert.deepEqual(counts, [true, 0, 0, true]);
});

test('traces left by the first database version are erased once', () => {
  const dir = home('upgrade', { 'auth.json': JSON.stringify(OLD) });
  start(dir, '');
  const old = new DatabaseSync(path.join(dir, 'kubeatrium.db'));
  old.exec("PRAGMA secure_delete = OFF; DROP TABLE configs; DELETE FROM users WHERE id = '2'; PRAGMA user_version = 1;");
  old.close();
  assert.ok(traces(dir, 'salt:hash2') > 0, 'the test needs traces to erase');
  assert.deepEqual(start(dir, 'return db.loadState().users.map((u) => u.username)'), ['root']);
  assert.equal(traces(dir, 'salt:hash2'), 0);
});

test('a database from before uploads gains them and keeps its data', () => {
  const dir = home('uploads', { 'auth.json': JSON.stringify(OLD), 'audit.log': LOG });
  start(dir, '');
  const old = new DatabaseSync(path.join(dir, 'kubeatrium.db'));
  old.exec('DROP TABLE configs; PRAGMA user_version = 2;');
  old.close();
  const read = 'return [db.loadState().users.length, db.findAudit({ limit: 10 }).matching, db.loadConfigs().map((c) => c.file)]';
  assert.deepEqual(start(dir, `db.saveConfig({ file: 'uat', content: '{}', uploadedBy: 'root' }); ${read}`), [2, 2, ['uat']]);
  assert.deepEqual(start(dir, read), [2, 2, ['uat']]);
});

test('a failed move changes nothing and stops startup', () => {
  const dir = home('broken', { 'auth.json': '{"secret":', 'audit.log': LOG });
  assert.throws(() => start(dir, ''), /Cannot read .*auth\.json/);
  assert.equal(readFileSync(path.join(dir, 'auth.json'), 'utf8'), '{"secret":');
  assert.ok(existsSync(path.join(dir, 'audit.log')));
  writeFileSync(path.join(dir, 'auth.json'), JSON.stringify(OLD));
  assert.equal(start(dir, 'return db.loadState().users.length'), 2, 'works once the file is repaired');
});

test('a new installation starts empty with its own secret', () => {
  const [a, b] = ['new-a', 'new-b'].map((name) => home(name));
  const secret = start(a, 'return db.loadState().secret');
  assert.equal(secret.length, 96);
  assert.equal(start(a, 'return db.loadState().secret'), secret);
  assert.notEqual(start(b, 'return db.loadState().secret'), secret);
});

test('changes are stored whole or not at all', () => {
  const dir = home('whole', { 'auth.json': JSON.stringify(OLD) });
  const error = start(dir, `
    const users = db.loadState().users;
    try { db.saveUsers([...users, { ...users[0], id: '3' }]); } catch (err) { return err.message; }`);
  assert.match(error, /UNIQUE/);
  assert.deepEqual(start(dir, 'return db.loadState().users.map((u) => [u.username, u.grants.length])'), [['root', 0], ['dev', 2]]);
});

test('the audit log is searched by words, action and time', () => {
  const dir = home('search');
  const found = start(dir, `
    const ms = (h) => Date.parse('${YESTERDAY}') + h * 3600000;
    const at = (h) => new Date(ms(h)).toISOString();
    db.addAudit({ at: at(1), user: 'root', action: 'edit', context: 'uat', kind: 'configmaps', namespace: 'a', name: 'settings', changed: ['data.LEVEL'] });
    db.addAudit({ at: at(2), user: 'dev', action: 'delete', context: 'prod', kind: 'pods', namespace: 'b', name: '100%_web' });
    db.addAudit({ at: at(3), user: 'root', action: 'access', target: 'dev', clusters: [{ context: 'uat', change: 'added' }] });
    const names = (f) => { const r = db.findAudit({ limit: 10, ...f }); return [r.matching, ...r.entries.map((e) => e.action)]; };
    return { all: names({}), one: names({ limit: 1 }), last: names({ limit: 2, page: 2 }), beyond: [db.findAudit({ limit: 2, page: 9 }).page, ...names({ limit: 2, page: 9 })], kind: names({ terms: [['configmap/settings']] }), both: names({ terms: [['root'], ['uat']] }), either: names({ terms: [['nothing', 'prod']] }),
      literal: names({ terms: [['%_']] }), action: names({ action: 'delete' }), from: names({ from: ms(2) }), to: names({ to: ms(2) }) };`);
  assert.deepEqual(found, { all: [3, 'access', 'delete', 'edit'], one: [3, 'access'], last: [3, 'edit'], beyond: [2, 3, 'edit'], kind: [1, 'edit'], both: [2, 'access', 'edit'], either: [1, 'delete'], literal: [1, 'delete'], action: [1, 'delete'], from: [2, 'access', 'delete'], to: [1, 'edit'] });
});

test('audit entries older than 90 days are deleted for good', () => {
  const dir = home('retention');
  const read = 'return db.findAudit({ limit: 10 }).entries.map((e) => e.user)';
  const users = start(dir, `
    const entry = (user, days) => db.addAudit({ at: new Date(Date.now() - days * ${DAY}).toISOString(), user, action: 'login' });
    entry('recent', 89);
    entry('expired', 91);
    ${read}`);
  assert.deepEqual(users, ['recent']);

  // One that ages while KubeAtrium is stopped goes at the next start.
  const file = new DatabaseSync(path.join(dir, 'kubeatrium.db'));
  file.prepare('UPDATE audit SET at = ?').run(Date.now() - 91 * DAY);
  file.close();
  start(dir, '');
  const after = new DatabaseSync(path.join(dir, 'kubeatrium.db'), { readOnly: true });
  assert.equal(after.prepare('SELECT count(*) AS n FROM audit').get().n, 0);
  after.close();
});

test('data kept under the old name kubeglass is still used', () => {
  const file = (dir) => execFileSync(process.execPath, ['--input-type=module', '-e', `
    console.log = console.warn = () => {};
    await import(${JSON.stringify(new URL('../server/db.js', import.meta.url).href)});
  `], { env: { ...process.env, HOME: dir, KUBEATRIUM_HOME: '' } }) && ['.kubeatrium', '.kubeglass'].flatMap((d) => ['kubeatrium.db', 'kubeglass.db'].filter((f) => existsSync(path.join(dir, d, f))).map((f) => `${d}/${f}`));
  assert.deepEqual(file(home('new')), ['.kubeatrium/kubeatrium.db']);
  const old = home('old-name');
  mkdirSync(path.join(old, '.kubeglass'));
  copyFileSync(path.join(root, 'new', '.kubeatrium', 'kubeatrium.db'), path.join(old, '.kubeglass', 'kubeglass.db'));
  assert.deepEqual(file(old), ['.kubeglass/kubeglass.db'], 'no second, empty database is created');
});
