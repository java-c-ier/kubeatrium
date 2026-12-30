import http from 'node:http';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import {
  listContexts, allContexts, hasContext, setHiddenContexts, setContextOrder, reloadKubeconfig, reloadIfChanged, listConfigProblems, setUploads, listUploads, uploadedId, listResources, countResources, readResource, deleteResource,
  editResource, planEdit, readForEdit, workloadsUsing, scaleResource, restartResource, describeError, httpError, kindDef, withoutValues,
} from './kube.js';
import {
  streamLogs, streamExec, listPortForwards, getPortForward, startPortForward, stopPortForward,
  stopAllPortForwards, listenWithFallback,
} from './streams.js';
import { currentMetrics, forgetMetrics, metricsHistory, metricsHistoryByPrefix } from './metrics.js';
import {
  SESSION_SECONDS, getHiddenClusters, setClusterHidden, getClusterNames, setClusterName, getClusterOrder, setClusterOrder, forgetClusters, setupRequired, activeUser, listUsers, publicUser, issueToken, sessionFromToken, sessionUser, endSession, login, callerAddress,
  createUser, createFirstAdmin, updateUser, changePassword, deleteUser, requireName, requireNamespace,
} from './auth.js';
import { deleteConfig, loadConfigs, saveConfig } from './db.js';
import { readUpload, uploadName } from './upload.js';
import { summarize } from './overview.js';
import { audited, readAudit, record } from './audit.js';
import { SEARCHABLE_KINDS } from '../shared/kinds.js';
import { ACTIONS, can, canList, canUseContext, namespacesOf, scopeOf } from '../shared/permissions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const COOKIE = 'kubeatrium_session';
const EDIT_LIMIT = '8mb'; // an object may be 1.5 MB, and an edit holds it twice
const CONFIG_LIMIT = '2mb'; // a kubeconfig may be 1 MB
const isLarge = (req) => (req.method === 'PUT' && req.path.startsWith('/api/resources/')) || (req.method === 'POST' && req.path === '/api/configs');
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Starts the KubeAtrium server on 127.0.0.1. Every /api and /ws call needs a session cookie holding a signed JWT, and is
 * checked against that user's access rules. The first administrator is created through the setup link printed at startup.
 * A reverse proxy on this machine may share KubeAtrium at any address. It says which one in X-Forwarded-Host, as Apache does by itself.
 * With `exactPort`, a busy port is an error, because a proxy would keep talking to whatever took it.
 */
