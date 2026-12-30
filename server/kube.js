import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { HttpMethod, KubeConfig, KubernetesObjectApi, PatchStrategy, RequestContext } from '@kubernetes/client-node';
import { Agent, fetch } from 'undici';
import { LAST_APPLIED, changedFields, editable, isMap, patchBetween } from '../shared/edit.js';
import { parseKubeconfig } from './kubeconfig.js';
import { beyondNamespace, nodeAccess, podOf } from './limits.js';
import { UPLOADED } from '../shared/contexts.js';
import { KINDS, RESTARTABLE } from '../shared/kinds.js';

const KUBE_DIR = path.join(homedir(), '.kube');
const MAX_CONFIG_BYTES = 1024 * 1024;

let uploads = []; // files uploaded in KubeAtrium: { file, content, uploadedBy, at }
let fingerprint = '';
let problems = []; // config files that were skipped: { file, path, problem }
let contexts = loadContexts(); // Map: context id -> { kc, name, file, uploaded, current }
const clients = new Map();
let order = []; // context ids in the order an administrator chose
let hidden = new Set(); // context ids an administrator hid from KubeAtrium

// Contexts from the main kubeconfig ($KUBECONFIG or ~/.kube/config), from every other config file in ~/.kube and from uploaded files.
// Files are never merged: two of them often use the same names for different clusters, and one would hide the other.
// Main contexts keep their name as id. Others always get "name [file]", so an id, and any access rule that names it,
// can never start meaning a different cluster because a file was added.
function loadContexts() {
  problems = [];
  const main = mainConfigs();
  const others = otherConfigs(main.map((f) => realpathSync(f)));
  const found = new Map();
  fingerprint = fingerprintFiles();
  const merged = main.length ? readMain(main) : null;
  if (merged) addContexts(found, merged, { file: path.basename(main[0]), id: (name) => name, isMain: true });
  if (!main.length && !others.length && !problems.length) {
    const kc = new KubeConfig();
    kc.loadFromDefault(); // no files at all: maybe this runs inside a cluster
    addContexts(found, kc, { file: null, id: (name) => name, isMain: true });
  }
  for (const { kc, file } of others) addContexts(found, kc, { file, id: (name) => `${name} [${file}]` });
  for (const { file, content } of uploads) {
    const kc = new KubeConfig();
    kc.loadFromString(content);
    addContexts(found, kc, { file, uploaded: true, id: (name) => uploadedId(name, file) });
  }
  return found;
}

export function uploadedId(name, file) {
  return `${name} [${UPLOADED}${file}]`;
}

function mainConfigs() {
  return (process.env.KUBECONFIG?.split(path.delimiter).filter(Boolean) || [path.join(KUBE_DIR, 'config')]).filter(existsSync);
}

// Changes when a config file is added, edited or removed.
function fingerprintFiles() {
  const files = [...mainConfigs(), ...(existsSync(KUBE_DIR) ? readdirSync(KUBE_DIR).map((f) => path.join(KUBE_DIR, f)) : [])];
  return files.map((f) => {
    const info = statSync(f, { throwIfNoEntry: false });
    return info?.isFile() ? `${f} ${info.mtimeMs} ${info.size}` : '';
  }).join('\n');
}

export function reloadIfChanged() {
  if (fingerprintFiles() === fingerprint) return false;
  reloadKubeconfig();
  return true;
}

export function setUploads(list) {
  uploads = list;
  reloadKubeconfig();
}

// Without their contents, which hold credentials.
export const listUploads = () => uploads.map(({ file, uploadedBy, at }) => ({
  file, uploadedBy, at, clusters: allContexts().filter((c) => c.uploaded && c.file === file).map(({ name, server }) => ({ name, server })),
}));

// Like kubectl, uses all of these files or none. With one missing, a name in the next could start to mean another cluster,
// and access rules go by name.
function readMain(files) {
  const read = files.map((file) => readConfig(file, true));
  if (read.includes(undefined)) return null;
  const [first, ...rest] = read.filter(Boolean);
  for (const kc of rest) first.mergeConfig(kc);
  return first;
}

function otherConfigs(skip) {
  if (!existsSync(KUBE_DIR)) return [];
  return readdirSync(KUBE_DIR).sort().flatMap((file) => {
    const full = path.join(KUBE_DIR, file);
    const info = statSync(full, { throwIfNoEntry: false });
    if (file.startsWith('.') || !info?.isFile() || info.size > MAX_CONFIG_BYTES || skip.includes(realpathSync(full))) return [];
    const kc = readConfig(full, false);
    return kc ? [{ kc, file }] : [];
  });
}

