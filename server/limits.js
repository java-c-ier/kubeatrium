import { isMap, same } from '../shared/edit.js';

// What pods may add to their capabilities without getting power over the node, as in Kubernetes' "baseline" pod security standard.
const HARMLESS_CAPABILITIES = new Set(['AUDIT_WRITE', 'CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'KILL', 'MKNOD', 'NET_BIND_SERVICE', 'SETFCAP', 'SETGID', 'SETPCAP', 'SETUID', 'SYS_CHROOT']);
const HARMLESS_SELINUX_TYPES = new Set(['', 'container_t', 'container_init_t', 'container_kvm_t', 'container_engine_t']);
const APPARMOR = 'container.apparmor.security.beta.kubernetes.io/';

const list = (v) => (Array.isArray(v) ? v.filter(isMap) : []);

// The result of a JSON merge patch (RFC 7386), as the cluster will apply it.
export function merged(into, patch) {
  if (!isMap(patch)) return patch;
  const base = isMap(into) ? into : {};
  const keys = [...new Set([...Object.keys(base), ...Object.keys(patch)])].filter((k) => !Object.hasOwn(patch, k) || patch[k] !== null);
  return Object.fromEntries(keys.map((k) => [k, Object.hasOwn(patch, k) ? merged(Object.hasOwn(base, k) ? base[k] : undefined, patch[k]) : base[k]]));
}

// The description of the pods an object runs, or null: { metadata, spec }.
export function podOf(key, obj) {
  if (key === 'pods') return obj;
  if (key === 'cronjobs') return obj.spec?.jobTemplate?.spec?.template ?? null;
  return obj.spec?.template ?? null; // workloads; other kinds have none
}

// The settings that give a pod access to the server (node) it runs on, and through that to every namespace.
export function nodeAccess(pod) {
  const spec = pod?.spec ?? {};
  const containers = ['containers', 'initContainers', 'ephemeralContainers'].flatMap((k) => list(spec[k]));
  const contexts = [spec, ...containers].map((x) => x.securityContext).filter(isMap);
  const annotations = Object.entries(pod?.metadata?.annotations ?? {});
  const capabilities = contexts.flatMap((c) => (Array.isArray(c.capabilities?.add) ? c.capabilities.add : []));
  const found = {
    hostNetwork: spec.hostNetwork,
    hostPID: spec.hostPID,
    hostIPC: spec.hostIPC,
    hostPath: list(spec.volumes).some((v) => v.hostPath),
    privileged: contexts.some((c) => c.privileged),
    capabilities: capabilities.some((c) => !HARMLESS_CAPABILITIES.has(String(c).toUpperCase().replace(/^CAP_/, ''))),
    procMount: contexts.some((c) => c.procMount && c.procMount !== 'Default'),
    seccompProfile: contexts.some((c) => c.seccompProfile?.type === 'Unconfined'),
    appArmorProfile: contexts.some((c) => c.appArmorProfile?.type === 'Unconfined') || annotations.some(([k, v]) => k.startsWith(APPARMOR) && v === 'unconfined'),
    seLinuxOptions: contexts.some((c) => isMap(c.seLinuxOptions) && (c.seLinuxOptions.user || c.seLinuxOptions.role || !HARMLESS_SELINUX_TYPES.has(c.seLinuxOptions.type ?? ''))),
    hostProcess: contexts.some((c) => c.windowsOptions?.hostProcess),
  };
  return Object.keys(found).filter((k) => found[k]);
}

const accountsOf = (pod) => ['serviceAccountName', 'serviceAccount'].map((k) => pod.spec?.[k] || null);

// The parts of an Ingress that decide which traffic it gets. Which service answers is left out: that stays in the namespace.
// Annotations are in, since ingress controllers take settings from them that apply far beyond it.
const trafficClaims = (ingress) => ({
  annotations: ingress.metadata?.annotations ?? {},
  className: ingress.spec?.ingressClassName ?? null,
  catchAll: !!ingress.spec?.defaultBackend,
  rules: list(ingress.spec?.rules).map((r) => [r.host ?? null, list(r.http?.paths).map((p) => [p.path ?? null, p.pathType ?? null])]),
  tls: list(ingress.spec?.tls).map((t) => t.hosts ?? null),
});

// Services and Ingresses run nothing, but can take over traffic meant for other namespaces.
function takesTraffic(key, live, patch) {
  const after = merged(live, patch);
  if (key === 'services' && after.spec?.externalIPs?.length && !same(live.spec ?? {}, after.spec)) {
    return 'Only administrators can change a service that uses "externalIPs", because it can take over traffic meant for others.';
  }
  if (key === 'ingresses' && !same(trafficClaims(live), trafficClaims(after))) {
    return "Only administrators can change an ingress's hosts, paths, class or annotations, because they can take over traffic meant for others.";
  }
  return null;
}

// Why someone who is not an administrator may not make this change, or null. Edit is given for a namespace, but pods can reach
// further. `live` must come from the cluster: the browser's copy proves nothing.
// Pods that already have access to the node count too, as changing their image or command would take that access over.
export function beyondNamespace(key, live, patch) {
  const after = podOf(key, merged(live, patch));
  if (!after) return takesTraffic(key, live, patch);
  const before = podOf(key, live) ?? {};
  if (same(before.spec ?? {}, after.spec ?? {}) && same(before.metadata?.annotations ?? {}, after.metadata?.annotations ?? {})) return null;
  const access = nodeAccess(after);
  if (access.length) {
    const had = nodeAccess(before);
    const added = access.filter((a) => !had.includes(a));
    return added.length
      ? `Only administrators can use ${added.map((a) => `"${a}"`).join(', ')}, because it gives the pod access to the server it runs on.`
      : `Only administrators can change these pods, because they have access to the server they run on (${access.map((a) => `"${a}"`).join(', ')}).`;
  }
  // Another service account can hold rights in the whole cluster.
  if (!same(accountsOf(before), accountsOf(after))) return 'Only administrators can change the service account, because it decides what the pod may do in the cluster.';
  return null;
}
