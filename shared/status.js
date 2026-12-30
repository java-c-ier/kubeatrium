// Reads health out of Kubernetes objects. Shared by the UI and the server's overview.
// Native sidecars are init containers that keep running next to the main containers (restartPolicy: Always).
function sidecarStatuses(pod) {
  const names = new Set((pod.spec?.initContainers || []).filter((c) => c.restartPolicy === 'Always').map((c) => c.name));
  return (pod.status?.initContainerStatuses || []).filter((cs) => names.has(cs.name));
}

export function podStatus(pod) {
  if (pod.metadata.deletionTimestamp) return 'Terminating';
  const st = pod.status || {};
  let reason = st.reason || st.phase || 'Unknown';
  const sidecars = sidecarStatuses(pod);
  for (const cs of st.initContainerStatuses || []) {
    if (cs.state?.terminated?.exitCode === 0) continue;
    if (cs.started && sidecars.includes(cs)) continue; // up and running, so not initializing anymore
    if (cs.state?.waiting?.reason && cs.state.waiting.reason !== 'PodInitializing') return `Init:${cs.state.waiting.reason}`;
    if (cs.state?.terminated) return `Init:${cs.state.terminated.reason || 'Error'}`;
    if (cs.state?.waiting || cs.state?.running) return 'Init';
  }
  for (const cs of st.containerStatuses || []) {
    if (cs.state?.waiting?.reason) reason = cs.state.waiting.reason;
    else if (cs.state?.terminated?.reason && reason !== 'Running') reason = cs.state.terminated.reason;
  }
  return reason;
}

// Maps a status string onto the four reserved status tones.
export function statusTone(status) {
  // "Init:CrashLoopBackOff" is as bad as "CrashLoopBackOff"; a plain "Init" is still only waiting.
  const s = String(status).toLowerCase().replace(/^init:/, '');
  if (/^(running|ready|active|bound|available|complete|true|normal)$/.test(s)) return 'good';
  if (/^(completed|succeeded|terminating|released)$/.test(s)) return 'neutral';
  if (/(pending|init|containercreating|podinitializing|suspended|progressing|scheduling)/.test(s)) return 'warning';
  return 'critical';
}

export function nodeStatus(n) {
  const ready = (n.status?.conditions || []).find((c) => c.type === 'Ready');
  const base = ready?.status === 'True' ? 'Ready' : 'NotReady';
  return n.spec?.unschedulable ? `${base},SchedulingDisabled` : base;
}

export const restarts = (pod) => (pod.status?.containerStatuses || []).reduce((sum, c) => sum + (c.restartCount || 0), 0);

export const eventTime = (e) => e.lastTimestamp || e.eventTime || e.metadata.creationTimestamp;