// Returns null for a file without clusters, and undefined for one that kubectl would refuse too. That is remembered for the
// administrators, unless the file does not even look like a kubeconfig: people keep other things in ~/.kube as well.
function readConfig(file, isMain) {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
    const { clusters, contexts } = parseKubeconfig(text);
    if (!contexts?.length || !clusters?.some((c) => c.cluster?.server)) return null; // empty, or leftovers
    const kc = new KubeConfig();
    kc.loadFromFile(file);
    return kc;
  } catch (err) {
    if (!isMain && !/(?:^|[\s{,])"?(?:clusters|contexts)"?\s*:/m.test(text)) return undefined;
    const problem = err.code ? 'It cannot be opened.' : err.plain ? err.message : 'Something in it is missing or misspelled.';
    problems.push({ file: path.basename(file), path: tilde(file), problem });
    console.warn(`KubeAtrium: skipped ${tilde(file)}. ${problem}`);
    return undefined;
  }
}

function tilde(file) {
  return file.startsWith(`${homedir()}${path.sep}`) ? `~${file.slice(homedir().length)}` : file;
}

export const listConfigProblems = () => problems;

function addContexts(found, kc, { file, id, uploaded = false, isMain = false }) {
  for (const { name, cluster } of kc.getContexts()) {
    if (!kc.getCluster(cluster)?.server) continue; // leftovers without a cluster to connect to
    found.set(id(name), { kc, name, file, uploaded, current: isMain && name === kc.getCurrentContext() });
  }
}

export function reloadKubeconfig() {
  contexts = loadContexts();
  for (const { closeConnections } of clients.values()) closeConnections();
  clients.clear();
}

export function setHiddenContexts(ids) {
  hidden = new Set(ids);
}

export function setContextOrder(ids) {
  order = ids;
}

export const hasContext = (id) => contexts.has(id) && !hidden.has(id);

export const listContexts = () => allContexts().filter((c) => !c.hidden);

export function allContexts() {
  const place = (id) => (order.includes(id) ? order.indexOf(id) : order.length); // the sort is stable, so others keep the order of their files
  return [...contexts].sort(([a], [b]) => place(a) - place(b)).map(([id, { kc, name, file, uploaded, current }]) => {
    const c = kc.getContextObject(name);
    return { name: id, cluster: c.cluster, user: c.user, namespace: c.namespace || null, server: kc.getCluster(c.cluster).server, file, uploaded, current, hidden: hidden.has(id) };
  });
}

// A KubeConfig bound to one context. Each context gets its own instance so concurrent requests never race on setCurrentContext.
export function configFor(context) {
  const source = contexts.get(context);
  if (!source) throw httpError(404, "This cluster isn't in KubeAtrium any more.");
  if (hidden.has(context)) throw httpError(404, 'This cluster is hidden in KubeAtrium. An administrator can show it again.');
  let entry = clients.get(context);
  if (!entry) {
    const { clusters, users, contexts: all } = source.kc;
    const kc = new KubeConfig();
    kc.loadFromOptions({ clusters, users, contexts: all, currentContext: source.name });
    entry = { kc, closeConnections: reuseConnections(kc), objects: kc.makeApiClient(KubernetesObjectApi) };
    clients.set(context, entry);
  }
  return entry;
}

const KEEP_ALIVE_MS = 30000; // longer than the UI's polling interval, shorter than common load balancer timeouts

// The client library opens a new connection, with a full TLS handshake, for every request. This makes it keep one pool per
// cluster, replaced only when the address or credentials change, as happens with short-lived certificates.
function reuseConnections(kc) {
  let pool;
  let key;
  const create = kc.createDispatcher.bind(kc);
  const close = () => pool?.close().catch(() => {}); // lets running requests finish
  kc.createDispatcher = (cluster, agentOptions) => {
    const options = kc.createDispatcherOptions(cluster, agentOptions);
    const next = JSON.stringify(options);
    if (next !== key) {
      close();
      key = next;
      pool = options.type === 'agent' ? new Agent({ connect: options.connect, keepAliveTimeout: KEEP_ALIVE_MS, bodyTimeout: 0 }) // or logs would stop after 5 quiet minutes
        : create(cluster, agentOptions);
    }
    return pool;
  };
  return close;
}

