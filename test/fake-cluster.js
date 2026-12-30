import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { WebSocketServer } from 'ws';
import { KINDS } from '../shared/kinds.js';

const PLURAL = Object.fromEntries(Object.entries(KINDS).map(([key, d]) => [key, d.plural]));
const CREATED = '2026-12-01T00:00:00Z';
const labels = { app: 'web' };
const template = { metadata: { labels }, spec: { containers: [{ name: 'app', image: 'nginx:1.29', ports: [{ containerPort: 80 }] }] } };

// A tiny in-memory Kubernetes API: enough discovery, list, read, patch and delete for KubeAtrium.
export async function startFakeCluster(kubeconfigPath) {
  const objects = {};
  const add = (kind, namespace, name, rest = {}) => {
    (objects[kind] ||= []).push({ metadata: { name, namespace, uid: `${kind}-${namespace}-${name}`, creationTimestamp: CREATED, resourceVersion: '1', ...rest.metadata }, ...rest.body });
  };
  for (const ns of ['team-a', 'team-b', 'kube-system']) {
    add('namespaces', undefined, ns, { body: { status: { phase: 'Active' } } });
    add('pods', ns, 'web-1', { metadata: { labels }, body: { spec: { ...template.spec, nodeName: 'node-1' }, status: { phase: 'Running', podIP: '10.0.0.4', conditions: [{ type: 'Ready', status: 'True' }], containerStatuses: [{ name: 'app', ready: true, restartCount: 0, state: { running: {} } }] } } });
    add('deployments', ns, 'web', { body: { spec: { replicas: 1, futureField: 'kept', selector: { matchLabels: labels }, template }, status: { readyReplicas: 1, updatedReplicas: 1, availableReplicas: 1 } } });
    add('services', ns, 'web', { body: { spec: { type: 'ClusterIP', clusterIP: '10.1.0.9', selector: labels, ports: [{ port: 80, targetPort: 80, protocol: 'TCP' }] } } });
    add('configmaps', ns, 'settings', { body: { data: { LOG_LEVEL: 'info' } } });
    add('secrets', ns, 'db', {
      metadata: { annotations: { 'kubectl.kubernetes.io/last-applied-configuration': '{"stringData":{"password":"hunter2"}}' } },
      body: { type: 'Opaque', data: { password: Buffer.from('hunter2').toString('base64') } },
    });
    add('pvcs', ns, 'data', { body: { spec: { storageClassName: 'fast', resources: { requests: { storage: '5Gi' } } }, status: { phase: 'Bound' } } });
  }
  add('nodes', undefined, 'node-1', { body: { spec: {}, status: { conditions: [{ type: 'Ready', status: 'True' }], allocatable: { cpu: '4', memory: '8Gi' }, nodeInfo: { kubeletVersion: 'v1.34.0' } } } });

  // RFC 7386, as the real API applies it.
  const merge = (into, patch) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
    const out = into && typeof into === 'object' && !Array.isArray(into) ? { ...into } : {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete out[key];
      else out[key] = merge(out[key], value);
    }
    return out;
  };
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    requests.push(`${req.method} ${url.pathname}`);
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const missing = () => send(404, { kind: 'Status', message: 'not found', code: 404 });
    const [, base, rest] = url.pathname.match(/^\/(api\/v1|apis\/[^/]+\/[^/]+)\/?(.*)$/) || [];
    if (!base) return missing();
    const apiVersion = base.replace(/^apis?\//, '');
    const kinds = Object.entries(KINDS).filter(([, d]) => d.apiVersion === apiVersion);
    if (!kinds.length) return missing();
    if (!rest) return send(200, { kind: 'APIResourceList', groupVersion: apiVersion, resources: kinds.map(([k, d]) => ({ name: PLURAL[k] || k, kind: d.kind, namespaced: d.namespaced, singularName: '', verbs: [] })) });

    const parts = rest.split('/');
    const namespace = parts[0] === 'namespaces' && parts.length > 2 ? parts.splice(0, 2)[1] : undefined;
    const [key, def] = kinds.find(([k]) => (PLURAL[k] || k) === parts[0]) || [];
    if (!key) return missing();
    if (parts[2] === 'log') {
      const refuse = (message) => send(400, { kind: 'Status', status: 'Failure', message, reason: 'BadRequest', code: 400 });
      if (url.searchParams.get('previous') === 'true') return refuse(`previous terminated container "app" in pod "${parts[1]}" not found`);
      if (url.searchParams.get('container') === 'starting') return refuse(`container "starting" in pod "${parts[1]}" is waiting to start: ContainerCreating`);
      res.writeHead(200);
      return res.write('hello from the pod\n'); // stays open, like a followed log
    }
    const all = (objects[key] || []).filter((o) => !namespace || o.metadata.namespace === namespace);
    if (!parts[1]) return send(200, { apiVersion, kind: `${def.kind}List`, metadata: {}, items: all });
    const found = all.find((o) => o.metadata.name === parts[1]);
    if (found && req.method === 'PATCH') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const patch = JSON.parse(Buffer.concat(chunks));
      const version = patch.metadata?.resourceVersion;
      if (!version) return send(200, { apiVersion, kind: def.kind, ...found }); // scale and restart: accepted, not applied, so tests stay independent
      if (version !== found.metadata.resourceVersion) return send(409, { kind: 'Status', message: 'the object has been modified', code: 409 });
      if (patch.spec?.replicaz) return send(400, { kind: 'Status', message: 'strict decoding error: unknown field "spec.replicaz"', code: 400 });
      const next = merge(found, patch);
      for (const field of Object.keys(found)) delete found[field];
      Object.assign(found, next, { metadata: { ...next.metadata, resourceVersion: String(Number(found.metadata?.resourceVersion || next.metadata.resourceVersion) + 1) } });
    }
    return found ? send(200, { apiVersion, kind: def.kind, ...found }) : missing();
  });
  let connections = 0;
  server.on('connection', () => connections++);
  // Shells: accept any exec and print a prompt on the stdout channel.
  new WebSocketServer({ server }).on('connection', (ws) => ws.send(Buffer.from('\u0001$ ')));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const cluster = { server: `http://127.0.0.1:${server.address().port}`, 'insecure-skip-tls-verify': true }; // client-node refuses plain http otherwise
  writeFileSync(kubeconfigPath, JSON.stringify({
    apiVersion: 'v1', kind: 'Config', 'current-context': 'staging',
    clusters: [{ name: 'staging', cluster }, { name: 'production', cluster }],
    users: [{ name: 'dev', user: { token: 'x' } }],
    contexts: ['staging', 'production'].map((name) => ({ name, context: { cluster: name, user: 'dev' } })),
  }));
  return { requests, objects, connections: () => connections, close: () => { server.closeAllConnections(); server.close(); } };
}
