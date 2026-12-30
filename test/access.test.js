import { connect } from 'node:net';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { once } from 'node:events';
import http from 'node:http';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import jwt from 'jsonwebtoken';
import WebSocket from 'ws';
import { KINDS } from '../shared/kinds.js';
import { actionsFor } from '../shared/permissions.js';
import { startFakeCluster } from './fake-cluster.js';

const dir = mkdtempSync(path.join(tmpdir(), 'kubeatrium-'));
process.env.KUBEATRIUM_HOME = path.join(dir, 'home');
process.env.KUBECONFIG = path.join(dir, 'kubeconfig');
process.env.HOME = dir; // keeps the real ~/.kube out of the tests

let cluster, app, admin, dev, devId;
const PASSWORD = 'correct horse';
const dbFile = () => path.join(process.env.KUBEATRIUM_HOME, 'kubeatrium.db');
const query = (sql) => {
  const db = new DatabaseSync(dbFile(), { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
};
const RULE = {
  context: 'staging',
  namespaces: ['team-a'],
  permissions: { pods: ['view', 'logs'], deployments: ['view', 'scale'], secrets: ['view'], namespaces: ['view'], nodes: ['view'] },
};

async function call(cookie, method, url, body, headers = {}) {
  const res = await fetch(`${app.url}/api${url}`, { method, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', cookie: cookie || '', ...headers } });
  return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const signIn = async (username, password = PASSWORD) => (await call(null, 'POST', '/auth/login', { username, password })).cookie;
const setGrants = (grants) => call(admin, 'PUT', `/users/${devId}`, { admin: false, grants });

before(async () => {
  cluster = await startFakeCluster(process.env.KUBECONFIG);
  const { startServer } = await import('../server/index.js');
  app = await startServer({ port: 0 });
});
after(() => {
  app.close();
  cluster.close();
  rmSync(dir, { recursive: true });
  setImmediate(() => process.exit()); // metric samplers keep a timer
});

test('first administrator needs the setup link, and it works once', async () => {
  assert.equal((await call(null, 'GET', '/auth/state')).data.setupRequired, true);
  const body = { username: 'root', name: 'Root Admin', password: PASSWORD };
  assert.equal((await call(null, 'POST', '/auth/setup', { ...body, token: 'nope' })).status, 403);
  const token = app.openUrl.split('setup=')[1];
  assert.equal((await call(null, 'POST', '/auth/setup', { ...body, name: ' ', token })).status, 400);
  const made = await call(null, 'POST', '/auth/setup', { ...body, token });
  assert.equal(made.status, 200);
  admin = made.cookie;
  assert.equal((await call(null, 'POST', '/auth/setup', { ...body, username: 'evil', token })).status, 409);
  assert.equal(statSync(dbFile()).mode & 0o777, 0o600);
});

test('API needs a valid token', async () => {
  const forged = `kubeatrium_session=${jwt.sign({ v: 1 }, 'guess', { subject: 'x' })}`;
  const none = `kubeatrium_session=${jwt.sign({ v: 1 }, '', { subject: 'x', algorithm: 'none' })}`;
  for (const cookie of [null, forged, none]) assert.equal((await call(cookie, 'GET', '/contexts')).status, 401);
  assert.equal((await call(admin, 'POST', '/contexts/reload', {}, { origin: 'http://evil.example' })).status, 403);
});

test('admin creates a limited user', async () => {
  const unnamed = await call(admin, 'POST', '/users', { username: 'Dev', password: PASSWORD });
  assert.deepEqual([unnamed.status, unnamed.data.message], [400, 'Full name is required']);
  const made = await call(admin, 'POST', '/users', { username: 'Dev', name: 'Dev One', password: PASSWORD, grants: [RULE] });
  assert.equal(made.status, 200, made.data.message);
  assert.equal(made.data.password, undefined);
  assert.equal(made.data.grants[0].permissions.nodes, undefined, 'nodes cannot come from a namespace rule');
  devId = made.data.id;
  dev = await signIn('dev');
  assert.ok(dev);
  for (const [m, u] of [['GET', '/users'], ['POST', '/users'], ['PUT', `/users/${devId}`], ['DELETE', `/users/${devId}`], ['POST', '/contexts/reload']]) {
    assert.equal((await call(dev, m, u, m === 'GET' ? undefined : { admin: true })).status, 403, `${m} ${u}`);
  }
});

test('lists contain only what the user may see', async () => {
  assert.deepEqual((await call(dev, 'GET', '/contexts')).data.map((c) => c.name), ['staging']);
  assert.deepEqual((await call(dev, 'GET', '/namespaces?context=staging')).data, ['team-a']);
  const pods = await call(dev, 'GET', '/resources/pods?context=staging');
  assert.deepEqual(pods.data.map((p) => p.metadata.namespace), ['team-a']);
  assert.deepEqual((await call(dev, 'GET', '/resources/namespaces?context=staging')).data.map((n) => n.metadata.name), ['team-a']);
  assert.equal((await call(admin, 'GET', '/resources/pods?context=staging')).data.length, 3);
  const { data } = await call(dev, 'GET', '/counts?context=staging');
  assert.deepEqual([data.pods, data.namespaces, data.configmaps, data.nodes], [1, 1, null, null]);
});

test('everything outside the rule is refused', async () => {
  const q = '?context=staging';
  const refused = [
    ['GET', `/resources/pods${q}&namespace=team-b`], ['GET', '/resources/pods?context=production'], ['GET', '/counts?context=production'],
    ['GET', '/metrics?context=production'], ['GET', `/metrics/history${q}&target=pod/team-b/web-1`], ['GET', `/metrics/history${q}&target=cluster`],
    ['GET', `/resources/configmaps${q}`], ['GET', `/resources/nodes${q}`], ['GET', `/resources/pods/team-b/web-1${q}`],
    ['GET', `/resources/namespaces/_/team-b${q}`], ['DELETE', `/resources/pods/team-a/web-1${q}`], ['DELETE', `/resources/namespaces/_/team-a${q}`],
    ['POST', `/resources/deployments/team-a/web/restart${q}`], ['POST', `/resources/deployments/team-b/web/scale${q}`],
  ];
  for (const [m, u] of refused) assert.equal((await call(dev, m, u, m === 'POST' ? { replicas: 1 } : undefined)).status, 403, `${m} ${u}`);
  const fwd = { context: 'staging', namespace: 'team-a', kind: 'pods', name: 'web-1', port: 80 };
  assert.equal((await call(dev, 'POST', '/portforwards', fwd)).status, 403);
  assert.equal((await call(dev, 'POST', `/resources/deployments/team-a/web/scale${q}`, { replicas: 2 })).status, 200);
});

test('names cannot climb out of the authorized namespace', async () => {
  const before = cluster.requests.length;
  for (const u of ['/resources/pods/team-a/%2e%2e', '/resources/pods/team-a/..%2F..%2Fteam-b', '/resources/pods/_/web-1']) {
    assert.equal(await rawStatus(dev, `${u}?context=staging`), 400, u);
  }
  assert.equal(cluster.requests.length, before);
  assert.equal(await openLogs(dev, { pod: '../../team-b/pods/web-1' }), null);
});

test('overview and search cover only what the user may see', async () => {
  const mine = (await call(dev, 'GET', '/overview?context=staging')).data;
  assert.deepEqual([mine.pods.total, mine.pods.tones.good, mine.deployments, mine.nodes, mine.jobs, mine.warnings], [1, 1, { total: 1, healthy: 1 }, null, null, null]);
  const all = (await call(admin, 'GET', '/overview?context=staging')).data;
  assert.deepEqual([all.pods.total, all.nodes, all.degraded.of], [3, { total: 1, ready: 1 }, 3]);
  assert.equal((await call(dev, 'GET', '/overview?context=production')).status, 403);
  assert.equal((await call(dev, 'GET', '/overview?context=staging&namespace=team-b')).data.pods, null);

  const found = (await call(dev, 'GET', '/search?context=staging')).data;
  assert.deepEqual(found.map((r) => `${r.kind}/${r.namespace}/${r.name}`), ['pods/team-a/web-1', 'deployments/team-a/web', 'secrets/team-a/db']);
  assert.deepEqual((await call(dev, 'GET', '/search?context=production')).data, []);
});

test('lists leave out what tables do not show, details keep it', async () => {
  const get = async (url) => (await call(admin, 'GET', `/resources/${url}?context=staging`)).data;
  assert.deepEqual((await get('configmaps'))[0].data, { LOG_LEVEL: null });
  assert.deepEqual((await get('configmaps/team-a/settings')).data, { LOG_LEVEL: 'info' });
  assert.equal((await get('deployments'))[0].spec.template, undefined);
  assert.equal((await get('deployments/team-a/web')).spec.template.spec.containers[0].image, 'nginx:1.29');
  assert.deepEqual((await get('pods'))[0].spec.containers, [{ name: 'app' }]);
  assert.ok((await get('pods/team-a/web-1')).spec.containers[0].image);
});

test('a WebSocket request for a malformed address is closed', async () => {
  const { hostname, port } = new URL(app.url);
  const socket = connect(Number(port), '127.0.0.1');
  socket.write(`GET // HTTP/1.1\r\nHost: ${hostname}:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
  await new Promise((resolve) => socket.on('error', resolve).on('close', resolve));
});

test('a proxy can share KubeAtrium at any address, but other sites are refused', async () => {
  const signInAt = (headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: new URL(app.url).port, path: '/api/auth/login', method: 'POST', headers: { host: '127.0.0.1', 'content-type': 'application/json', ...headers } }, (res) => resolve([res.resume().statusCode, String(res.headers['set-cookie'])]));
    req.on('error', reject).end(JSON.stringify({ username: 'root', password: PASSWORD }));
  });
  for (const host of ['192.0.2.10', 'kube.example.com', '192.0.2.10:8080']) {
    const [status, cookie] = await signInAt({ origin: `http://${host}`, 'x-forwarded-host': host });
    assert.equal(status, 200, host);
    assert.doesNotMatch(cookie, /Secure/, 'browsers drop such cookies over HTTP');
  }
  assert.match((await signInAt({ origin: 'https://kube.example.com', 'x-forwarded-host': 'kube.example.com' }))[1], /HttpOnly; Secure/);
  const evil = 'http://evil.example';
  assert.equal((await signInAt({ origin: evil, 'x-forwarded-host': '192.0.2.10' }))[0], 403);
  assert.equal((await signInAt({ origin: evil, 'x-forwarded-host': 'evil.example, 192.0.2.10' }))[0], 403, 'only what the proxy added counts');
  assert.equal((await signInAt({ origin: evil }))[0], 403);
  assert.equal((await signInAt({ host: 'evil.example', origin: evil, 'x-forwarded-host': 'evil.example' }))[0], 403, 'DNS rebinding');
});

test('a port that was asked for is used or refused', async () => {
  const { startServer } = await import('../server/index.js');
  await assert.rejects(startServer({ port: Number(new URL(app.url).port), exactPort: true }), /already in use/);
});

test('refused logs say why', async () => {
  const reason = (params) => new Promise((resolve, reject) => {
    const query = new URLSearchParams({ context: 'staging', namespace: 'team-a', pod: 'web-1', container: 'app', ...params });
    new WebSocket(`${app.url.replace('http', 'ws')}/ws/logs?${query}`, { headers: { cookie: admin } }).once('message', (data) => resolve(JSON.parse(data))).once('error', reject);
  });
  const none = await reason({ previous: 'true' });
  assert.equal(none.type, 'error');
  assert.match(none.message, /^There are no previous logs\./);
  assert.deepEqual(await reason({ container: 'starting' }), { type: 'error', message: 'container "starting" in pod "web-1" is waiting to start: ContainerCreating' });
});

test('administrators choose the order of the clusters, for everyone', async () => {
  const names = async (cookie = admin, url = '/contexts') => (await call(cookie, 'GET', url)).data.map((c) => c.name);
  const put = (cookie, order) => call(cookie, 'PUT', '/clusters/order', { order });
  assert.deepEqual(await names(), ['staging', 'production']);
  assert.equal((await put(dev, ['production', 'staging'])).status, 403);
  for (const bad of [undefined, 'production', ['staging', 'staging']]) assert.equal((await put(admin, bad)).status, 400);
  assert.equal((await put(admin, ['gone', 'production'])).status, 200, 'unknown ones are ignored, missing ones come last');
  assert.deepEqual([await names(), await names(admin, '/clusters')], [['production', 'staging'], ['production', 'staging']]);
  assert.deepEqual(JSON.parse(query("SELECT value FROM settings WHERE key = 'clusterOrder'")[0].value), ['production', 'staging']);
  await call(admin, 'POST', '/contexts/reload', {});
  assert.deepEqual(await names(), ['production', 'staging'], 'also after a reload');
  assert.deepEqual((await call(admin, 'GET', '/audit?action=cluster')).data.entries[0].changed, ['order changed']);
  await put(admin, ['staging', 'production']);
});

test('connections to the cluster are reused', async () => {
  await call(admin, 'GET', '/resources/pods?context=staging');
  const before = cluster.connections();
  for (let i = 0; i < 10; i++) assert.equal((await call(admin, 'GET', '/resources/pods?context=staging')).status, 200);
  assert.ok(cluster.connections() - before <= 1, `${cluster.connections() - before} new connections for 10 requests`);
});

test('overview totals usage and stays small on a busy cluster', async () => {
  const { summarize } = await import('../server/overview.js');
  const pods = Array.from({ length: 500 }, (_, i) => ({
    metadata: { name: `pod-${i}`, namespace: 'team-a', uid: `u${i}` },
    spec: { containers: [{ name: 'app', resources: { requests: { cpu: '100m', memory: '1Mi' } } }] },
    status: { phase: 'Running', containerStatuses: [{ restartCount: 0, state: i < 20 ? { waiting: { reason: 'CrashLoopBackOff' } } : { running: {} } }] },
  }));
  const metrics = { available: true, nodes: { n: { cpu: 900, memory: 50 } }, pods: Object.fromEntries(pods.map((p, i) => [`team-a/${p.metadata.name}`, { cpu: i, memory: 500 - i }])) };
  const nodes = [{ metadata: { name: 'n' }, status: { allocatable: { cpu: '4', memory: '100' }, conditions: [{ type: 'Ready', status: 'True' }] } }];
  const out = summarize({ pods, nodes, deployments: null, statefulsets: null, daemonsets: null, jobs: null, warnings: null }, { metrics, history: null });
  assert.deepEqual([out.pods.tones.critical, out.attention.total, out.attention.items.length, out.degraded], [20, 20, 10, null]);
  assert.deepEqual([out.usage.used.cpu, out.usage.capacity.cpu, Math.round(out.usage.requested.cpu)], [900, 4000, 50000]);
  assert.deepEqual([out.usage.topCpu[0].name, out.usage.topMemory[0].name], ['pod-499', 'pod-0']);
  assert.ok(JSON.stringify(out).length < 10000);
});

test('secret values need Reveal', async () => {
  const url = '/resources/secrets/team-a/db?context=staging';
  const hidden = await call(dev, 'GET', url);
  assert.deepEqual(hidden.data.data, { password: null });
  assert.ok(!JSON.stringify(hidden.data).includes('hunter2'));
  assert.ok(!JSON.stringify((await call(admin, 'GET', '/resources/secrets?context=staging')).data).includes('hunter2'));
  assert.equal((await call(admin, 'GET', url)).data.metadata.annotations['kubectl.kubernetes.io/last-applied-configuration'], undefined);
  assert.equal((await call(dev, 'GET', `${url}&reveal=1`)).status, 403);
  await setGrants([{ ...RULE, permissions: { ...RULE.permissions, secrets: ['view', 'reveal'] } }]);
  assert.deepEqual((await call(dev, 'GET', url)).data.data, { password: null }, 'values are sent only when asked for');
  assert.equal(atob((await call(dev, 'GET', `${url}&reveal=1`)).data.data.password), 'hunter2');
  const [entry] = (await call(admin, 'GET', '/audit')).data.entries;
  assert.deepEqual([entry.user, entry.action, entry.name], ['dev', 'reveal', 'db']);
});

// fetch() resolves dot segments before sending, so send the path untouched.
function rawStatus(cookie, url) {
  const { port } = new URL(app.url);
  return new Promise((resolve, reject) => {
    http.get({ host: 'localhost', port, path: `/api${url}`, headers: { cookie } }, (res) => resolve(res.resume().statusCode)).on('error', reject);
  });
}

const openLogs = (cookie, params) => openStream('logs', cookie, params);

async function openStream(type, cookie, params = {}) {
  const query = new URLSearchParams({ context: 'staging', namespace: 'team-a', pod: 'web-1', container: 'app', ...params });
  const ws = new WebSocket(`${app.url.replace('http', 'ws')}/ws/${type}?${query}`, { headers: { cookie } });
  return new Promise((resolve) => ws.once('message', () => resolve(ws)).once('error', () => resolve(null)));
}

test('revoking access applies at once and ends open streams', async () => {
  const kept = await openLogs(admin);
  const ws = await openLogs(dev);
  assert.ok(ws);
  assert.equal(await openLogs(dev, { namespace: 'team-b' }), null);
  const closed = once(ws, 'close');
  await setGrants([]);
  await closed;
  assert.equal(kept.readyState, WebSocket.OPEN);
  kept.close();
  assert.equal((await call(dev, 'GET', '/resources/pods?context=staging')).status, 403);
});

test('revoking access stops port forwards', async () => {
  await setGrants([{ ...RULE, permissions: { pods: ['forward'] } }]);
  const fwd = { context: 'staging', namespace: 'team-a', kind: 'pods', name: 'web-1', port: 80, localPort: 23456 };
  assert.equal((await call(dev, 'POST', '/portforwards', fwd)).status, 200);
  assert.equal((await call(admin, 'GET', '/portforwards')).data.length, 1);
  await setGrants([]);
  assert.equal((await call(admin, 'GET', '/portforwards')).data.length, 0);
});

test('the audit log records who did what, and only admins can read it', async () => {
  await setGrants([RULE]);
  const q = '?context=staging';
  await call(dev, 'POST', `/resources/deployments/team-a/web/scale${q}`, { replicas: 3 });
  await call(admin, 'POST', `/resources/deployments/team-a/web/restart${q}`);
  await call(admin, 'DELETE', `/resources/pods/team-b/web-1${q}`);
  assert.equal((await call(admin, 'DELETE', `/resources/pods/team-b/gone${q}`)).status, 404);
  assert.equal((await call(dev, 'DELETE', `/resources/pods/team-a/web-1${q}`)).status, 403);
  (await openStream('exec', admin)).close();
  (await openLogs(admin)).close();

  assert.equal((await call(dev, 'GET', '/audit')).status, 403);
  const { entries } = (await call(admin, 'GET', '/audit')).data;
  const recent = entries.slice(0, 5).map((e) => [e.user, e.action, e.namespace, e.name, !!e.error]);
  assert.deepEqual(recent, [
    ['root', 'shell', 'team-a', 'web-1', false],
    ['root', 'delete', 'team-b', 'gone', true],
    ['root', 'delete', 'team-b', 'web-1', false],
    ['root', 'restart', 'team-a', 'web', false],
    ['dev', 'scale', 'team-a', 'web', false],
  ]);
  assert.equal(entries[4].replicas, 3);
  assert.equal(entries[0].container, 'app');
  assert.equal(statSync(dbFile()).mode & 0o777, 0o600);
});

// Tries one action on one kind as `dev`. True unless the access rules refuse it.
async function permitted(kind, action) {
  const q = '?context=staging';
  const item = `/resources/${kind}/${KINDS[kind].namespaced ? 'team-a' : '_'}/none`;
  if (action === 'logs' || action === 'shell') {
    const ws = await openStream(action === 'logs' ? 'logs' : 'exec', dev);
    ws?.close();
    return !!ws;
  }
  if (action === 'reveal') return (await call(dev, 'GET', `/resources/secrets/team-a/db${q}&reveal=1`)).data.data?.password != null;
  const { status } = await {
    view: () => call(dev, 'GET', `/resources/${kind}${q}`),
    delete: () => call(dev, 'DELETE', item + q),
    scale: () => call(dev, 'POST', `${item}/scale${q}`, { replicas: 1 }),
    restart: () => call(dev, 'POST', `${item}/restart${q}`),
    edit: () => call(dev, 'GET', `${item}/edit${q}`),
    forward: () => call(dev, 'POST', '/portforwards', { context: 'staging', namespace: 'team-a', kind, name: 'none', port: 80, localPort: 23500 }),
  }[action]();
  return status !== 403;
}

test('every action on every resource is granted and refused on its own', async () => {
  const pairs = Object.keys(KINDS).flatMap((kind) => actionsFor(kind).map((action) => [kind, action]));
  for (const [kind, action] of pairs) {
    await setGrants([{ context: 'staging', namespaces: '*', permissions: { [kind]: [action] } }]);
    for (const [k, a] of pairs) {
      const expected = k === kind && (a === action || a === 'view'); // any action includes View
      assert.equal(await permitted(k, a), expected, `granted ${action} ${kind}, tried ${a} ${k}`);
    }
  }
  await setGrants([]);
});

const editUrl = (kind, ns, name) => `/resources/${kind}/${ns}/${name}`;
const Q = '?context=staging';
// Opens an object for editing, applies `change` to a copy, and returns what to save.
async function openEdit(cookie, url, change) {
  const { data } = await call(cookie, 'GET', `${url}/edit${Q}`);
  const edited = structuredClone(data.object);
  change(edited);
  return { original: data.object, edited, uid: data.uid };
}

test('an edit sends only what changed, and keeps fields the client library does not know', async () => {
  await setGrants([{ context: 'staging', namespaces: ['team-a'], permissions: { deployments: ['edit'] } }]);
  const url = editUrl('deployments', 'team-a', 'web');
  const live = cluster.objects.deployments.find((d) => d.metadata.namespace === 'team-a');
  live.metadata.annotations = { 'kubectl.kubernetes.io/last-applied-configuration': '{}', note: 'old' };
  const body = await openEdit(dev, url, (o) => {
    o.spec.template.spec.containers[0].image = 'nginx:1.30';
    delete o.metadata.annotations;
  });
  assert.deepEqual([body.original.status, body.original.metadata.uid, Object.keys(body.original.metadata.annotations)], [undefined, undefined, ['note']]);
  live.spec.replicas = 5; // someone scales meanwhile: a different field, so both changes stay
  live.metadata.resourceVersion = '40';
  assert.equal((await call(dev, 'PUT', url + Q, body)).status, 200);
  assert.deepEqual([live.spec.template.spec.containers[0].image, live.spec.replicas, live.spec.futureField], ['nginx:1.30', 5, 'kept']);
  assert.deepEqual(Object.keys(live.metadata.annotations), ['kubectl.kubernetes.io/last-applied-configuration'], 'the hidden annotation survives');
  const [entry] = (await call(admin, 'GET', '/audit')).data.entries;
  assert.deepEqual([entry.user, entry.action, entry.changed], ['dev', 'edit', ['metadata.annotations.note', 'spec.template.spec.containers']]);
});

test('an edit is refused when it is stale, misspelled, empty or changes identity', async () => {
  const url = editUrl('deployments', 'team-a', 'web');
  const live = cluster.objects.deployments.find((d) => d.metadata.namespace === 'team-a');
  const save = (body, cookie = dev) => call(cookie, 'PUT', url + Q, body);
  const scale = (n) => (o) => { o.spec.replicas = n; };
  const stale = await openEdit(dev, url, scale(7));
  live.spec.replicas = 2;
  const refused = await save(stale);
  assert.equal(refused.status, 409);
  assert.match(refused.data.message, /Someone else changed the same settings/);
  assert.equal(live.spec.replicas, 2);
  assert.equal((await save({ ...(await openEdit(dev, url, scale(7))), uid: 'another' })).status, 409, 'recreated under the same name');
  const typo = await save(await openEdit(dev, url, (o) => { o.spec.replicaz = 3; }));
  assert.deepEqual([typo.status, /replicaz/.test(typo.data.message)], [400, true]);
  assert.equal((await save(await openEdit(dev, url, (o) => { o.status = { x: 1 }; }))).status, 400, 'nothing editable changed');
  for (const change of [(o) => { o.metadata.name = 'other'; }, (o) => { o.metadata.namespace = 'team-b'; }, (o) => { o.kind = 'Pod'; }]) assert.equal((await save(await openEdit(dev, url, change))).status, 400);
  const forged = await openEdit(dev, url, scale(3));
  forged.original.metadata.name = 'other';
  assert.equal((await save(forged)).status, 400);
  assert.equal((await save({})).status, 400);
  const body = await openEdit(dev, url, scale(3));
  assert.equal((await call(dev, 'PUT', editUrl('deployments', 'team-b', 'web') + Q, body)).status, 403);
  await setGrants([RULE]);
  assert.equal((await save(body)).status, 403, 'View and Scale do not include Edit');
  assert.equal((await call(dev, 'GET', `${url}/edit${Q}`)).status, 403);
});

test('an edit by a member cannot reach beyond the namespace', async () => {
  await setGrants([{ context: 'staging', namespaces: ['team-a'], permissions: { deployments: ['edit'] } }]);
  const url = editUrl('deployments', 'team-a', 'web');
  const live = cluster.objects.deployments.find((d) => d.metadata.namespace === 'team-a');
  const pod = () => live.spec.template.spec;
  const save = (body, cookie = dev) => call(cookie, 'PUT', url + Q, body);
  const hostPath = (o) => { o.spec.template.spec.volumes = [{ name: 'host', hostPath: { path: '/' } }]; };
  const refused = await save(await openEdit(dev, url, hostPath));
  assert.deepEqual([refused.status, refused.data.message], [403, 'Only administrators can use "hostPath", because it gives the pod access to the server it runs on.']);
  assert.equal(pod().volumes, undefined);
  const [entry] = (await call(admin, 'GET', '/audit')).data.entries;
  assert.deepEqual([entry.user, entry.action, !!entry.error], ['dev', 'edit', true], 'the attempt is in the audit log');

  assert.equal((await save(await openEdit(admin, url, hostPath), admin)).status, 200, 'administrators are not limited');
  assert.equal(pod().volumes.length, 1);
  const image = (o) => { o.spec.template.spec.containers[0].image = 'mine'; };
  assert.equal((await save(await openEdit(dev, url, image))).status, 403);
  // The browser's copy is not trusted: hiding the volume from it changes nothing.
  const forged = await openEdit(dev, url, image);
  for (const o of [forged.original, forged.edited]) delete o.spec.template.spec.volumes;
  assert.equal((await save(forged)).status, 403);
  assert.notEqual(pod().containers[0].image, 'mine');
  assert.equal((await save(await openEdit(dev, url, (o) => { delete o.spec.template.spec.volumes; }))).status, 200);
  assert.equal((await save(await openEdit(dev, url, image))).status, 200);
});

test('editing restarts the pods that need the change', async () => {
  const uses = { deployments: ['view'], configmaps: ['edit'] };
  const grant = (deployments) => setGrants([{ context: 'staging', namespaces: ['team-a'], permissions: { ...uses, deployments } }]);
  const web = cluster.objects.deployments.find((d) => d.metadata.namespace === 'team-a');
  const url = editUrl('configmaps', 'team-a', 'settings');
  const patched = async (fn) => {
    const from = cluster.requests.length;
    const { data } = await fn();
    return [data, cluster.requests.slice(from).filter((r) => r.startsWith('PATCH')).map((r) => r.split('/namespaces/')[1])];
  };
  const save = async (value) => call(dev, 'PUT', url + Q, await openEdit(dev, url, (o) => { o.data.LOG_LEVEL = value; }));
  const pod = web.spec.template.spec;
  const container = pod.containers[0];

  await grant(['restart']);
  assert.deepEqual(await patched(() => save('one')), [{ ok: true, restarted: [], failed: [], others: 0 }, ['team-a/configmaps/settings']]);
  const ways = [
    { containers: [{ ...container, envFrom: [{ configMapRef: { name: 'settings' } }] }] },
    { containers: [{ ...container, env: [{ name: 'L', valueFrom: { configMapKeyRef: { name: 'settings', key: 'LOG_LEVEL' } } }] }] },
    { containers: [container], initContainers: [{ name: 'i', envFrom: [{ configMapRef: { name: 'settings' } }] }] },
    { containers: [container], volumes: [{ name: 'v', configMap: { name: 'settings' } }] },
    { containers: [container], volumes: [{ name: 'v', projected: { sources: [{ configMap: { name: 'settings' } }] } }] },
  ];
  for (const [i, spec] of ways.entries()) {
    web.spec.template = { ...web.spec.template, spec };
    const [data, writes] = await patched(() => save(`way-${i}`));
    assert.deepEqual([data.restarted, writes], [[{ key: 'deployments', name: 'web' }], ['team-a/configmaps/settings', 'team-a/deployments/web']], `way ${i}`);
  }
  assert.deepEqual((await call(admin, 'GET', '/audit')).data.entries.slice(0, 2).map((e) => [e.user, e.action, e.name]), [['dev', 'restart', 'web'], ['dev', 'edit', 'settings']]);
  await grant(['view']);
  const [data, writes] = await patched(() => save('no restart access'));
  assert.deepEqual([data.restarted, data.others, writes], [[], 1, ['team-a/configmaps/settings']]);
  web.spec.template = { ...web.spec.template, spec: pod };

  // A workload rolls out once: by its changed template, or else by a restart in the same write.
  const stamp = () => web.spec.template.metadata.annotations?.['kubectl.kubernetes.io/restartedAt'];
  const deployment = editUrl('deployments', 'team-a', 'web');
  await call(admin, 'PUT', deployment + Q, await openEdit(admin, deployment, (o) => { o.spec.template.spec.containers[0].image = 'nginx:1.31'; }));
  assert.equal(stamp(), undefined);
  const [, once] = await patched(async () => call(admin, 'PUT', deployment + Q, await openEdit(admin, deployment, (o) => { o.metadata.labels = { tier: 'front' }; })));
  assert.ok(stamp());
  assert.deepEqual(once, ['team-a/deployments/web']);
});

test('a ConfigMap that a pod with access to the server reads is for administrators', async () => {
  await setGrants([{ context: 'staging', namespaces: ['team-a'], permissions: { configmaps: ['edit'] } }]);
  const url = editUrl('configmaps', 'team-a', 'settings');
  const save = async (cookie, value) => call(cookie, 'PUT', url + Q, await openEdit(cookie, url, (o) => { o.data.LOG_LEVEL = value; }));
  const web = cluster.objects.deployments.find((d) => d.metadata.namespace === 'team-a');
  const { template } = web.spec;
  const volumes = [{ name: 'v', configMap: { name: 'settings' } }];

  web.spec.template = { ...template, spec: { ...template.spec, volumes, hostNetwork: true } };
  const refused = await save(dev, 'mine');
  assert.equal(refused.status, 403);
  assert.match(refused.data.message, /Only administrators can change this ConfigMap/);
  assert.equal((await save(admin, 'theirs')).status, 200);

  web.spec.template = { ...template, spec: { ...template.spec, volumes } };
  assert.equal((await save(dev, 'fine')).status, 200, 'an ordinary pod that reads it changes nothing');
  web.spec.template = template;
});

test('only administrators edit secrets, and big objects fit', async () => {
  const url = editUrl('secrets', 'team-a', 'db');
  await setGrants([{ context: 'staging', namespaces: '*', permissions: { secrets: ['view', 'reveal', 'edit', 'delete'] } }]);
  assert.equal((await call(dev, 'GET', `${url}/edit${Q}`)).status, 403);
  const body = await openEdit(admin, url, (o) => { o.data.password = btoa('changed'); });
  assert.equal((await call(dev, 'PUT', url + Q, body)).status, 403);
  assert.equal((await call(admin, 'PUT', url + Q, body)).status, 200);
  const { entries } = (await call(admin, 'GET', '/audit')).data;
  assert.deepEqual(entries[0].changed, ['data.password']);
  assert.ok(!JSON.stringify(entries).includes(btoa('changed')));
  const map = editUrl('configmaps', 'team-a', 'settings');
  const big = await openEdit(admin, map, (o) => { o.data.BIG = 'x'.repeat(900000); });
  assert.equal((await call(admin, 'PUT', map + Q, big)).status, 200);
  assert.equal((await call(null, 'PUT', map + Q, big)).status, 401);
  assert.equal((await call(admin, 'GET', `${editUrl('events', 'team-a', 'x')}/edit${Q}`)).status, 400);
  await setGrants([]);
});

test('YAML survives a round trip, and ambiguous input is refused', async () => {
  const { toYaml, parseYaml, plainSecret, encodeSecret, lineDiff } = await import('../src/yaml.js');
  const odd = { metadata: { name: 'x' }, data: Object.fromEntries(['0400', 'yes', '1e3', '2026-12-01T00:00:00Z', 'null', '~', 'a\nb\n\n', '  x\n y', '1:30', '', 'a: b #c', '0x1F', '\r\n', 'é\u0007'].map((v, i) => [`k${i}`, v])) };
  assert.deepEqual(parseYaml(toYaml(odd)), odd);
  assert.throws(() => parseYaml('metadata: {}\nspec:\n  mode: 0400'), /"mode" starts with 0.*0o400/);
  assert.equal(parseYaml('metadata: {}\nmode: 0o400').mode, 256);
  assert.throws(() => parseYaml('metadata: {}\na: hunter2\na: hunter2'), (err) => /line 3/.test(err.message) && !err.message.includes('hunter2'));
  assert.throws(() => parseYaml('- a'), /"metadata" part is missing/);
  const secret = { metadata: { name: 's' }, data: { text: btoa('old'), same: btoa('keep'), bin: '/+8=' } };
  const plain = plainSecret(secret);
  assert.deepEqual(plain.data, { text: 'old', same: 'keep', bin: '/+8=' });
  assert.deepEqual(encodeSecret(plain, secret), secret);
  assert.deepEqual(encodeSecret({ ...plain, data: { ...plain.data, text: 'né', added: 'x' } }, secret).data, { text: 'bsOp', same: btoa('keep'), bin: '/+8=', added: btoa('x') });
  assert.throws(() => encodeSecret({ data: { pin: 1234 } }, secret), /quotes/);
  assert.deepEqual(lineDiff('a\nb\nc\nd\ne\nf', 'a\nb\nc\nX\ne\nf').map((r) => r.type + r.text), [' b', ' c', '-d', '+X', ' e', ' f']);
});

test('times use the local zone on a 12-hour clock', async () => {
  process.env.TZ = 'Asia/Kolkata';
  const { formatTime, formatLogLine, zoneOffset } = await import('../src/time.js');
  assert.equal(zoneOffset(), 'GMT+5:30');
  assert.match(formatTime('2026-12-29T16:50:16Z'), /10:20:16\s?PM/i);
  assert.match(formatTime('2026-12-29T18:30:05Z'), /30.*12:00:05\s?AM/i); // next day, midnight is 12 and not 0
  assert.match(formatLogLine('2026-12-29T16:50:16.123456789Z GET /'), /10:20:16.123\s?PM GET \/$/i);
  assert.equal(formatLogLine('no time here'), 'no time here');
});

test('admins edit details, and inactive users are locked out', async () => {
  const put = (id, body) => call(admin, 'PUT', `/users/${id}`, body);
  await setGrants([RULE]);
  const edited = (await put(devId, { username: 'Dev2', name: 'Dev Two', email: 'dev@example.com' })).data;
  assert.deepEqual([edited.username, edited.name, edited.email, edited.active, edited.grants.length], ['dev2', 'Dev Two', undefined, true, 1]);
  assert.equal((await put(devId, { username: 'root' })).status, 409);
  assert.equal((await put(devId, { name: '  ' })).status, 400);
  await put(devId, { username: 'dev' });

  const ws = await openLogs(dev);
  const closed = once(ws, 'close');
  const old = dev;
  assert.equal((await put(devId, { active: false })).data.active, false);
  await closed;
  assert.equal((await call(old, 'GET', '/contexts')).status, 401);
  const refused = await call(null, 'POST', '/auth/login', { username: 'dev', password: PASSWORD });
  assert.deepEqual([refused.status, refused.cookie], [403, undefined]);
  assert.equal((await call(null, 'POST', '/auth/login', { username: 'dev', password: 'wrong' })).status, 401, 'only the owner learns it is inactive');

  assert.equal((await put(devId, { active: true })).data.grants.length, 1);
  assert.equal((await call(old, 'GET', '/contexts')).status, 401, 'old sessions stay ended');
  dev = await signIn('dev');
  assert.ok(dev);

  const { id } = (await call(admin, 'GET', '/auth/state')).data.user;
  for (const body of [{ active: false }, { admin: false }, { password: 'something else' }]) assert.equal((await put(id, body)).status, 400);
  assert.equal((await put(id, { name: 'Root' })).status, 200);
});

test('rules for one user cannot overlap', async () => {
  const rule = (namespaces, context = 'staging') => ({ context, namespaces, permissions: { pods: ['view'] } });
  for (const pair of [[rule('*'), rule('*')], [rule(['team-a', 'team-b']), rule(['team-b', 'team-a'])], [rule('*'), rule('*', '*')], [rule('*', '*'), rule(['team-a'])]]) assert.equal((await setGrants(pair)).status, 400);
  for (const pair of [[rule('*'), rule('*', 'production')], [rule('*'), rule(['team-a'])], [rule(['team-a']), rule(['team-b'])], [rule(['team-a'], '*'), rule(['team-b'], '*')]]) assert.equal((await setGrants(pair)).status, 200);
  await setGrants([]);
});

test('renaming changes only the shown name', async () => {
  const rename = (cookie, name, context = 'staging') => call(cookie, 'PUT', '/clusters', { context, name });
  const shown = async (cookie) => (await call(cookie, 'GET', '/auth/state')).data.clusterNames;
  await setGrants([RULE]); // staging only
  assert.equal((await rename(dev, 'Mine')).status, 403);
  assert.equal((await rename(admin, ' Team cluster ')).status, 200);
  assert.equal((await rename(admin, 'Live', 'production')).status, 200);
  assert.deepEqual([await shown(admin), await shown(dev), await shown(null)], [{ staging: 'Team cluster', production: 'Live' }, { staging: 'Team cluster' }, {}]);
  for (const name of ['team CLUSTER', 'staging']) assert.equal((await rename(admin, name, 'production')).status, 409, name);
  assert.equal((await rename(admin, 'x'.repeat(61))).status, 400);
  assert.equal((await call(dev, 'GET', '/resources/pods?context=staging')).status, 200, 'rules still match');
  assert.ok((await call(admin, 'GET', '/clusters')).data.every((c) => !c.hidden), 'renaming does not hide or show');
  await rename(admin, '');
  await rename(admin, '', 'production');
  assert.deepEqual(await shown(admin), {});
});

test('hiding a cluster blocks it for everyone, and showing it brings it back', async () => {
  const hide = (cookie, hidden, context = 'staging') => call(cookie, 'PUT', '/clusters', { context, hidden });
  const names = async () => (await call(admin, 'GET', '/contexts')).data.map((c) => c.name);
  assert.equal((await hide(dev, true)).status, 403);
  assert.equal((await call(dev, 'GET', '/clusters')).status, 403);
  assert.equal((await hide(admin, true, 'nope')).status, 404);
  await call(admin, 'GET', '/metrics?context=staging');
  const ws = await openLogs(admin);
  const closed = once(ws, 'close');
  assert.equal((await hide(admin, true)).status, 200);
  await closed;
  assert.deepEqual(await names(), ['production']);
  assert.deepEqual((await call(admin, 'GET', '/clusters')).data.map((c) => [c.name, c.hidden]), [['staging', true], ['production', false]]);
  for (const url of ['/resources/pods', '/overview', '/counts', '/metrics', '/resources/pods/team-a/web-1']) assert.equal((await call(admin, 'GET', `${url}?context=staging`)).status, 404, url);
  assert.equal(await openLogs(admin), null);
  await hide(admin, false);
  assert.deepEqual(await names(), ['staging', 'production']);
  assert.equal((await call(admin, 'GET', '/resources/pods?context=staging')).status, 200);
  assert.equal((await call(admin, 'GET', '/metrics?context=staging')).status, 200);
});

test('signing out ends the session itself, with its streams', async () => {
  const cookie = await signIn('root');
  const other = await signIn('root');
  const [ws, kept] = [await openLogs(cookie), await openLogs(other)];
  const closed = once(ws, 'close');
  await call(cookie, 'POST', '/auth/logout');
  assert.equal((await call(admin, 'GET', '/audit?action=signout')).data.matching, 0, 'signing out is not recorded');
  await closed;
  assert.equal((await call(cookie, 'GET', '/contexts')).status, 401, 'a copy of the cookie is useless');
  assert.equal(await openLogs(cookie), null);
  assert.deepEqual([(await call(other, 'GET', '/contexts')).status, kept.readyState], [200, WebSocket.OPEN]);
  kept.close();

  const secret = query("SELECT value FROM settings WHERE key = 'secret'")[0].value;
  assert.equal(query('SELECT * FROM ended_sessions').length, 1);
  const { sub, v } = jwt.decode(other.split('=')[1]);
  const mint = (options) => `kubeatrium_session=${jwt.sign({ v }, secret, { subject: sub, ...options })}`;
  assert.equal((await call(mint({ expiresIn: 60 }), 'GET', '/contexts')).status, 401, 'tokens that cannot be ended are refused');
  const short = await openLogs(mint({ expiresIn: 2, jwtid: 'short' }));
  await once(short, 'close'); // an open stream does not outlive its session
});

test('pages cannot be framed', async () => {
  for (const url of ['/', '/api/auth/state']) {
    const { headers, status } = await fetch(app.url + url);
    if (url === '/' && status === 404) continue; // the page itself exists only after `yarn build`
    assert.deepEqual([headers.get('content-security-policy'), headers.get('x-frame-options'), headers.get('x-content-type-options')], ["frame-ancestors 'none'", 'DENY', 'nosniff'], url);
  }
});

test('the audit log also records forwards and administration', async () => {
  const latest = async () => (await call(admin, 'GET', '/audit')).data.entries[0];
  const f = (await call(admin, 'POST', '/portforwards', { context: 'staging', namespace: 'team-a', kind: 'pods', name: 'web-1', port: 80, localPort: 23600 })).data;
  let e = await latest();
  assert.deepEqual([e.action, e.name, e.port, e.error], ['forward', 'web-1', 80, undefined]);
  await call(admin, 'DELETE', `/portforwards/${f.id}`);
  assert.equal((await latest()).action, 'forward-stop');
  assert.equal((await call(admin, 'POST', '/portforwards', { context: 'staging', namespace: 'team-a', kind: 'nodes', name: 'x', port: 80 })).status, 400);

  const { id } = (await call(admin, 'POST', '/users', { username: 'temp', name: 'Temp', password: PASSWORD })).data;
  e = await latest();
  assert.deepEqual([e.user, e.action, e.target, e.changed], ['root', 'user-add', 'temp', ['Member']]);
  await call(admin, 'PUT', `/users/${id}`, { grants: [RULE] });
  e = await latest();
  assert.deepEqual([e.action, e.changed, e.rules.length, e.clusters], ['access', ['now 1 access rule'], 1, [{ context: 'staging', change: 'added' }]]);
  await call(admin, 'PUT', `/users/${id}`, { grants: [{ ...RULE, namespaces: ['team-b'] }, { ...RULE, context: 'production' }] });
  assert.deepEqual((await latest()).clusters, [{ context: 'staging', change: 'changed' }, { context: 'production', change: 'added' }]);
  await call(admin, 'PUT', `/users/${id}`, { grants: [{ ...RULE, context: 'production' }] });
  assert.deepEqual((await latest()).clusters, [{ context: 'staging', change: 'removed' }], 'untouched clusters are left out');
  await call(admin, 'PUT', `/users/${id}`, { admin: true, password: 'super secret' });
  e = await latest();
  assert.deepEqual([e.action, e.changed], ['user-edit', ['made Administrator', 'password reset']]);
  await call(admin, 'DELETE', `/users/${id}`);
  e = await latest();
  assert.deepEqual([e.action, e.target], ['user-delete', 'temp']);
  await call(admin, 'PUT', '/clusters', { context: 'staging', name: 'Test' });
  assert.deepEqual((await latest()).changed, ['renamed to Test']);
  await call(admin, 'PUT', '/clusters', { context: 'staging', name: '' });
  await signIn('root');
  assert.deepEqual([(await latest()).action, (await latest()).address], ['signin', undefined]);
  assert.ok(!JSON.stringify(query('SELECT * FROM audit')).includes('super secret'));
});

test('password changes end other sessions', async () => {
  const other = await signIn('dev');
  assert.equal((await call(dev, 'PUT', '/auth/password', { current: 'wrong', next: 'another pass' })).status, 400);
  const changed = await call(dev, 'PUT', '/auth/password', { current: PASSWORD, next: 'another pass' });
  assert.equal(changed.status, 200);
  assert.equal((await call(other, 'GET', '/contexts')).status, 401);
  assert.equal((await call(changed.cookie, 'GET', '/contexts')).status, 200);
});

test('the last administrator is protected and deleted users are signed out', async () => {
  const [root] = (await call(admin, 'GET', '/users')).data;
  assert.equal((await call(admin, 'PUT', `/users/${root.id}`, { admin: false, grants: [] })).status, 400);
  assert.equal((await call(admin, 'DELETE', `/users/${root.id}`)).status, 400);
  const cookie = await signIn('dev', 'another pass');
  assert.equal((await call(admin, 'DELETE', `/users/${devId}`)).status, 200);
  assert.equal((await call(cookie, 'GET', '/contexts')).status, 401);
});

test('wrong passwords from one address do not lock out another', async () => {
  const tryFrom = async (address, username, password = 'bad') => (await call(null, 'POST', '/auth/login', { username, password }, { 'x-forwarded-for': address })).status;
  for (let i = 0; i < 5; i++) assert.equal(await tryFrom('203.0.113.9', 'root'), 401);
  assert.equal(await tryFrom('203.0.113.9', 'root', PASSWORD), 429);
  assert.equal(await tryFrom('198.51.100.7, 203.0.113.9', 'root', PASSWORD), 429, 'only the address the proxy added counts');
  assert.equal(await tryFrom('203.0.113.9, 198.51.100.7', 'root', PASSWORD), 200);
  const entries = (await call(admin, 'GET', '/audit')).data.entries.slice(0, 2);
  assert.deepEqual(entries.map((e) => [e.user, e.action, e.address]), [['root', 'signin', '198.51.100.7'], ['root', 'lockout', '203.0.113.9']]);
  for (let i = 0; i < 15; i++) assert.equal(await tryFrom('203.0.113.9', `guess-${i}`), 401);
  assert.equal(await tryFrom('203.0.113.9', 'someone-else'), 429, 'one address cannot try many names');

  const { callerAddress } = await import('../server/auth.js');
  assert.equal(callerAddress('2001:db8::1'), callerAddress('2001:DB8:0:0:ffff::2'));
  assert.notEqual(callerAddress('2001:db8::1'), callerAddress('2001:db8:0:1::1'));
  for (const bad of [undefined, '', 'unknown', '1.2.3.4:99']) assert.equal(callerAddress(bad), null);
});

test('repeated wrong passwords are slowed down', async () => {
  const tries = await Promise.all(Array.from({ length: 8 }, () => call(null, 'POST', '/auth/login', { username: 'root', password: 'bad' })));
  assert.equal(tries.filter((t) => t.status === 401).length, 5);
  assert.equal((await call(null, 'POST', '/auth/login', { username: 'root', password: PASSWORD })).status, 429);
});