export function kindDef(key) {
  const def = Object.hasOwn(KINDS, key) && KINDS[key];
  if (!def) throw httpError(400, `Unknown resource kind "${key}"`);
  return def;
}

// `namespaces` is the list the caller may see, or undefined for the whole cluster.
export async function listResources(context, key, { namespaces, labelSelector, fieldSelector } = {}) {
  const def = kindDef(key);
  if (key === 'namespaces' && namespaces) return listNamespacesByName(context, namespaces);
  const list = (ns) => rawRequest(context, 'GET', key, ns, undefined, { query: { fieldSelector, labelSelector } });
  const results = await Promise.all((namespaces || [undefined]).map(list));
  return results.flatMap((res) => res.items).map((item) => listItem(key, slim({ ...item, apiVersion: def.apiVersion, kind: def.kind }, true)));
}

async function listNamespacesByName(context, names) {
  const found = await Promise.all(names.map((name) => readResource(context, 'namespaces', undefined, name).catch((err) => {
    if (err.status === 404) return null; // allowed by a rule, but not in this cluster
    throw err;
  })));
  return found.filter(Boolean);
}

// Cheap per-kind counts: list with limit=1 and read remainingItemCount instead of downloading everything.
// `namespacesFor(kind)` returns the namespaces to count (undefined = all) and throws when the kind is off limits.
export async function countResources(context, namespacesFor) {
  configFor(context); // refuses unknown and hidden clusters
  const entries = await Promise.all(
    Object.entries(KINDS).map(async ([key, def]) => {
      try {
        const namespaces = namespacesFor(key);
        if (key === 'namespaces' && namespaces) return [key, namespaces.length];
        const counts = await Promise.all((namespaces || [undefined]).map(async (ns) => {
          const res = await rawRequest(context, 'GET', key, ns, undefined, { query: { limit: 1 } });
          return res.items.length + (res.metadata?.remainingItemCount || 0);
        }));
        return [key, counts.reduce((a, b) => a + b, 0)];
      } catch {
        return [key, null];
      }
    }),
  );
  return Object.fromEntries(entries);
}

export async function readResource(context, key, namespace, name) {
  const obj = await rawRequest(context, 'GET', key, namespace, name);
  return slim(obj, key === 'secrets'); // kubectl's annotation repeats a secret's values in plain sight
}

export async function deleteResource(context, key, namespace, name) {
  const def = kindDef(key);
  await configFor(context).objects.delete(spec(def, namespace, name));
}

export async function scaleResource(context, key, namespace, name, replicas) {
  const def = kindDef(key);
  await mergePatch(context, { ...spec(def, namespace, name), spec: { replicas } });
}

// Same patch `kubectl rollout restart` sends.
export async function restartResource(context, key, namespace, name) {
  const def = kindDef(key);
  await mergePatch(context, { ...spec(def, namespace, name), spec: restartSpec() });
}

const restartSpec = () => ({ template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } } });

// The workloads whose pods read this ConfigMap or Secret, as [{ key, name }]. Running pods keep the old values until restarted.
export async function workloadsUsing(context, key, namespace, name) {
  const lists = await Promise.all([...RESTARTABLE].map(async (kind) => {
    const { items } = await rawRequest(context, 'GET', kind, namespace);
    return items.filter((w) => references(w.spec.template.spec, key).includes(name)).map((w) => ({ key: kind, name: w.metadata.name }));
  }));
  return lists.flat();
}

function references(pod, key) {
  const [ref, keyRef, volume, volumeName] = key === 'secrets' ? ['secretRef', 'secretKeyRef', 'secret', 'secretName'] : ['configMapRef', 'configMapKeyRef', 'configMap', 'name'];
  const containers = [...(pod.containers || []), ...(pod.initContainers || []), ...(pod.ephemeralContainers || [])];
  const volumes = pod.volumes || [];
  return [
    ...containers.flatMap((c) => c.envFrom || []).map((e) => e[ref]?.name),
    ...containers.flatMap((c) => c.env || []).map((e) => e.valueFrom?.[keyRef]?.name),
    ...volumes.map((v) => v[volume]?.[volumeName]),
    ...volumes.flatMap((v) => v.projected?.sources || []).map((s) => s[volume]?.name),
  ];
}

// Everything that runs pods, or can start them again.
const POD_KINDS = ['pods', 'deployments', 'statefulsets', 'daemonsets', 'replicasets', 'jobs', 'cronjobs'];

