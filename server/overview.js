import { eventTime, nodeStatus, podStatus, restarts, statusTone } from '../shared/status.js';
import { aggregate, podResources, podUsage } from '../shared/usage.js';
import { parseCpu, parseMemory } from '../shared/quantity.js';

const MAX_ROWS = 10;
const RESTART_ALERT = 5;
const TONE_ORDER = { critical: 0, warning: 1, good: 2, neutral: 3 };

const id = ({ metadata: m }) => ({ uid: m.uid, name: m.name, namespace: m.namespace });
const top = (items) => ({ total: items.length, items: items.slice(0, MAX_ROWS) });

// Turns full lists into the few numbers and rows the Overview page shows. A list is null when the user may not view it.
export function summarize({ pods, nodes, deployments, statefulsets, daemonsets, jobs, warnings }, { metrics, history, namespace }) {
  const replicas = (kind, list) => list?.map((o) => ({ ...id(o), kind, ready: o.status?.readyReplicas || 0, want: o.spec.replicas ?? 0 }));
  const workloads = {
    deployments: replicas('deployments', deployments),
    statefulsets: replicas('statefulsets', statefulsets),
    daemonsets: daemonsets?.map((o) => ({ ...id(o), kind: 'daemonsets', ready: o.status?.numberReady || 0, want: o.status?.desiredNumberScheduled || 0 })),
  };
  const visible = Object.values(workloads).filter(Boolean);
  const all = visible.flat();
  const health = (list) => (list ? { total: list.length, healthy: list.filter((w) => w.ready >= w.want).length } : null);

  return {
    nodes: nodes && { total: nodes.length, ready: nodes.filter((n) => nodeStatus(n).startsWith('Ready')).length },
    ...podHealth(pods),
    deployments: health(workloads.deployments),
    statefulsets: health(workloads.statefulsets),
    daemonsets: health(workloads.daemonsets),
    degraded: visible.length ? { of: all.length, ...top(all.filter((w) => w.ready < w.want)) } : null,
    jobs: jobs && { total: jobs.length, failed: jobs.filter((j) => (j.status?.conditions || []).some((c) => c.type === 'Failed' && c.status === 'True')).length },
    warnings: warnings && top([...warnings].sort((a, b) => new Date(eventTime(b)) - new Date(eventTime(a)))
      .map((e) => ({ ...id(e), reason: e.reason, message: e.message, time: eventTime(e), object: { kind: e.involvedObject.kind, name: e.involvedObject.name } }))),
    usage: pods && usage({ pods, nodes, metrics, history, namespace }),
  };
}

function podHealth(pods) {
  if (!pods) return { pods: null, attention: null };
  const tones = { good: 0, warning: 0, critical: 0, neutral: 0 };
  const rows = pods.map((p) => {
    const status = podStatus(p);
    const tone = statusTone(status);
    tones[tone]++;
    return { ...id(p), status, tone, restarts: restarts(p), created: p.metadata.creationTimestamp };
  });
  const attention = rows
    .filter((r) => r.tone === 'critical' || r.tone === 'warning' || r.restarts >= RESTART_ALERT)
    .sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone] || b.restarts - a.restarts);
  return { pods: { total: pods.length, tones }, attention: top(attention) };
}

// The whole cluster (node metrics against allocatable) or, with a namespace selected, just its pods.
function usage({ pods, nodes, metrics, history, namespace }) {
  if (!metrics.available) return { available: false, error: metrics.error };
  const sum = aggregate(pods, metrics, () => 'all')[0] || { cpu: 0, memory: 0, reqCpu: 0, reqMem: 0, limCpu: 0, limMem: 0 };
  const perNode = namespace ? [] : Object.values(metrics.nodes);
  const add = (list, fn) => list.reduce((total, x) => total + fn(x), 0);
  const busiest = (key, req, lim) => pods
    .filter((p) => podUsage(metrics, p))
    .map((p) => ({ ...id(p), used: podUsage(metrics, p)[key], requested: podResources(p)[req], limit: podResources(p)[lim] }))
    .sort((a, b) => b.used - a.used)
    .slice(0, MAX_ROWS);
  return {
    available: true,
    used: perNode.length ? { cpu: add(perNode, (u) => u.cpu), memory: add(perNode, (u) => u.memory) } : { cpu: sum.cpu, memory: sum.memory },
    requested: { cpu: sum.reqCpu, memory: sum.reqMem },
    limits: { cpu: sum.limCpu, memory: sum.limMem },
    capacity: !namespace && nodes ? { cpu: add(nodes, (n) => parseCpu(n.status?.allocatable?.cpu)), memory: add(nodes, (n) => parseMemory(n.status?.allocatable?.memory)) } : null,
    history: history || null,
    topCpu: busiest('cpu', 'reqCpu', 'limCpu'),
    topMemory: busiest('memory', 'reqMem', 'limMem'),
  };
}
