import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { startFakeCluster } from './fake-cluster.js';

const home = mkdtempSync(path.join(tmpdir(), 'kubeatrium-upload-'));
process.env.HOME = home;
process.env.KUBEATRIUM_HOME = path.join(home, 'data');
process.env.KUBECONFIG = path.join(home, 'main');

const PASSWORD = 'correct horse';
const ID = 'staging [uploaded/uat.yaml]';
let app, main, uat, other, admin, member, memberId, readUpload;
const read = (name) => readFileSync(path.join(home, name), 'utf8');
async function call(cookie, method, url, body) {
  const res = await fetch(`${app.url}/api${url}`, { method, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', cookie: cookie || '' } });
  return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const upload = (file, content, replace) => call(admin, 'POST', '/configs', { file, content, replace });
const names = async (cookie = admin) => (await call(cookie, 'GET', '/contexts')).data.map((c) => c.name);

before(async () => {
  main = await startFakeCluster(path.join(home, 'main'));
  uat = await startFakeCluster(path.join(home, 'uat'));
  other = await startFakeCluster(path.join(home, 'other'));
  const { startServer } = await import('../server/index.js');
  ({ readUpload } = await import('../server/upload.js'));
  app = await startServer({ port: 0 });
  admin = (await call(null, 'POST', '/auth/setup', { username: 'root', name: 'Root', password: PASSWORD, token: app.openUrl.split('setup=')[1] })).cookie;
  const grants = [{ context: 'staging', namespaces: '*', permissions: { pods: ['view'] } }];
  memberId = (await call(admin, 'POST', '/users', { username: 'dev', name: 'Dev', password: PASSWORD, grants })).data.id;
  member = (await call(null, 'POST', '/auth/login', { username: 'dev', password: PASSWORD })).cookie;
});
after(() => {
  app?.close();
  for (const c of [main, uat, other]) c?.close();
  rmSync(home, { recursive: true });
});

test('an uploaded file adds its clusters, next to the ones already there', async () => {
  const { status, data } = await upload('uat.yaml', read('uat'));
  assert.equal(status, 200, data.message);
  assert.deepEqual(await names(), ['staging', 'production', ID, 'production [uploaded/uat.yaml]']);
  assert.equal((await call(admin, 'GET', `/resources/pods?context=${encodeURIComponent(ID)}`)).data.length, 3);
  assert.ok(uat.requests.some((r) => r.endsWith('/pods')));
  const files = (await call(admin, 'GET', '/configs')).data;
  assert.deepEqual(files.map((f) => [f.file, f.uploadedBy, f.clusters.map((c) => c.name)]), [['uat.yaml', 'root', [ID, 'production [uploaded/uat.yaml]']]], 'only uploaded ones');
  assert.match(files[0].clusters[0].server, /^http/);
  assert.ok(!JSON.stringify(files).includes('content'), 'credentials stay on the server');
});

test('only administrators see, upload and remove files, and members need a rule for the new cluster', async () => {
  for (const [m, u, b] of [['GET', '/configs'], ['POST', '/configs', { file: 'x', content: read('uat') }], ['DELETE', '/configs/uat.yaml']]) {
    assert.equal((await call(member, m, u, b)).status, 403, `${m} ${u}`);
    assert.equal((await call(null, m, u, b)).status, 401, `${m} ${u}`);
  }
  assert.deepEqual(await names(member), ['staging']);
});

test('replacing has to be asked for, and cannot point a name at another cluster', async () => {
  assert.equal((await upload('uat.yaml', read('uat'))).status, 409);
  assert.equal((await upload('uat.yaml', read('uat'), true)).status, 200);
  const moved = await upload('uat.yaml', read('other'), true);
  assert.equal(moved.status, 409);
  assert.match(moved.data.message, /for a different cluster/);
});

test('removing a file removes its clusters, rules, names and every trace of its credentials', async () => {
  const grants = ['staging', ID].map((context) => ({ context, namespaces: '*', permissions: { pods: ['view'] } }));
  assert.equal((await call(admin, 'PUT', `/users/${memberId}`, { grants })).status, 200);
  assert.deepEqual(await names(member), ['staging', ID]);
  await call(admin, 'PUT', '/clusters', { context: ID, name: 'My UAT' });
  const traces = () => ['', '-wal'].map((s) => path.join(home, 'data', `kubeatrium.db${s}`)).filter(existsSync).filter((f) => readFileSync(f, 'latin1').includes('"kind":"Config"')).length;
  assert.ok(traces() > 0);
  assert.equal((await call(admin, 'DELETE', '/configs/uat.yaml')).status, 200);
  assert.equal(traces(), 0);
  assert.deepEqual(await names(), ['staging', 'production']);
  assert.equal((await call(admin, 'GET', `/resources/pods?context=${encodeURIComponent(ID)}`)).status, 404);
  assert.equal((await upload('uat.yaml', read('other'))).status, 200, 'now the name may mean another cluster');
  assert.deepEqual(await names(member), ['staging'], 'which the old rule does not cover');
  assert.deepEqual((await call(admin, 'GET', '/auth/state')).data.clusterNames, {});
  assert.equal((await call(admin, 'DELETE', '/configs/main')).status, 404, 'files that were not uploaded are left alone');
});

test('uploads and removals are in the audit log, without credentials', async () => {
  const { entries } = (await call(admin, 'GET', '/audit?action=config')).data;
  assert.deepEqual(entries.map((e) => [e.changed[0], !!e.error]).reverse(), [['uploaded uat.yaml', false], ['uploaded uat.yaml', true], ['replaced uat.yaml', false], ['uploaded uat.yaml', true], ['removed uat.yaml', false], ['uploaded uat.yaml', false]]);
  assert.ok(!JSON.stringify(entries).includes('token'));
  const sizeOf = async (size) => (await call(admin, 'GET', `/audit?size=${size}`)).data.size;
  assert.deepEqual([await sizeOf(10), await sizeOf(50), await sizeOf(9999), await sizeOf('x')], [10, 50, 10, 10], 'only the offered page sizes');
});

const config = (user = {}, cluster = {}) => JSON.stringify({
  clusters: [{ name: 'c', cluster: { server: 'https://192.0.2.1:6443', ...cluster } }], users: [{ name: 'u', user }], contexts: [{ name: 'x', context: { cluster: 'c', user: 'u' } }],
});
const EKS = 'https://ABC123.gr7.ap-south-1.eks.amazonaws.com';
const GKE = 'https://gke-abc-123.asia-south1.gke.goog';
const aws = (args, env, command = 'aws', cluster = { server: command === 'aws' ? EKS : GKE }) => config({ exec: { apiVersion: 'client.authentication.k8s.io/v1beta1', command, args, env } }, cluster);

test('sign-in methods that are safe to upload are accepted', () => {
  for (const text of [
    config({ token: 't' }), config({ 'client-certificate-data': 'YQ==', 'client-key-data': 'YQ==' }), config({ token: 't' }, { 'insecure-skip-tls-verify': true }),
    aws(['--region', 'ap-south-1', 'eks', 'get-token', '--cluster-name', 'shop', '--output', 'json'], [{ name: 'AWS_PROFILE', value: 'eks-admin' }]),
    aws(['eks', 'get-token', '--cluster-name', 'shop', '--role-arn', 'arn:aws:iam::123456789012:role/dev']), aws(null, null, 'gke-gcloud-auth-plugin'),
  ]) assert.equal(readUpload(text).contexts[0].name, 'x');
});

test('an uploaded file cannot run commands or read files on the server', () => {
  const refused = [
    ...['sh', '/tmp/aws', './aws', '../aws', 'aws-iam-authenticator'].map((c) => aws(['eks', 'get-token', '--cluster-name', 'x'], null, c)),
    aws(['s3', 'cp', '/etc/passwd', 's3://bucket']), aws(['eks', 'get-token', '--cluster-name', 'file:///etc/passwd']), aws(['eks', 'get-token', '--cluster-name', 'http://192.0.2.9/']),
    aws(['eks', 'get-token', '--endpoint-url', 'https://evil.example']), aws(['eks', 'get-token', '--cluster-name']), aws(['eks', 'get-token', '--cluster-name', '--debug']), aws(['eks get-token']), aws([['eks'], 'get-token']),
    aws(['eks', 'get-token'], [{ name: 'AWS_CONFIG_FILE', value: '/tmp/x' }]), aws(['eks', 'get-token'], [{ name: 'PATH', value: '/tmp' }]), aws(['eks', 'get-token'], [{ name: 'AWS_PROFILE', value: 'file:///x' }]),
    aws(['--x'], null, 'gke-gcloud-auth-plugin'),
    config({ 'auth-provider': { name: 'gcp', config: { 'cmd-path': 'sh' } } }), config({ tokenFile: '/etc/passwd' }), config({ 'client-key': '/root/key' }), config({ as: 'someone', token: 't' }),
    config({ token: ['x'] }), config({}, { 'certificate-authority': '/etc/ssl/ca' }), config({}, { server: 'file:///etc/passwd' }),
  ];
  for (const text of refused) assert.throws(() => readUpload(text), (err) => err.status === 400, text);
});

test('other files are refused with a reason that quotes nothing from them', () => {
  for (const text of ['', 'hello', 'a: [secret-value', '[]', '{}', 'null', JSON.stringify({ contexts: [{ name: 'x', context: { cluster: 'gone' } }] })]) {
    assert.throws(() => readUpload(text), (err) => err.status === 400 && !err.message.includes('secret-value'), text);
  }
});

test("this machine's cloud sign-in only goes to the cloud's own addresses", () => {
  const getToken = ['eks', 'get-token', '--cluster-name', 'shop'];
  const eks = (cluster) => aws(getToken, null, 'aws', cluster);
  const gke = (cluster) => aws(null, null, 'gke-gcloud-auth-plugin', cluster);
  for (const server of ['https://abc.yl4.cn-north-1.eks.amazonaws.com.cn', 'https://abc.eks-cluster.ap-south-1.api.aws']) assert.ok(readUpload(eks({ server })), server);
  const refused = [
    ...['https://192.0.2.1:6443', 'https://evil.example', 'https://eks.amazonaws.com.evil.example', 'https://evil.example/x.eks.amazonaws.com', 'https://a.eks.amazonaws.com@evil.example', 'http://abc.gr7.ap-south-1.eks.amazonaws.com', GKE].map((server) => eks({ server })),
    ...['https://192.0.2.1', EKS].map((server) => gke({ server })),
    ...[{ 'proxy-url': 'http://192.0.2.9:3128' }, { 'tls-server-name': 'evil.example' }, { 'insecure-skip-tls-verify': true }].map((extra) => eks({ server: EKS, ...extra })),
  ];
  for (const text of refused) assert.throws(() => readUpload(text), /cloud sign-in/, text);
});