// A ConfigMap can hold what a pod runs, such as its startup script, so changing one that a pod with access to the server reads
// is as good as changing that pod.
async function readWithNodeAccess(context, namespace, name) {
  const lists = await Promise.all(POD_KINDS.map(async (kind) => {
    const { items } = await rawRequest(context, 'GET', kind, namespace);
    // A ReplicaSet scaled to 0 is only the history of a Deployment.
    return items.filter((o) => !(kind === 'replicasets' && o.spec.replicas === 0)).map((o) => podOf(kind, o));
  }));
  return lists.flat().some((pod) => pod && nodeAccess(pod).length && references(pod.spec, 'configmaps').includes(name));
}

const EDIT_TRIES = 3;
const REQUEST_TIMEOUT_MS = 60000;

export async function readForEdit(context, key, namespace, name) {
  const obj = await rawRequest(context, 'GET', key, namespace, name);
  return { object: editable(obj), uid: obj.metadata.uid };
}

// Turns an edit into the smallest patch, refusing what an edit cannot change. Returns { patch, changed }.
export function planEdit(key, namespace, name, { original, edited } = {}) {
  const def = kindDef(key);
  if (![original, edited].every((o) => isMap(o) && isMap(o.metadata))) throw httpError(400, 'The "metadata" part is missing. Put it back, and keep only one item in the editor.');
  const patch = patchBetween(original, edited);
  const { metadata: m } = edited;
  if (edited.apiVersion !== def.apiVersion || edited.kind !== def.kind || m.name !== name || (m.namespace ?? undefined) !== namespace || 'apiVersion' in patch || 'kind' in patch || 'name' in (patch.metadata || {}) || 'namespace' in (patch.metadata || {})) {
    throw httpError(400, "The name, namespace and type can't be changed here.");
  }
  if (!Object.keys(patch).length) throw httpError(400, 'Nothing was changed, so there is nothing to save.');
  return { patch, changed: changedFields(patch, original) };
}

// Applies the patch unless someone changed the same fields since `original` was read. Other changes, such as a controller
// updating the object meanwhile, are kept. `resourceVersion` closes the gap between this check and the write.
// `limited` is for everyone but administrators, and refuses what would reach beyond the namespace.
// Workloads always roll out new pods: a changed template does that by itself, anything else gets a restart in the same write.
export async function editResource(context, key, namespace, name, patch, { original, uid }, limited) {
  const restart = RESTARTABLE.has(key) && !('template' in (patch.spec ?? {})) && (patch.spec === undefined || isMap(patch.spec));
  const change = restart ? { ...patch, spec: { ...patch.spec, ...restartSpec() } } : patch;
  for (let attempt = 1; ; attempt++) {
    const live = await rawRequest(context, 'GET', key, namespace, name);
    if (live.metadata.uid !== uid) throw httpError(409, `${name} was deleted and created again since you opened it. Open it again before editing.`);
    const stale = changedFields(patch, editable(original), editable(live));
    if (stale.length) throw httpError(409, 'Someone else changed the same settings while you were editing. Copy your changes, click Cancel, then edit it again.');
    const refusal = limited && beyondNamespace(key, live, patch);
    if (refusal) throw httpError(403, refusal);
    if (limited && key === 'configmaps' && (await readWithNodeAccess(context, namespace, name))) {
      throw httpError(403, 'Only administrators can change this ConfigMap, because a pod with access to the server it runs on reads it.');
    }
    try {
      const { resourceVersion } = live.metadata;
      return await rawRequest(context, 'PATCH', key, namespace, name, {
        patch: { ...change, metadata: { ...change.metadata, resourceVersion } },
        query: { fieldValidation: 'Strict', fieldManager: 'kubeatrium' }, // a misspelled field is an error instead of being ignored
      });
    } catch (err) {
      if (err.status !== 409 || attempt === EDIT_TRIES) throw err;
    }
  }
}

