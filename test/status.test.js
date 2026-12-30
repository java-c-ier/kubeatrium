import { test } from 'node:test';
import assert from 'node:assert/strict';
import { podStatus, statusTone } from '../shared/status.js';

test('a running sidecar does not make a pod look like it is still starting', () => {
  const running = { running: {} };
  const status = (init, restartPolicy) => podStatus({
    metadata: {},
    spec: { initContainers: [{ name: 'a', restartPolicy }], containers: [{ name: 'app' }] },
    status: { phase: 'Running', initContainerStatuses: [{ name: 'a', ...init }], containerStatuses: [{ name: 'app', state: running }] },
  });
  assert.equal(status({ started: true, state: running }, 'Always'), 'Running');
  assert.equal(status({ started: false, state: running }, 'Always'), 'Init', 'the sidecar itself is still starting');
  assert.equal(status({ started: true, state: running }), 'Init', 'a normal init container has to finish');
  assert.equal(status({ state: { waiting: { reason: 'CrashLoopBackOff' } } }, 'Always'), 'Init:CrashLoopBackOff');
});

test('a failing init container is shown as failing, not as waiting', () => {
  for (const status of ['Init:CrashLoopBackOff', 'Init:ImagePullBackOff', 'Init:Error', 'Init:OOMKilled']) assert.equal(statusTone(status), 'critical', status);
  for (const status of ['Init', 'Init:ContainerCreating', 'PodInitializing', 'Pending']) assert.equal(statusTone(status), 'warning', status);
});
