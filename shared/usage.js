import { parseCpu, parseMemory } from './quantity.js';

// CPU and memory of pods: live usage, requests and limits. Shared by the UI and the server's overview.
export function podUsage(metrics, pod) {
  return metrics?.pods?.[`${pod.metadata.namespace}/${pod.metadata.name}`] || null;
}

// Sum of container requests/limits. A limit of 0 means "no limit set" for at least one container.
export function containerResources(c) {
  const r = c.resources || {};
  return {
    reqCpu: parseCpu(r.requests?.cpu),
    reqMem: parseMemory(r.requests?.memory),
    limCpu: parseCpu(r.limits?.cpu),
    limMem: parseMemory(r.limits?.memory),
  };
}

export function podResources(pod) {
  return pod.spec.containers.map(containerResources).reduce(
    (a, c) => ({ reqCpu: a.reqCpu + c.reqCpu, reqMem: a.reqMem + c.reqMem, limCpu: a.limCpu + c.limCpu, limMem: a.limMem + c.limMem }),
    { reqCpu: 0, reqMem: 0, limCpu: 0, limMem: 0 },
  );
}

const isActive = (pod) => !['Succeeded', 'Failed'].includes(pod.status?.phase);

// Aggregates usage, requests and limits of pods grouped by keyFn(pod).
export function aggregate(pods, metrics, keyFn) {
  const groups = new Map();
  for (const pod of pods) {
    if (!isActive(pod)) continue;
    const key = keyFn(pod);
    const g = groups.get(key) || { key, pods: 0, cpu: 0, memory: 0, reqCpu: 0, reqMem: 0, limCpu: 0, limMem: 0, sample: pod };
    const u = podUsage(metrics, pod);
    const r = podResources(pod);
    g.pods++;
    g.cpu += u?.cpu || 0;
    g.memory += u?.memory || 0;
    g.reqCpu += r.reqCpu;
    g.reqMem += r.reqMem;
    g.limCpu += r.limCpu;
    g.limMem += r.limMem;
    groups.set(key, g);
  }
  return [...groups.values()];
}

const total = (list) => list.reduce((acc, u) => ({ cpu: acc.cpu + u.cpu, memory: acc.memory + u.memory }), { cpu: 0, memory: 0 });

// Adds one metrics sample to the trend history: a Map of "cluster", "node/...", "namespace/..." and "pod/..." series.
// `answered` says which lists the cluster returned. A list that failed says nothing about what still exists, so its
// series are kept until they are older than the history reaches.
export function recordSample(history, { at, nodes, pods }, answered, { points, ms }) {
  const seen = new Set();
  const push = (key, u) => {
    const series = history.get(key) || [];
    series.push({ t: at, cpu: u.cpu, memory: u.memory });
    while (series.length > points || at - series[0].t > ms) series.shift();
    history.set(key, series);
    seen.add(key);
  };

  const nodeList = Object.entries(nodes);
  if (nodeList.length) push('cluster', total(nodeList.map(([, u]) => u)));
  for (const [name, u] of nodeList) push(`node/${name}`, u);

  const byNamespace = {};
  for (const [key, u] of Object.entries(pods)) {
    push(`pod/${key}`, u);
    const ns = key.split('/')[0];
    byNamespace[ns] = total([byNamespace[ns] || { cpu: 0, memory: 0 }, u]);
  }
  for (const [ns, u] of Object.entries(byNamespace)) push(`namespace/${ns}`, u);

  // Forget pods and nodes that disappeared, so history does not grow forever.
  for (const [key, series] of history) {
    if (seen.has(key)) continue;
    const list = key === 'cluster' || key.startsWith('node/') ? 'nodes' : 'pods';
    if (answered[list] || at - series.at(-1).t > ms) history.delete(key);
  }
}