// Talks to the API directly, and returns objects as the cluster has them. The library's typed client is slower on long lists
// and drops fields newer than itself, which an edit would then remove. Without `name` this lists, in one namespace or all.
async function rawRequest(context, method, key, namespace, name, { patch, query } = {}) {
  const def = kindDef(key);
  const root = def.apiVersion.includes('/') ? 'apis' : 'api';
  const parts = [root, def.apiVersion, ...(def.namespaced && namespace ? ['namespaces', namespace] : []), def.plural || key, ...(name ? [name] : [])];
  const res = await send(context, method, parts, query, {
    headers: { Accept: 'application/json', ...(patch && { 'Content-Type': PatchStrategy.MergePatch }) },
    body: patch && JSON.stringify(patch),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return res.json();
}

// Resolves once the logs start, with a stream of them. The library's Log class hides why the cluster refused.
export async function openLogs(context, namespace, pod, query, signal) {
  const res = await send(context, 'GET', ['api', 'v1', 'namespaces', namespace, 'pods', pod, 'log'], query, { signal });
  return res.body;
}

async function send(context, method, parts, query = {}, options = {}) {
  const { kc } = configFor(context);
  const params = new URLSearchParams(Object.entries(query).filter(([, v]) => v));
  const url = `${kc.getCurrentCluster().server.replace(/\/$/, '')}/${parts.join('/')}${params.size ? `?${params}` : ''}`;
  const request = new RequestContext(url, HttpMethod[method]);
  await kc.applySecurityAuthentication(request);
  const res = await fetch(url, { ...options, method, headers: { ...request.getHeaders(), ...options.headers }, dispatcher: request.getDispatcher() });
  if (!res.ok) throw httpError(res.status, apiMessage(await res.text())?.slice(0, 2000) || res.statusText);
  return res;
}

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

// Turns client-node ApiException / exec-plugin errors into { status, message } the UI can show.
export function describeError(err) {
  if (err.status) return { status: err.status, message: err.message };
  if (typeof err.code === 'number' && err.code >= 400) {
    return { status: err.code, message: apiMessage(err.body) || err.message };
  }
  return { status: 502, message: withRootCause(err) };
}

// Node's fetch hides the real reason ("getaddrinfo ENOTFOUND ...") in err.cause.
function withRootCause(err) {
  let root = err;
  while (root.cause instanceof Error) root = root.cause;
  const message = err.message || String(err);
  return root === err || message.includes(root.message) ? message : `${message} (${root.message})`;
}

function apiMessage(body) {
  if (body && typeof body === 'object') return body.message;
  try {
    return JSON.parse(body).message;
  } catch {
    return body ? String(body) : null;
  }
}

function mergePatch(context, body) {
  return configFor(context).objects.patch(body, undefined, undefined, undefined, undefined, PatchStrategy.MergePatch);
}

function spec(def, namespace, name) {
  const metadata = def.namespaced ? { name, namespace } : { name };
  return { apiVersion: def.apiVersion, kind: def.kind, metadata };
}

// Lists carry only what tables show. The details panel reads the full object on its own.
function listItem(key, obj) {
  const { metadata: m, spec, status } = obj;
  if (key === 'secrets' || key === 'configmaps') return withoutValues(obj);
  if (key === 'pods') {
    const containers = (list) => list?.map(({ name, ready, restartCount, state }) => ({ name, ready, restartCount, state }));
    return {
      ...obj,
      metadata: { name: m.name, namespace: m.namespace, uid: m.uid, creationTimestamp: m.creationTimestamp, deletionTimestamp: m.deletionTimestamp, labels: m.labels, ownerReferences: m.ownerReferences },
      spec: { nodeName: spec.nodeName, containers: spec.containers.map(({ name, resources }) => ({ name, resources })) },
      status: { phase: status?.phase, reason: status?.reason, podIP: status?.podIP, containerStatuses: containers(status?.containerStatuses), initContainerStatuses: containers(status?.initContainerStatuses) },
    };
  }
  if (key === 'nodes') return { ...obj, status: { ...status, images: undefined } };
  if (spec?.template || spec?.jobTemplate) return { ...obj, spec: { ...spec, template: undefined, jobTemplate: undefined } };
  return obj;
}

// Keeps the keys (the UI lists them) but drops the values. kubectl's annotation repeats them in plain sight.
export function withoutValues(obj) {
  const annotations = { ...obj.metadata.annotations };
  delete annotations[LAST_APPLIED];
  const keysOf = (map) => map && Object.fromEntries(Object.keys(map).map((k) => [k, null]));
  return { ...obj, metadata: { ...obj.metadata, annotations }, data: keysOf(obj.data), binaryData: keysOf(obj.binaryData) };
}

function slim(obj, dropLastApplied) {
  if (!obj?.metadata) return obj;
  const metadata = { ...obj.metadata };
  delete metadata.managedFields;
  if (dropLastApplied && metadata.annotations?.[LAST_APPLIED]) {
    metadata.annotations = { ...metadata.annotations };
    delete metadata.annotations[LAST_APPLIED];
  }
  return { ...obj, metadata };
}
