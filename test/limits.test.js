import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beyondNamespace } from '../server/limits.js';

const app = { name: 'app', image: 'nginx:1' };
const deployment = (spec = {}) => ({ metadata: { name: 'web' }, spec: { replicas: 1, template: { metadata: { labels: { app: 'web' } }, spec: { containers: [app], ...spec } } } });
const change = (spec, live = deployment()) => beyondNamespace('deployments', live, { spec: { template: { spec } } });
const withContext = (securityContext) => change({ containers: [{ ...app, securityContext }] });

test('normal changes are allowed', () => {
  assert.equal(beyondNamespace('deployments', deployment(), { spec: { replicas: 3 }, metadata: { labels: { a: 'b' } } }), null);
  assert.equal(change({ containers: [{ ...app, image: 'nginx:2', env: [{ name: 'A', value: 'b' }], resources: { limits: { memory: '1Gi' } }, ports: [{ containerPort: 80 }] }] }), null);
  assert.equal(change({ volumes: [{ name: 'c', configMap: { name: 'settings' } }, { name: 'e', emptyDir: {} }, { name: 'p', persistentVolumeClaim: { claimName: 'data' } }] }), null);
  assert.equal(withContext({ runAsUser: 1000, privileged: false, allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'], add: ['NET_BIND_SERVICE'] }, seccompProfile: { type: 'RuntimeDefault' } }), null);
  assert.equal(beyondNamespace('configmaps', { data: {} }, { data: { privileged: 'true' } }), null);
});

test('access to the server is refused, however it is written', () => {
  for (const spec of [{ hostNetwork: true }, { hostPID: true }, { hostIPC: true }, { volumes: [{ name: 'h', hostPath: { path: '/' } }] }, { securityContext: { windowsOptions: { hostProcess: true } } }, { securityContext: { seccompProfile: { type: 'Unconfined' } } }]) {
    assert.match(change(spec), /Only administrators can use/, JSON.stringify(spec));
  }
  for (const context of [{ privileged: true }, { capabilities: { add: ['SYS_ADMIN'] } }, { capabilities: { add: ['cap_sys_admin'] } }, { capabilities: { add: ['ALL'] } }, { procMount: 'Unmasked' }, { appArmorProfile: { type: 'Unconfined' } }, { seLinuxOptions: { type: 'spc_t' } }]) {
    assert.match(withContext(context), /Only administrators can use/, JSON.stringify(context));
  }
  const privileged = { ...app, securityContext: { privileged: true } };
  assert.match(change({ initContainers: [privileged] }), /"privileged"/);
  const annotations = { 'container.apparmor.security.beta.kubernetes.io/app': 'unconfined' };
  assert.match(beyondNamespace('deployments', deployment(), { spec: { template: { metadata: { annotations } } } }), /appArmorProfile/);
  assert.match(beyondNamespace('cronjobs', { spec: { schedule: '* * * * *', jobTemplate: { spec: { template: { spec: { containers: [app] } } } } } }, { spec: { jobTemplate: { spec: { template: { spec: { hostPID: true } } } } } }), /"hostPID"/);
  assert.match(beyondNamespace('deployments', deployment(), { spec: { template: { spec: { containers: [privileged] } } } }), /"privileged"/);
});

test('pods that already have access to the server cannot be taken over', () => {
  const live = deployment({ hostNetwork: true });
  assert.match(change({ containers: [{ ...app, image: 'mine' }] }, live), /can change these pods/);
  assert.match(change({ hostPID: true }, live), /use "hostPID"/);
  assert.equal(beyondNamespace('deployments', live, { spec: { replicas: 0 } }), null, 'nothing about the pods changes');
  assert.equal(change({ hostNetwork: null }, live), null, 'giving the access up is fine');
  assert.match(beyondNamespace('pods', { metadata: {}, spec: { hostNetwork: true, containers: [app] } }, { spec: { containers: [{ ...app, image: 'mine' }] } }), /can change these pods/);
});

test('the service account stays as it is', () => {
  const live = deployment({ serviceAccountName: 'web', serviceAccount: 'web' });
  assert.match(change({ serviceAccountName: 'admin' }), /service account/);
  assert.match(change({ serviceAccount: 'admin' }), /service account/);
  assert.match(change({ serviceAccountName: null, serviceAccount: null }, live), /service account/);
  assert.equal(change({ containers: [{ ...app, image: 'nginx:2' }] }, live), null);
});

test('a service cannot take over addresses', () => {
  const service = (spec = {}) => ({ metadata: { name: 'web' }, spec: { selector: { app: 'web' }, ports: [{ port: 80 }], ...spec } });
  const edit = (spec, live = service()) => beyondNamespace('services', live, { spec });
  assert.equal(edit({ ports: [{ port: 81 }] }), null);
  assert.match(edit({ externalIPs: ['192.0.2.7'] }), /externalIPs/);
  const taken = service({ externalIPs: ['192.0.2.7'] });
  assert.match(edit({ selector: { app: 'mine' } }, taken), /externalIPs/, 'nor can the traffic of one be redirected');
  assert.equal(edit({ externalIPs: null }, taken), null, 'giving the address up is fine');
});

test('an ingress cannot claim other traffic', () => {
  const rule = (host, path = '/', service = 'web') => ({ host, http: { paths: [{ path, pathType: 'Prefix', backend: { service: { name: service, port: { number: 80 } } } }] } });
  const live = { metadata: { name: 'web', annotations: { a: '1' } }, spec: { ingressClassName: 'nginx', tls: [{ hosts: ['a.example'], secretName: 'old' }], rules: [rule('a.example')] } };
  const edit = (patch) => beyondNamespace('ingresses', live, patch);
  assert.equal(edit({ spec: { rules: [rule('a.example', '/', 'web-2')], tls: [{ hosts: ['a.example'], secretName: 'new' }] }, metadata: { labels: { a: 'b' } } }), null);
  for (const patch of [{ spec: { rules: [rule('b.example')] } }, { spec: { rules: [rule('a.example', '/login')] } }, { spec: { rules: [rule('a.example'), rule('b.example')] } },
    { spec: { tls: [{ hosts: ['b.example'] }] } }, { spec: { ingressClassName: 'other' } }, { spec: { defaultBackend: { service: { name: 'web' } } } },
    { metadata: { annotations: { 'nginx.ingress.kubernetes.io/server-snippet': 'x' } } }, { metadata: { annotations: { a: null } } }]) {
    assert.match(edit(patch), /take over traffic/, JSON.stringify(patch));
  }
});