export async function startServer({ port, dev = false, exactPort = false } = {}) {
  setHiddenContexts(getHiddenClusters());
  setContextOrder(getClusterOrder());
  setUploads(loadConfigs());
  const setupToken = randomBytes(24).toString('hex');
  const app = express();
  const server = http.createServer(app);

  app.disable('x-powered-by');
  // No page may show KubeAtrium in a frame and trick someone into clicking it. Port forwards make this a real risk: the browser
  // treats what a pod serves on another localhost port as the same site.
  app.use((_req, res, next) => {
    res.set({ 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' });
    next();
  });
  // Blocks DNS-rebinding: a page on evil.example resolving to 127.0.0.1 still sends Host: evil.example.
  app.use((req, res, next) => {
    if (!isLocalHost(req.headers.host)) return res.status(403).send('KubeAtrium does not answer on this host');
    next();
  });
  const json = express.json();
  app.use((req, res, next) => (isLarge(req) ? next() : json(req, res, next))); // large ones are read below, once the user is known

  // Browsers drop a secure cookie on a page without HTTPS, so this depends on how the page was opened.
  const cookieFor = ({ req }) => ({ httpOnly: true, sameSite: 'strict', path: '/', secure: !!req.headers.origin?.startsWith('https:') });
  const signIn = (res, user) => {
    res.cookie(COOKIE, issueToken(user), { ...cookieFor(res), maxAge: SESSION_SECONDS * 1000 });
    return { user: publicUser(user) };
  };

  const api = express.Router();
  api.use((req, res, next) => {
    if (req.method !== 'GET' && !sameOrigin(req)) return res.status(403).json({ message: 'This request came from another website, so it was blocked.' });
    req.session = sessionFromToken(readCookie(req));
    req.user = sessionUser(req.session);
    next();
  });

  // Reachable without a session.
  api.get('/auth/state', (req, res) => {
    const names = Object.entries(getClusterNames()).filter(([id]) => req.user && canUseContext(req.user, id));
    res.json({ setupRequired: setupRequired(), user: req.user && publicUser(req.user), clusterNames: Object.fromEntries(names) });
  });
  api.post('/auth/setup', handle(async (req, res) => {
    if (!sameToken(req.body?.token, setupToken)) throw httpError(403, 'This setup link is not valid. Use the one printed in the terminal.');
    const user = await createFirstAdmin(req.body);
    record({ user: user.username, action: 'setup' });
    return signIn(res, user);
  }));
  api.post('/auth/login', handle(async (req, res) => {
    const address = callerAddress(req.headers['x-forwarded-for']); // from the proxy: nothing else can reach this port from outside
    const from = address ? { address } : {};
    try {
      const user = await login(req.body?.username, req.body?.password, address);
      record({ user: user.username, action: 'signin', ...from });
      return signIn(res, user);
    } catch (err) {
      // Single typos are not recorded, nor are unknown usernames: people type passwords there by mistake.
      if (err.locked) record({ user: err.locked, action: 'lockout', ...from });
      throw err;
    }
  }));
  api.post('/auth/logout', (req, res) => {
    if (req.session) {
      endSession(req.session);
      endRevokedAccess();
    }
    res.clearCookie(COOKIE, cookieFor(res));
    res.json({ ok: true });
  });

  api.use((req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Sign in to continue' });
    next();
  });

  api.put('/auth/password', handle(async (req, res) => {
    const user = await audited({ user: req.user.username, action: 'password' }, () => changePassword(req.user.id, req.body?.current, req.body?.next));
    endRevokedAccess();
    return signIn(res, user);
  }));

  const contextsFor = (user) => listContexts().filter((c) => canUseContext(user, c.name));
  api.get('/contexts', (req, res) => {
    if (reloadIfChanged()) endRevokedAccess(); // clusters may be gone
    res.json(contextsFor(req.user));
  });
  api.post('/contexts/reload', requireAdmin, (req, res) => {
    reloadKubeconfig();
    endRevokedAccess();
    res.json(contextsFor(req.user));
  });
  api.get('/configs/problems', requireAdmin, (_req, res) => res.json(listConfigProblems()));

  // Uploaded kubeconfig files. Their contents never leave the server. Removing one only concerns KubeAtrium's own copy.
  api.get('/configs', requireAdmin, (_req, res) => res.json(listUploads()));
  api.post('/configs', requireAdmin, express.json({ limit: CONFIG_LIMIT }), handle(async (req) => {
    const file = uploadName(req.body?.file);
    const entry = { user: req.user.username, action: 'config', changed: [`uploaded ${file}`] };
    return audited(entry, async () => {
      const { content, contexts } = readUpload(req.body.content);
      const added = new Map(contexts.map((c) => [uploadedId(c.name, file), c.server]));
      const before = allContexts().filter((c) => c.uploaded && c.file === file);
      if (before.length && req.body.replace !== true) throw httpError(409, `${file} is already uploaded`);
      // Access rules name clusters, so a name must not quietly start to mean another cluster.
      const moved = before.find((c) => added.has(c.name) && added.get(c.name) !== c.server);
      if (moved) throw httpError(409, `The ${file} you uploaded before is for a different cluster. Remove it first, or give this file another name.`);
      const others = new Set(allContexts().filter((c) => !(c.uploaded && c.file === file)).map((c) => c.name));
      if ([...added.keys()].some((id) => others.has(id))) throw httpError(409, 'A cluster in this file has the same name as another one');
      if (before.length) entry.changed = [`replaced ${file}`];
      const gone = before.map((c) => c.name).filter((id) => !added.has(id));
      const known = new Set(before.map((c) => c.name));
      entry.clusters = [...gone.map((context) => ({ context, change: 'removed' })), ...[...added.keys()].filter((id) => !known.has(id)).map((context) => ({ context, change: 'added' }))];
      saveConfig({ file, content, uploadedBy: req.user.username });
      configsChanged(gone, before);
      return { file, clusters: added.size };
    });
  }));
  api.delete('/configs/:file', requireAdmin, handle(async (req) => {
    const { file } = req.params;
    const before = allContexts().filter((c) => c.uploaded && c.file === file);
    if (!before.length) throw httpError(404, 'File not found');
    const ids = before.map((c) => c.name);
    await audited({ user: req.user.username, action: 'config', changed: [`removed ${file}`], clusters: ids.map((context) => ({ context, change: 'removed' })) }, async () => {
      deleteConfig(file);
      configsChanged(ids, before);
    });
    return { ok: true };
  }));
  function configsChanged(gone, before) {
    setUploads(loadConfigs());
    if (gone.length) forgetClusters(gone);
    setHiddenContexts(getHiddenClusters());
    setContextOrder(getClusterOrder());
    for (const c of before) forgetMetrics(c.name);
    endRevokedAccess();
  }

  // Renames a cluster in KubeAtrium (an empty name restores the original), hides it from everyone or shows it again. Never touches the cluster or the kubeconfig file.
  api.get('/clusters', requireAdmin, (_req, res) => res.json(allContexts()));
  api.put('/clusters', requireAdmin, handle(async (req) => {
    const { context, hidden, name } = req.body || {};
    const ids = allContexts().map((c) => c.name);
    if (!ids.includes(context)) throw httpError(404, 'Cluster not found');
    const entry = { user: req.user.username, action: 'cluster', context };
    if (name !== undefined) await audited({ ...entry, changed: [String(name).trim() ? `renamed to ${String(name).trim().slice(0, 60)}` : 'original name restored'] }, () => setClusterName(context, name, ids.filter((id) => id !== context)));
    if (hidden !== undefined) {
      record({ ...entry, changed: [hidden === true ? 'hidden' : 'shown'] });
      setClusterHidden(context, hidden === true);
      setHiddenContexts(getHiddenClusters());
      endRevokedAccess();
    }
    return { ok: true };
  }));

  // For everyone, wherever clusters are listed. Someone signing in starts at the first one they may use.
  api.put('/clusters/order', requireAdmin, handle(async (req) => {
    const ids = allContexts().map((c) => c.name);
    const wanted = req.body?.order;
    if (!Array.isArray(wanted) || new Set(wanted).size !== wanted.length) throw httpError(400, 'The new order could not be read. Reload the page and try again.');
    const known = wanted.filter((id) => ids.includes(id)); // one may have been removed meanwhile
    await audited({ user: req.user.username, action: 'cluster', changed: ['order changed'] }, async () => {
      // Clusters whose file is broken at the moment keep a place too.
      setClusterOrder([...new Set([...known, ...ids, ...getClusterOrder()])]);
      setContextOrder(getClusterOrder());
    });
    return { ok: true };
  }));

  api.get('/users', requireAdmin, (_req, res) => res.json(listUsers()));
  api.post('/users', requireAdmin, handle((req) => {
    const entry = { user: req.user.username, action: 'user-add' };
    return audited(entry, async () => {
      const user = publicUser(await createUser(req.body || {}));
      Object.assign(entry, { target: user.username, changed: [user.admin ? 'Administrator' : 'Member'], ...(user.grants.length && { rules: user.grants, clusters: clusterChanges([], user.grants) }) });
      return user;
    });
  }));
  api.put('/users/:id', requireAdmin, handle(async (req) => {
    const input = req.body || {};
    if (req.params.id === req.user.id) {
      if (input.admin === false || input.active === false) throw httpError(400, "You can't deactivate your own account or remove its administrator role.");
      if (input.password !== undefined) throw httpError(400, 'Change your own password from the account menu');
    }
    const before = listUsers().find((u) => u.id === req.params.id);
    const entry = { user: req.user.username, action: 'user-edit', target: before?.username };
    return audited(entry, async () => {
      const user = publicUser(await updateUser(req.params.id, input));
      endRevokedAccess();
      Object.assign(entry, userChanges(before, user, input.password !== undefined));
      return user;
    });
  }));
  api.delete('/users/:id', requireAdmin, handle(async (req) => {
    if (req.params.id === req.user.id) throw httpError(400, 'You cannot delete your own account');
    const target = listUsers().find((u) => u.id === req.params.id)?.username;
    await audited({ user: req.user.username, action: 'user-delete', target }, async () => deleteUser(req.params.id));
    endRevokedAccess();
    return { ok: true };
  }));

  api.get('/audit', requireAdmin, handle((req) => readAudit(req.query)));

  api.get('/namespaces', handle(async (req) => {
    const names = namespacesOf(req.user, req.query.context);
    if (names !== '*') return names;
    return (await listResources(req.query.context, 'namespaces')).map((n) => n.metadata.name).sort();
  }));
  api.get('/metrics', handle((req) => {
    const { context, namespace } = req.query;
    if (!canUseContext(req.user, context)) throw denied('use this cluster');
    return visibleMetrics(req.user, context, namespace);
  }));
  api.get('/metrics/history', handle((req) => {
    const { context, prefix, target } = req.query;
    const allowed = (key) => canSeeSeries(req.user, context, key);
    if (prefix) {
      if (!canUseContext(req.user, context)) throw denied('use this cluster');
      return metricsHistoryByPrefix(context, prefix, allowed);
    }
    if (!allowed(String(target))) throw denied('view this usage history');
    return metricsHistory(context, target);
  }));
  api.get('/counts', handle((req) => {
    if (!canUseContext(req.user, req.query.context)) throw denied('use this cluster');
    return countResources(req.query.context, (kind) => listScope(req.user, req.query.context, kind, req.query.namespace));
  }));
  // Everything the Overview page shows, worked out here so the browser does not download whole lists to count them.
  api.get('/overview', handle(async (req) => {
    const { user, query: { context, namespace } } = req;
    if (!canUseContext(user, context)) throw denied('use this cluster');
    const list = async (kind, options) => (canList(user, context, kind, namespace)
      ? listResources(context, kind, { namespaces: listScope(user, context, kind, namespace), ...options }) : null);
    const target = namespace ? `namespace/${namespace}` : 'cluster';
    const [pods, nodes, deployments, statefulsets, daemonsets, jobs, warnings, metrics, history] = await Promise.all([
      list('pods'),
      list('nodes').catch(() => null), // the kubeconfig itself may not be allowed to list nodes
      list('deployments'), list('statefulsets'), list('daemonsets'), list('jobs'),
      list('events', { fieldSelector: 'type=Warning' }),
      visibleMetrics(user, context, namespace),
      canSeeSeries(user, context, target) ? metricsHistory(context, target) : null,
    ]);
    return summarize({ pods, nodes, deployments, statefulsets, daemonsets, jobs, warnings }, { metrics, history: history?.points, namespace });
  }));
  // Names only, for the command palette.
  api.get('/search', handle(async (req) => {
    const { user, query: { context, namespace } } = req;
    const kinds = SEARCHABLE_KINDS.filter((kind) => canList(user, context, kind, namespace));
    const lists = await Promise.allSettled(kinds.map((kind) => listResources(context, kind, { namespaces: listScope(user, context, kind, namespace) })));
    return lists.flatMap((l, i) => (l.value || []).map((o) => ({ kind: kinds[i], name: o.metadata.name, namespace: o.metadata.namespace })));
  }));
  api.get('/resources/:kind', handle((req) => {
    const { context, namespace, labelSelector, fieldSelector } = req.query;
    const { kind } = req.params;
    return listResources(context, kind, { namespaces: listScope(req.user, context, kind, namespace), labelSelector, fieldSelector });
  }));
  api.get('/resources/:kind/:namespace/:name', handle(async (req) => {
    const r = authorize(req, 'view');
    if (r[1] !== 'secrets') return readResource(...r);
    // Values leave the server only when asked for, so the audit log can tell who read them.
    if (!req.query.reveal) return withoutValues(await readResource(...r));
    authorize(req, 'reveal');
    return audited(entryFor(req, 'reveal', r), () => readResource(...r));
  }));
  api.delete('/resources/:kind/:namespace/:name', handle(async (req) => {
    const r = authorize(req, 'delete');
    await audited(entryFor(req, 'delete', r), () => deleteResource(...r));
    return { ok: true };
  }));
  // Editing YAML. Secrets and their values are for administrators only, whatever the rules say.
  const authorizeEdit = (req) => {
    const { kind } = req.params;
    if (kind === 'events') throw httpError(400, 'Events cannot be edited');
    if (kind === 'secrets' && !req.user.admin) throw httpError(403, 'Only administrators can edit secrets');
    return authorize(req, 'edit');
  };
  // What an edit of a ConfigMap or Secret restarts: only workloads this user may restart. The rest are counted, not named.
  const affected = async (user, [context, kind, namespace, name]) => {
    if (kind !== 'configmaps' && kind !== 'secrets') return null;
    const all = await workloadsUsing(context, kind, namespace, name);
    const restarts = all.filter((w) => can(user, context, w.key, namespace, 'restart'));
    return { restarts, others: all.length - restarts.length };
  };
  api.get('/resources/:kind/:namespace/:name/edit', handle(async (req) => {
    const r = authorizeEdit(req);
    const read = () => readForEdit(...r);
    const [loaded, uses] = await Promise.all([r[1] === 'secrets' ? audited(entryFor(req, 'reveal', r), read) : read(), affected(req.user, r)]);
    return { ...loaded, uses };
  }));
  api.put('/resources/:kind/:namespace/:name', express.json({ limit: EDIT_LIMIT }), handle(async (req) => {
    const r = authorizeEdit(req);
    const { patch, changed } = planEdit(...r.slice(1), req.body);
    // Field names only: values may be secret.
    await audited({ ...entryFor(req, 'edit', r), changed: changed.slice(0, 20) }, () => editResource(...r, patch, req.body, !req.user.admin));
    // The edit is saved from here on, so a failed restart is reported and not thrown.
    try {
      const { restarts, others } = (await affected(req.user, r)) || { restarts: [], others: 0 };
      const targets = restarts.map((w) => [r[0], w.key, r[2], w.name]);
      const done = await Promise.allSettled(targets.map((t) => audited(entryFor(req, 'restart', t), () => restartResource(...t))));
      return { ok: true, restarted: restarts.filter((_, i) => done[i].status === 'fulfilled'), failed: restarts.filter((_, i) => done[i].status === 'rejected'), others };
    } catch (err) {
      return { ok: true, restarted: [], failed: [], others: 0, restartError: describeError(err).message };
    }
  }));
  api.post('/resources/:kind/:namespace/:name/scale', handle(async (req) => {
    const r = authorize(req, 'scale');
    const replicas = Number(req.body.replicas);
    if (!Number.isInteger(replicas) || replicas < 0) throw httpError(400, 'Enter a whole number of replicas, 0 or more.');
    await audited({ ...entryFor(req, 'scale', r), replicas }, () => scaleResource(...r, replicas));
    return { ok: true };
  }));
  api.post('/resources/:kind/:namespace/:name/restart', handle(async (req) => {
    const r = authorize(req, 'restart');
    await audited(entryFor(req, 'restart', r), () => restartResource(...r));
    return { ok: true };
  }));

  const canForward = (user, f) => hasContext(f.context) && can(user, f.context, f.kind, f.namespace, 'forward');
  api.get('/portforwards', (req, res) => res.json(listPortForwards((f) => canForward(req.user, f))));
  api.post('/portforwards', handle((req) => {
    const f = req.body || {};
    requireNamespace(f.namespace);
    requireName(f.name);
    if (f.kind !== 'pods' && f.kind !== 'services') throw httpError(400, 'Ports can only be forwarded from pods and services');
    if (!canForward(req.user, f)) throw denied(`forward ports in ${f.namespace}`);
    return audited(forwardEntry(req, 'forward', f), () => startPortForward(f, req.user.id));
  }));
  api.delete('/portforwards/:id', handle(async (req) => {
    const f = getPortForward(req.params.id);
    if (!canForward(req.user, f)) throw httpError(404, 'Port forward not found');
    await audited(forwardEntry(req, 'forward-stop', f), async () => stopPortForward(f.id));
    return { ok: true };
  }));
  app.use('/api', api);

  const wss = new WebSocketServer({ noServer: true });
  const streams = { '/ws/logs': { run: streamLogs, action: 'logs' }, '/ws/exec': { run: streamExec, action: 'shell' } };
  const open = new Map(); // WebSocket -> () => is its user still allowed to use it
  server.on('upgrade', (req, socket, head) => {
    if (!URL.canParse(req.url, 'http://localhost')) return socket.destroy(); // such as "//"
    const url = new URL(req.url, 'http://localhost');
    const stream = streams[url.pathname];
    if (!stream) return; // not ours (e.g. Vite HMR in dev mode)
    const params = Object.fromEntries(url.searchParams);
    const session = sessionFromToken(readCookie(req));
    const user = sessionUser(session);
    const allowed = () => hasContext(params.context) && can(sessionUser(session), params.context, 'pods', params.namespace, stream.action);
    if (!isLocalHost(req.headers.host) || !sameOrigin(req) || !validPod(params) || !allowed()) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      open.set(ws, allowed);
      const expiry = setTimeout(() => ws.terminate(), session.expires - Date.now());
      ws.on('close', () => {
        clearTimeout(expiry);
        open.delete(ws);
      });
      if (stream.action !== 'shell') return stream.run(ws, params);
      const { context, namespace, pod, container } = params;
      audited({ user: user.username, action: 'shell', context, kind: 'pods', namespace, name: pod, container }, () => stream.run(ws, params)).catch(() => {}); // the browser was already told
    });
  });

  // Logs, shells and port forwards outlive the request that started them, so changing a user has to end them. Signing out ends
  // that session's logs and shells; port forwards belong to the user and stay.
  function endRevokedAccess() {
    for (const [ws, allowed] of open) if (!allowed()) ws.terminate();
    for (const f of listPortForwards((fwd) => !canForward(activeUser(fwd.owner), fwd))) stopPortForward(f.id);
  }

  if (dev) {
    const { createServer } = await import('vite');
    const vite = await createServer({ root: ROOT, server: { middlewareMode: true, hmr: { server } }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(DIST, 'index.html')));
  }

  const actualPort = await listenWithFallback(server, port);
  if (exactPort && actualPort !== port) {
    server.close();
    throw new Error(`Port ${port} is already in use. Stop what is using it, or pass another --port.`);
  }
  const url = `http://localhost:${actualPort}`;
  const close = () => {
    stopAllPortForwards();
    server.close();
  };
  const openUrl = setupRequired() ? `${url}/#setup=${setupToken}` : url;
  return { url, openUrl, setupRequired: setupRequired(), port: actualPort, close };
}

