import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordSample } from '../shared/usage.js';

const WINDOW = { points: 3, ms: 3000 };
const u = { cpu: 1, memory: 2 };
const both = { nodes: true, pods: true };
const full = (at) => ({ at, nodes: { n1: u }, pods: { 'team-a/web': u } });
const KEYS = ['cluster', 'namespace/team-a', 'node/n1', 'pod/team-a/web'];
const keys = (history) => [...history.keys()].sort();

test('a failed metrics sample keeps the trend history', () => {
  const history = new Map();
  recordSample(history, full(1000), both, WINDOW);
  recordSample(history, { at: 2000, nodes: {}, pods: {} }, { nodes: false, pods: false }, WINDOW);
  assert.deepEqual(keys(history), KEYS);
  recordSample(history, full(3000), both, WINDOW);
  assert.deepEqual(history.get('pod/team-a/web').map((p) => p.t), [1000, 3000]);
});

test('only a list that answered can show that something is gone', () => {
  const history = new Map();
  recordSample(history, full(1000), both, WINDOW);
  recordSample(history, { at: 2000, nodes: {}, pods: {} }, { nodes: false, pods: true }, WINDOW);
  assert.deepEqual(keys(history), ['cluster', 'node/n1']);
});

test('history never reaches back further than its window', () => {
  const history = new Map();
  recordSample(history, full(1000), both, WINDOW);
  recordSample(history, full(9000), both, WINDOW);
  assert.deepEqual(history.get('cluster').map((p) => p.t), [9000]);
  recordSample(history, { at: 20000, nodes: {}, pods: {} }, { nodes: false, pods: false }, WINDOW);
  assert.equal(history.size, 0);
});
