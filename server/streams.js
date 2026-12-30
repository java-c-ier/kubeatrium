import net from 'node:net';
import { PassThrough, Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { Exec, PortForward, CoreV1Api } from '@kubernetes/client-node';
import { configFor, describeError, httpError, openLogs } from './kube.js';

const DEFAULT_TAIL_LINES = 500;
const NO_PREVIOUS_LOGS = "There are no previous logs. This usually means the container hasn't restarted. Untick \"previous\" to see the current ones.";
const SHELL = ['sh', '-c', 'command -v bash >/dev/null 2>&1 && exec bash || exec sh'];

// Browser <-> pod log stream. Binary frames carry log chunks; text frames are JSON control messages (end/error).
export async function streamLogs(ws, params) {
  const { context, namespace, pod, container } = params;
  const previous = params.previous === 'true';
  const abort = new AbortController();
  ws.on('close', () => abort.abort());
  try {
    const logs = await openLogs(context, namespace, pod, {
      container,
      follow: !previous,
      previous,
      tailLines: Number(params.tailLines) || DEFAULT_TAIL_LINES,
      timestamps: params.timestamps === 'true',
    }, abort.signal);
    for await (const chunk of logs) if (ws.readyState === ws.OPEN) ws.send(chunk, { binary: true });
    sendControl(ws, { type: 'end' });
  } catch (err) {
    if (abort.signal.aborted) return; // the browser left
    const { message } = describeError(err);
    const none = previous && /previous terminated container .* not found/.test(message);
    sendControl(ws, { type: 'error', message: none ? NO_PREVIOUS_LOGS : message });
    ws.close();
  }
}

// Interactive shell. Browser sends JSON {type:'stdin',data} / {type:'resize',cols,rows}; pod output goes back as binary frames.
export async function streamExec(ws, params) {
  const { context, namespace, pod, container } = params;
  const stdin = new PassThrough();
  const stdout = new Writable({
    write(chunk, _enc, done) {
      if (ws.readyState === ws.OPEN) ws.send(chunk, { binary: true });
      done();
    },
  });
  // client-node treats stdout as a TTY when it has rows/columns and emits resize through it.
  Object.assign(stdout, { rows: Number(params.rows) || 24, columns: Number(params.cols) || 80 });

  ws.on('message', (raw, isBinary) => {
    if (isBinary) return;
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type === 'stdin') stdin.write(msg.data);
    if (msg.type === 'resize') {
      Object.assign(stdout, { rows: msg.rows, columns: msg.cols });
      stdout.emit('resize');
    }
  });

  try {
    const conn = await new Exec(configFor(context).kc).exec(namespace, pod, container, SHELL, stdout, stdout, stdin, true, (status) => {
      sendControl(ws, { type: 'exit', status: status.status, message: status.message });
      ws.close();
    });
    conn.on('close', () => ws.close());
    ws.on('close', () => {
      stdin.end();
      conn.close();
    });
  } catch (err) {
    sendControl(ws, { type: 'error', message: describeError(err).message });
    ws.close();
    throw err; // the audit log records it
  }
}

const forwards = new Map();

export function listPortForwards(allowed) {
  return [...forwards.values()].filter(allowed).map(publicForward);
}

export function getPortForward(id) {
  const fwd = forwards.get(id);
  if (!fwd) throw httpError(404, 'Port forward not found');
  return fwd;
}

// Listens on 127.0.0.1:localPort and tunnels every connection to the pod (or a ready pod behind the service).
export async function startPortForward({ context, namespace, kind, name, port, localPort }, owner) {
  const { kc } = configFor(context);
  const target = await resolveTarget(kc, namespace, kind, name, Number(port));
  const pf = new PortForward(kc);
  const fwd = { id: randomUUID(), owner, context, namespace, kind, name, port: Number(port), targetPort: target.port, localPort: 0, connections: 0, lastError: null };

  const sockets = new Set();

  const server = net.createServer(async (socket) => {
    fwd.connections++;
    sockets.add(socket);
    socket.on('close', () => {
      fwd.connections--;
      sockets.delete(socket);
    });
    socket.on('error', () => socket.destroy());
    try {
      const podName = kind === 'services' ? (await resolveTarget(kc, namespace, kind, name, Number(port))).pod : target.pod;
      const conn = await pf.portForward(namespace, podName, [target.port], socket, null, socket);
      socket.on('close', () => conn.close());
    } catch (err) {
      fwd.lastError = describeError(err).message;
      socket.destroy();
    }
  });

  fwd.localPort = await listenWithFallback(server, Number(localPort) || target.port);
  fwd.server = server;
  fwd.sockets = sockets;
  forwards.set(fwd.id, fwd);
  return publicForward(fwd);
}

export function stopPortForward(id) {
  const fwd = getPortForward(id);
  fwd.server.close();
  // close() only refuses new connections; revoked access has to end the open ones too.
  for (const socket of fwd.sockets) socket.destroy();
  forwards.delete(id);
}

export function stopAllPortForwards() {
  for (const id of forwards.keys()) stopPortForward(id);
}

async function resolveTarget(kc, namespace, kind, name, port) {
  if (kind === 'pods') return { pod: name, port };
  if (kind !== 'services') throw httpError(400, 'Ports can only be forwarded from pods and services');

  const core = kc.makeApiClient(CoreV1Api);
  const svc = await core.readNamespacedService({ name, namespace });
  const selector = svc.spec?.selector;
  if (!selector || Object.keys(selector).length === 0) throw httpError(400, `${name} isn't connected to any pods, so its port can't be forwarded.`);
  const labelSelector = Object.entries(selector).map(([k, v]) => `${k}=${v}`).join(',');
  const pods = await core.listNamespacedPod({ namespace, labelSelector });
  const pod = pods.items.find((p) => p.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True'));
  if (!pod) throw httpError(409, `None of the pods behind ${name} are ready. Try again in a moment.`);

  const svcPort = svc.spec.ports?.find((p) => p.port === port);
  if (!svcPort) throw httpError(400, `${name} doesn't have port ${port}.`);
  const targetPort = svcPort.targetPort ?? svcPort.port;
  if (typeof targetPort === 'number' || /^\d+$/.test(targetPort)) return { pod: pod.metadata.name, port: Number(targetPort) };

  const named = pod.spec.containers.flatMap((c) => c.ports || []).find((p) => p.name === targetPort);
  if (!named) throw httpError(400, `The pod behind this service has no port called "${targetPort}".`);
  return { pod: pod.metadata.name, port: named.containerPort };
}

// Tries the preferred port, then the next ones, then lets the OS pick. Never fails just because a port is busy.
export function listenWithFallback(server, preferred, host = '127.0.0.1', attempts = 20) {
  return new Promise((resolve, reject) => {
    const tryPort = (port, left) => {
      const onError = (err) => {
        if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') return reject(err);
        tryPort(left > 0 ? port + 1 : 0, left - 1);
      };
      server.once('error', onError);
      server.listen(port, host, () => {
        server.off('error', onError);
        resolve(server.address().port);
      });
    };
    tryPort(preferred, attempts);
  });
}

function publicForward({ server, sockets, owner, ...rest }) {
  return rest;
}

function sendControl(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}