function handle(fn) {
  return async (req, res) => {
    try {
      res.json(await fn(req, res));
    } catch (err) {
      const { status, message } = describeError(err);
      res.status(status).json({ message });
    }
  };
}

function requireAdmin(req, res, next) {
  if (!req.user.admin) return res.status(403).json({ message: 'Only administrators can do this' });
  next();
}

function denied(what) {
  return httpError(403, `You don't have access to ${what}. Ask an administrator.`);
}

// Checks the resource named in the URL and returns [context, kind, namespace, name].
function authorize(req, action) {
  const { kind } = req.params;
  const { context } = req.query;
  const def = kindDef(kind);
  const name = requireName(req.params.name);
  const namespace = def.namespaced ? requireNamespace(req.params.namespace) : undefined;
  if (!can(req.user, context, kind, kind === 'namespaces' ? name : namespace, action)) {
    throw denied(`${ACTIONS[action].label.toLowerCase()} ${def.label}${namespace ? ` in ${namespace}` : ''}`);
  }
  return [context, kind, namespace, name];
}

const entryFor = (req, action, [context, kind, namespace, name]) => ({ user: req.user.username, action, context, kind, namespace, name });

const forwardEntry = (req, action, { context, kind, namespace, name, port }) => ({ ...entryFor(req, action, [context, kind, namespace, name]), port: Number(port) });

