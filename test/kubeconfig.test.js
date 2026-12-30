import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { startFakeCluster } from './fake-cluster.js';
import { contextInitials, isProd, kubectl, namesBesideFile, setClusterNames, shortContext } from '../src/util.js';

const home = mkdtempSync(path.join(tmpdir(), 'kubeatrium-home-'));
const kubeDir = path.join(home, '.kube');
process.env.HOME = home;
process.env.KUBECONFIG = path.join(kubeDir, 'config'); // the main file is also in the folder: must not show twice

let dev, prod, kube;
before(async () => {
  mkdirSync(path.join(kubeDir, 'cache'), { recursive: true });
  dev = await startFakeCluster(path.join(kubeDir, 'config'));
  prod = await startFakeCluster(path.join(kubeDir, 'config-prod')); // same context names, another cluster
  writeFileSync(path.join(kubeDir, 'notes.txt'), 'not: [a kubeconfig');
  writeFileSync(path.join(kubeDir, 'empty'), '');
  writeFileSync(path.join(kubeDir, 'leftover'), JSON.stringify({ contexts: [{ name: 'default', context: { cluster: 'default', user: 'default' } }], clusters: [{ name: 'default', cluster: { server: '' } }], users: [] }));
  kube = await import('../server/kube.js');
});
after(() => {
  dev.close();
  prod.close();
  rmSync(home, { recursive: true });
});

test('every config file is listed, and same names stay apart', () => {
  const list = kube.listContexts();
  assert.deepEqual(list.map((c) => c.name), ['staging', 'production', 'staging [config-prod]', 'production [config-prod]']);
  assert.deepEqual(list.map((c) => c.current), [true, false, false, false]);
  assert.notEqual(list[0].server, list[2].server);
});

test('each cluster gets only its own requests', async () => {
  const calls = () => [dev, prod].map((c) => c.requests.filter((r) => r.endsWith('/pods')).length);
  await kube.listResources('staging', 'pods');
  assert.deepEqual(calls(), [1, 0]);
  await kube.listResources('staging [config-prod]', 'pods');
  assert.deepEqual(calls(), [1, 1]);
  await kube.deleteResource('staging [config-prod]', 'pods', 'team-a', 'web-1');
  assert.deepEqual([dev, prod].map((c) => c.requests.filter((r) => r.startsWith('DELETE')).length), [0, 1]);
});

test('new files appear on reload', async () => {
  const extra = await startFakeCluster(path.join(kubeDir, 'another'));
  kube.reloadKubeconfig();
  extra.close();
  const names = kube.listContexts().map((c) => c.name);
  assert.ok(names.includes('staging [another]'));
  assert.equal(names[0], 'staging', 'existing ids keep their meaning');
});

test('files that change are noticed without a reload', () => {
  const names = () => kube.listContexts().map((c) => c.name);
  writeFileSync(path.join(kubeDir, 'dropped-in'), JSON.stringify({ contexts: [{ name: 'x', context: { cluster: 'x' } }], clusters: [{ name: 'x', cluster: { server: 'https://192.0.2.1' } }] }));
  assert.ok(!names().includes('x [dropped-in]'));
  kube.reloadIfChanged();
  assert.ok(names().includes('x [dropped-in]'));
  rmSync(path.join(kubeDir, 'dropped-in'));
  kube.reloadIfChanged();
  assert.ok(!names().includes('x [dropped-in]'));
});

test('a file kubectl refuses is skipped and named, and the others keep working', () => {
  const file = path.join(kubeDir, 'config');
  const good = readFileSync(file, 'utf8');
  const names = () => kube.listContexts().map((c) => c.name);
  const before = names();
  writeFileSync(file, good.replace('"apiVersion":"v1"', '"apiVersion":"v"'));
  kube.reloadIfChanged();
  assert.deepEqual(names(), before.filter((n) => n.includes('[')), 'no other cluster takes over a name');
  assert.deepEqual(kube.listConfigProblems(), [{ file: 'config', path: '~/.kube/config', problem: 'Its "apiVersion" line must say v1.' }], 'other things in the folder are not mentioned');
  writeFileSync(file, 'clusters: [');
  kube.reloadKubeconfig();
  assert.match(kube.listConfigProblems()[0].problem, /mistake in it near line/);
  writeFileSync(path.join(kubeDir, 'config-broken'), good.replace('"kind":"Config"', '"kind":"Konfig"'));
  writeFileSync(file, good);
  kube.reloadKubeconfig();
  assert.deepEqual([names(), kube.listConfigProblems().map((p) => p.file)], [before, ['config-broken']]);
  rmSync(path.join(kubeDir, 'config-broken'));
  kube.reloadKubeconfig();
  assert.deepEqual(kube.listConfigProblems(), []);
});

test('labels and kubectl commands point at the right file', () => {
  const id = 'kubernetes-admin@kubernetes [config-prod]';
  assert.equal(kubectl(id, 'get', 'pods'), 'kubectl get pods --kubeconfig ~/.kube/config-prod --context kubernetes-admin@kubernetes');
  assert.equal(kubectl('staging', 'get', 'pods'), 'kubectl get pods --context staging');
  assert.equal(kubectl('staging [uploaded/uat.yaml]', 'get', 'pods'), 'kubectl get pods --kubeconfig uat.yaml --context staging');
  assert.equal(contextInitials('staging [uploaded/config-uat]'), 'CU');
  assert.equal(contextInitials(id), 'CP');
  assert.equal(isProd({ name: id }), true);
  assert.equal(shortContext('arn:aws:eks:ap-south-1:123456789012:cluster/shop [config-eks]'), 'shop [config-eks]');
});

test('the file is left out of a name only where it is shown beside it', () => {
  const id = 'kubernetes-admin@kubernetes [config-prod]';
  setClusterNames({ 'kubernetes-admin@kubernetes': 'UAT' });
  assert.deepEqual(namesBesideFile(id, 'config-prod'), { title: 'kubernetes-admin@kubernetes', original: 'kubernetes-admin@kubernetes' }, 'not the name given to the one in the main file');
  assert.equal(shortContext(id), id);
  assert.deepEqual(namesBesideFile('arn:aws:eks:ap-south-1:123456789012:cluster/shop [uploaded/eks.yaml]', 'eks.yaml'), { title: 'shop', original: 'arn:aws:eks:ap-south-1:123456789012:cluster/shop' });
  assert.equal(namesBesideFile('odd [name]', 'config').original, 'odd [name]', 'brackets of its own stay');
  setClusterNames({ [id]: 'Production' });
  assert.deepEqual(namesBesideFile(id, 'config-prod'), { title: 'Production', original: 'kubernetes-admin@kubernetes' });
  setClusterNames({});
});

test('a new name is only a label', () => {
  const id = 'kubernetes-admin@kubernetes [config-prod]';
  setClusterNames({ [id]: 'Main site', staging: 'Shop production' });
  assert.deepEqual([shortContext(id), contextInitials(id)], ['Main site', 'MS']);
  assert.equal(kubectl(id, 'get', 'pods'), 'kubectl get pods --kubeconfig ~/.kube/config-prod --context kubernetes-admin@kubernetes');
  assert.equal(isProd({ name: id }), true, 'renaming cannot remove the production warning');
  assert.equal(isProd({ name: 'staging' }), true, 'but it can add one');
  setClusterNames({});
});
