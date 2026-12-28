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