// What an administrator changed about a user, in words. New access rules are kept in full, since they decide what was possible.
function userChanges(before, after, newPassword) {
  const changed = [];
  if (before.username !== after.username) changed.push(`username is now ${after.username}`);
  if (before.name !== after.name) changed.push('full name');
  if (before.admin !== after.admin) changed.push(after.admin ? 'made Administrator' : 'made Member');
  if (before.active !== after.active) changed.push(after.active ? 'activated' : 'deactivated');
  if (newPassword) changed.push('password reset');
  if (JSON.stringify(before.grants) === JSON.stringify(after.grants)) return { changed };
  return { ...(!changed.length && { action: 'access' }), changed: [...changed, `now ${after.grants.length} access rule${after.grants.length === 1 ? '' : 's'}`], rules: after.grants, clusters: clusterChanges(before.grants, after.grants) };
}

// The clusters whose rules differ, as [{ context, change }], where the change is added, changed or removed.
function clusterChanges(before, after) {
  const rulesFor = (grants, context) => grants.filter((g) => g.context === context);
  return [...new Set([...before, ...after].map((g) => g.context))].flatMap((context) => {
    const [was, now] = [rulesFor(before, context), rulesFor(after, context)];
    if (JSON.stringify(was) === JSON.stringify(now)) return [];
    return [{ context, change: !was.length ? 'added' : !now.length ? 'removed' : 'changed' }];
  });
}

// Namespaces to query for a list: the selected one, or everything the user may see (undefined = whole cluster).
function listScope(user, context, kind, namespace) {
  const def = kindDef(kind);
  const scope = scopeOf(user, context, kind);
  const where = def.namespaced && namespace ? requireNamespace(namespace) : null;
  if (!scope.length || (where && scope !== '*' && !scope.includes(where))) throw denied(`view ${def.label}${where ? ` in ${where}` : ''}`);
  if (where) return [where];
  return scope === '*' ? undefined : scope;
}

// The metrics snapshot, cut down to the nodes and pods this user may view.
async function visibleMetrics(user, context, namespace) {
  const metrics = await currentMetrics(context, namespace);
  const pods = scopeOf(user, context, 'pods');
  return {
    ...metrics,
    nodes: can(user, context, 'nodes', undefined, 'view') ? metrics.nodes : {},
    pods: pods === '*' ? metrics.pods : Object.fromEntries(Object.entries(metrics.pods).filter(([key]) => pods.includes(key.split('/')[0]))),
  };
}

// Usage history keys: "cluster", "node/<name>", "namespace/<ns>", "pod/<ns>/<name>".
function canSeeSeries(user, context, key) {
  const [type, namespace] = key.split('/');
  if (type === 'cluster' || type === 'node') return can(user, context, 'nodes', undefined, 'view');
  return can(user, context, 'pods', namespace, 'view');
}

function validPod({ namespace, pod, container }) {
  try {
    requireNamespace(namespace);
    requireName(pod);
    requireName(container);
    return true;
  } catch {
    return false;
  }
}

function isLocalHost(host) {
  if (!host) return false;
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  return LOCAL_HOSTS.has(hostname);
}

// Behind a proxy, `Host` is this server and X-Forwarded-Host the address people opened. A proxy appends to what the caller sent, so
// only the last value counts. Another site's page cannot send this header: browsers ask first, and KubeAtrium never agrees.
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers['x-forwarded-host']?.split(',').at(-1).trim() || req.headers.host;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function readCookie(req) {
  const match = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  return match ? match.slice(COOKIE.length + 1) : '';
}

function sameToken(given, token) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}
