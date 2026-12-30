import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { api, resourcePath } from './api.js';
import { KINDS, RESTARTABLE } from '../shared/kinds.js';
import { countOf, forwardHost, isProd, kubectl, shortContext, storage, store } from './util.js';
import { FIRST_CLUSTER, forgetData, useClickBeside, useClosing, PollingPaused, savedPage, usePageHistory, usePoll } from './hooks.js';
import { Activity, LayoutDashboard, LayoutGrid, ScrollText, ShieldCheck, Waypoints } from 'lucide-react';
import { KIND_ICONS } from './icons.js';
import { plain } from './messages.js';
import { APP_TITLE } from './title.js';
import { toast } from './toast.jsx';
import { AccessContext } from './access.js';
import { namespacesOf } from '../shared/permissions.js';
import AdminPanel, { ADMIN_TABS } from './components/AdminPanel.jsx';
import Audit from './components/Audit.jsx';
import Profile from './components/Profile.jsx';
import Rail from './components/Rail.jsx';
import Topbar, { NamespacePicker } from './components/Topbar.jsx';
import Overview from './components/Overview.jsx';
import Palette from './components/Palette.jsx';
import ResourceUsage from './components/ResourceUsage.jsx';
import { METRICS_POLL_MS, MetricsContext } from './usage.jsx';
import Sidebar from './components/Sidebar.jsx';
import Welcome from './components/Welcome.jsx';
import ResourceList from './components/ResourceList.jsx';
import YamlDiff from './components/YamlDiff.jsx';
import Details from './components/Details.jsx';
import Dock from './components/Dock.jsx';
import PortForwards from './components/PortForwards.jsx';
import { ConfirmDialog, PromptDialog } from './components/Dialogs.jsx';

const VIEWS = {
  overview: { title: 'Overview', icon: LayoutDashboard },
  usage: { title: 'Resource Usage', icon: Activity },
  portforwards: { title: 'Port Forwarding', icon: Waypoints },
};
const NAMESPACE_POLL_MS = 60000;
const COUNTS_POLL_MS = 60000;
// Pages that show CPU and memory: these lists, and these details panels (which list their pods).
const USAGE_LISTS = ['pods', 'nodes', 'deployments', 'statefulsets', 'daemonsets'];
const USAGE_DETAILS = [...USAGE_LISTS, 'replicasets', 'jobs', 'services'];

const workloadNames = (list) => list.map((w) => `${KINDS[w.key].kind} ${w.name}`).join(', ');

// What saving an edit restarts, for the review dialog. `uses` is set for ConfigMaps and Secrets.
function restartNote(kind, uses) {
  if (RESTARTABLE.has(kind)) return ' Its pods restart one by one.';
  if (!uses) return '';
  const restarts = uses.restarts.length ? ` These use it and restart: ${workloadNames(uses.restarts)}.` : '';
  const others = uses.others ? ` ${countOf(uses.others, 'workload')} using it will not restart, because you don't have Restart access there. Running pods keep the old values until someone restarts them.` : '';
  return restarts + others || ' No Deployment, StatefulSet or DaemonSet uses it, so nothing restarts.';
}

export default function App({ user, theme, onSession }) {
  const [startFresh] = useState(() => location.hash === FIRST_CLUSTER); // a new tab opened from the logo
  const [initial] = useState(() => savedPage(user.id) || { context: startFresh ? null : storage('context', null), kind: storage('kind', 'pods'), view: 'overview', selected: null, adminPage: null });
  const [landed, setLanded] = useState(() => !!savedPage(user.id) || initial.context !== null); // false just after sign-in
  const [contexts, setContexts] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [contextName, setContextName] = useState(initial.context);
  const [kind, setKind] = useState(initial.kind);
  const [view, setView] = useState(initial.view);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [adminPage, setAdminPage] = useState(initial.adminPage); // 'audit', or a tab of the admin panel
  const [namespace, setNamespaceState] = useState('');
  const [selected, setSelected] = useState(initial.selected);
  const [dock, setDock] = useState({ tabs: [], active: null });
  const [dialog, setDialog] = useState(null);
  const [refreshSignal, setRefreshSignal] = useState(0);

  usePageHistory(user.id, landed ? { context: contextName, kind, view, selected, adminPage } : null, async (p) => {
    if (!(await mayLeave())) return false;
    setContextName(p.context);
    setKind(p.kind);
    setView(p.view);
    setSelected(p.selected);
    setAdminPage(p.adminPage);
    return true;
  });

  useEffect(() => {
    if (startFresh) history.replaceState(history.state, '', location.pathname); // so reloading keeps the page shown by then
  }, [startFresh]);

  // Skipped config files are named once when the app opens, and after every reload.
  const warned = useRef(new Set());
  const loadContexts = useCallback(async (reload = false) => {
    try {
      setContexts(await api(reload ? '/contexts/reload' : '/contexts', { method: reload ? 'POST' : 'GET' }));
      setLoadError(null);
      const problems = user.admin ? await api('/configs/problems') : [];
      for (const { path, problem } of problems) {
        const text = `${path} was skipped, so its clusters are not shown. ${problem}`;
        if (reload || !warned.current.has(text)) toast(text, 'error');
        warned.current.add(text);
      }
      if (reload && !problems.length) toast('Kubeconfig reloaded');
    } catch (err) {
      if (reload) toast(err.message, 'error');
      else setLoadError(err);
    }
  }, [user.admin]);
  // Shows a new order at once. Without one, saving it failed and the real order is fetched.
  const orderContexts = (ids) => (ids ? setContexts((list) => list && ids.flatMap((id) => list.filter((c) => c.name === id))) : loadContexts());
  const rules = JSON.stringify([user.admin, user.grants]);
  useEffect(() => forgetData, [rules]); // also when signing out
  useEffect(() => {
    loadContexts(); // again when an administrator changes this user's access
  }, [loadContexts, rules]);

  const ctx = useMemo(() => contexts?.find((c) => c.name === contextName) || null, [contexts, contextName]);
  const prod = isProd(ctx);

  useEffect(() => {
    if (ctx) {
      const ns = storage(`ns.${ctx.name}`, ctx.namespace || '');
      const allowed = namespacesOf(user, ctx.name);
      setNamespaceState(allowed === '*' || allowed.includes(ns) ? ns : '');
    }
  }, [ctx]);

  const page = user.admin ? adminPage : null;
  const def = KINDS[kind];
  const showNamespaces = view === 'overview' || (view === 'resources' && def.namespaced);
  const showUsage = (view === 'resources' && USAGE_LISTS.includes(kind)) || USAGE_DETAILS.includes(selected?.kind);

  // Each poll runs only while something on screen uses it.
  const namespaces = usePoll(
    () => api('/namespaces', { query: { context: contextName } }),
    [contextName],
    { enabled: !!ctx, paused: !!page || !showNamespaces, interval: NAMESPACE_POLL_MS, remember: `namespaces ${contextName}` },
  );
  const metrics = usePoll(() => api('/metrics', { query: { context: contextName, namespace } }), [contextName, namespace], { enabled: !!ctx, paused: !!page || !showUsage, interval: METRICS_POLL_MS, remember: `metrics ${contextName} ${namespace}` });
  const counts = usePoll(() => api('/counts', { query: { context: contextName, namespace } }), [contextName, namespace], { enabled: !!ctx, paused: !!page, interval: COUNTS_POLL_MS, remember: `counts ${contextName} ${namespace}` });

  const connect = (name) => {
    setContextName(name);
    store('context', name);
    setView('overview');
    setSelected(null);
    setAdminPage(null);
  };
  useEffect(() => {
    if (landed || !contexts) return;
    if (contexts.length) connect(contexts[0].name);
    setLanded(true);
  }, [landed, contexts]);
  const chooseKind = (k) => {
    setKind(k);
    store('kind', k);
    setView('resources');
    setSelected(null);
  };
  const setNamespace = (ns) => {
    setNamespaceState(ns);
    store(`ns.${contextName}`, ns);
  };

  const ask = (Component, props) =>
    new Promise((resolve) =>
      setDialog(
        <Component
          prod={prod}
          {...props}
          onResult={(v) => {
            setDialog(null);
            resolve(v);
          }}
        />,
      ),
    );

  // Name of the object whose YAML has unsaved changes. Going anywhere that would drop them asks first.
  const unsaved = useRef(null);
  const mayLeave = async () => {
    if (!unsaved.current) return true;
    const ok = await ask(ConfirmDialog, { prod: false, title: 'Discard changes?', message: `Your changes to the YAML of ${unsaved.current} are not saved.`, actionLabel: 'Discard changes', danger: true });
    if (ok) unsaved.current = null;
    return ok;
  };
  const guarded = (fn) => async (...args) => {
    if (await mayLeave()) fn(...args);
  };

  const run = async (label, fn) => {
    try {
      await fn();
      toast(label);
      setRefreshSignal((n) => n + 1);
      counts.refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  const ref = (k, obj) => ({ kindKey: k, ns: obj.metadata.namespace, name: obj.metadata.name, def: KINDS[k] });
  const target = (r) => `${r.def.kubectl}/${r.name}`;
  const nsArg = (r) => (r.ns ? `-n ${r.ns}` : '');

  const actions = {
    select: async (k, ns, name) => {
      if (selected?.kind === k && selected.namespace === ns && selected.name === name) return;
      if (await mayLeave()) setSelected({ kind: k, namespace: ns, name });
    },
    close: guarded(() => setSelected(null)),
    mayLeave,
    setUnsaved: (name) => {
      unsaved.current = name;
    },

    // Shows what will change, then saves. Resolves to false when cancelled or refused by the cluster.
    async saveYaml(item, body, { before, after, uses }) {
      const { kind } = KINDS[item.kind];
      const ok = await ask(ConfirmDialog, {
        title: `Save ${kind} ${item.name}`,
        message: `These changes apply to the live cluster straight away${item.namespace ? `, in namespace "${item.namespace}"` : ''}.${restartNote(item.kind, uses)}`,
        details: <YamlDiff before={before} after={after} />,
        confirmWord: item.name,
        actionLabel: 'Save changes',
      });
      if (!ok) return false;
      let result;
      try {
        result = await api(resourcePath(item.kind, item.namespace, item.name), { method: 'PUT', body, query: { context: contextName } });
      } catch (err) {
        toast(`Could not save ${item.name}. ${err.message}`, 'error');
        return false;
      }
      unsaved.current = null;
      const { restarted, failed, restartError } = result;
      toast(`Saved ${item.name}${RESTARTABLE.has(item.kind) ? '. Its pods are restarting' : restarted.length ? `. Restarting ${workloadNames(restarted)}` : ''}`);
      if (failed.length || restartError) toast(`Saved, but could not restart ${failed.length ? workloadNames(failed) : `what uses it`}. Those pods still have the old values.${restartError ? ` ${plain(restartError)}` : ''}`, 'error');
      setRefreshSignal((n) => n + 1);
      return true;
    },

    async remove(k, obj) {
      const r = ref(k, obj);
      const ok = await ask(ConfirmDialog, {
        title: `Delete ${r.def.kind}`,
        message: `Delete ${r.def.kind} "${r.name}"${r.ns ? ` in namespace "${r.ns}"` : ''}?`,
        command: kubectl(contextName, 'delete', r.def.kubectl, r.name, nsArg(r)),
        confirmWord: r.name,
        actionLabel: 'Delete',
        danger: true,
      });
      if (!ok) return;
      await run(`Deleted ${r.def.kind} ${r.name}`, () => api(resourcePath(k, r.ns, r.name), { method: 'DELETE', query: { context: contextName } }));
      setSelected((s) => (s?.name === r.name && s?.kind === k ? null : s));
    },

    async scale(k, obj) {
      const r = ref(k, obj);
      const value = await ask(PromptDialog, {
        title: `Scale ${r.def.kind} ${r.name}`,
        label: 'Replicas',
        type: 'number',
        initial: obj.spec.replicas ?? 0,
        actionLabel: 'Scale',
        commandFor: (v) => kubectl(contextName, 'scale', target(r), `--replicas=${v}`, nsArg(r)),
      });
      if (value === null) return;
      await run(`Scaled ${r.name} to ${value}`, () =>
        api(`${resourcePath(k, r.ns, r.name)}/scale`, { method: 'POST', body: { replicas: Number(value) }, query: { context: contextName } }));
    },

    async restart(k, obj) {
      const r = ref(k, obj);
      const ok = await ask(ConfirmDialog, {
        title: `Restart ${r.def.kind}`,
        message: `Rolling restart of "${r.name}". Pods are replaced one by one.`,
        command: kubectl(contextName, 'rollout', 'restart', target(r), nsArg(r)),
        actionLabel: 'Restart',
      });
      if (!ok) return;
      await run(`Restarted ${r.name}`, () => api(`${resourcePath(k, r.ns, r.name)}/restart`, { method: 'POST', query: { context: contextName } }));
    },

    openLogs(pod, container, previous = false) {
      addTab({ type: 'logs', pod: pod.metadata.name, namespace: pod.metadata.namespace, container, previous, containers: pod.spec.containers.map((c) => c.name) });
    },

    async openShell(pod, container) {
      if (prod) {
        const ok = await ask(ConfirmDialog, {
          title: 'Open shell on production',
          message: `Open an interactive shell in ${pod.metadata.name} / ${container}?`,
          command: kubectl(contextName, 'exec', '-it', pod.metadata.name, `-c ${container}`, `-n ${pod.metadata.namespace}`, '--', 'sh'),
          actionLabel: 'Open shell',
        });
        if (!ok) return;
      }
      addTab({ type: 'shell', pod: pod.metadata.name, namespace: pod.metadata.namespace, container });
    },

    async portForward(k, obj, port) {
      const r = ref(k, obj);
      const value = await ask(PromptDialog, {
        title: `Port forward ${r.def.kind} ${r.name}:${port}`,
        label: 'Local port (if busy, the next free one is used)',
        type: 'number',
        initial: port,
        actionLabel: 'Start',
        commandFor: (v) => kubectl(contextName, 'port-forward', target(r), `${v}:${port}`, nsArg(r)),
      });
      if (value === null) return;
      try {
        const fwd = await api('/portforwards', { method: 'POST', body: { context: contextName, namespace: r.ns, kind: k, name: r.name, port, localPort: Number(value) } });
        toast(`Forwarding ${forwardHost(fwd.localPort)} → ${r.name}:${port}`);
        window.open(`http://${forwardHost(fwd.localPort)}`, '_blank', 'noopener');
      } catch (err) {
        toast(err.message, 'error');
      }
    },
  };

  const leavePage = (fn) => guarded((...args) => {
    setAdminPage(null);
    fn(...args);
  });
  const paletteCommands = {
    view: leavePage(setView),
    kind: leavePage(chooseKind),
    namespace: leavePage(setNamespace),
    context: guarded(connect),
    select: leavePage((k, ns, name) => setSelected({ kind: k, namespace: ns, name })),
    theme: theme.toggle,
    reload: () => loadContexts(true),
    users: () => setAdminPage('users'),
    access: () => setAdminPage('access'),
    clusters: () => setAdminPage('clusters'),
    audit: () => setAdminPage('audit'),
  };

  function addTab(tab) {
    const id = `${tab.type}-${Date.now()}`;
    setDock((d) => ({ tabs: [...d.tabs, { ...tab, id, context: contextName }], active: id }));
  }

  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      } else if (e.key === 'Escape' && !dialog && !paletteOpen) actions.close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialog, paletteOpen]);

  const access = useMemo(() => ({ user, context: contextName }), [user, contextName]);
  const panel = useClosing(selected, `${contextName}/${view}/${kind}`);
  useClickBeside(!!selected && !page && !dialog && !paletteOpen, () => actions.close());

  const title = ctx ? `${shortContext(ctx.name)} · ${APP_TITLE}` : APP_TITLE;
  useEffect(() => {
    document.title = title;
    return () => { document.title = APP_TITLE; }; // signed out: do not leave a cluster's name in the tab
  }, [title]);

  const confirm = (props) => ask(ConfirmDialog, { ...props, prod: false });
  const hideCluster = async (id, hidden) => {
    const name = shortContext(id);
    if (hidden && !(await confirm({
      title: `Hide ${name}`,
      message: 'Nobody can open this cluster in KubeAtrium until an administrator shows it again, and open shells, logs and port forwards to it end. The cluster itself and your kubeconfig file are not changed.',
      actionLabel: 'Hide cluster',
      danger: true,
    }))) return;
    try {
      await api('/clusters', { method: 'PUT', body: { context: id, hidden } });
      toast(hidden ? `${name} is now hidden` : `${name} is now shown`);
      loadContexts();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const topbar = (icon, crumbs, controls) => (
    <Topbar icon={icon} crumbs={crumbs} theme={theme} page={page} onAdmin={user.admin ? () => setAdminPage('users') : null} profile={<Profile user={user} onSession={onSession} />}>{controls}</Topbar>
  );

  return (
    <AccessContext.Provider value={access}>
    <MetricsContext.Provider value={metrics.data}>
    <div className="app">
      <Rail contexts={contexts || []} active={ctx && !page ? contextName : null} home={!ctx && !page} onSelect={guarded(connect)} onHome={guarded(() => { setContextName(null); setSelected(null); setAdminPage(null); })} user={user} page={page} onPage={setAdminPage} onPalette={() => setPaletteOpen(true)} />
      {page && (
        <main className="main">
          {page === 'audit' ? topbar(ScrollText, ['Audit log']) : topbar(ShieldCheck, ['Admin panel'])}
          <div className="content">
            {ADMIN_TABS.includes(page) && <AdminPanel tab={page} onTab={setAdminPage} onHide={hideCluster} onOrdered={orderContexts} onConfigsChanged={() => loadContexts()} me={user} contexts={contexts || []} onSession={onSession} confirm={confirm} />}
            {page === 'audit' && <Audit />}
          </div>
        </main>
      )}
      {/* Hidden rather than unmounted, so visiting an admin page does not end open shells. */}
      <PollingPaused.Provider value={!!page}>
      <div style={{ display: page ? 'none' : 'contents' }}>
      {ctx ? (
        <>
          <Sidebar ctx={ctx} kind={kind} view={view} counts={counts.data} onKind={guarded(chooseKind)} onView={guarded(setView)} />
          <main className="main">
            {topbar(
              view === 'resources' ? KIND_ICONS[kind] : VIEWS[view].icon,
              [shortContext(ctx.name), ...(view === 'resources' ? [def.group, def.label] : [VIEWS[view].title])],
              showNamespaces && <NamespacePicker value={namespace} namespaces={namespaces} onChange={setNamespace} />,
            )}
            <div className="content">
              {view === 'portforwards' && <PortForwards />}
              {view === 'usage' && <ResourceUsage context={contextName} onNamespace={guarded((ns) => { setNamespace(ns); chooseKind('pods'); })} actions={actions} />}
              {view === 'overview' && <Overview context={contextName} namespace={namespace} actions={actions} onKind={guarded(chooseKind)} />}
              {view === 'resources' && (
                <ResourceList
                  key={`${contextName}/${kind}`}
                  context={contextName}
                  kind={kind}
                  namespace={namespace}
                  selected={selected}
                  actions={actions}
                  refreshSignal={refreshSignal}
                />
              )}
              {panel && (
                <Details key={`${panel.item.kind}/${panel.item.namespace}/${panel.item.name}`} context={contextName} item={panel.item} closing={panel.closing} onClosed={panel.onClosed} actions={actions} refreshSignal={panel.closing ? 0 : refreshSignal} />
              )}
            </div>
            <Dock dock={dock} setDock={setDock} />
          </main>
        </>
      ) : (
        <main className="main">
          {topbar(LayoutGrid, ['KubeAtrium'])}
          <div className="content">
            <Welcome contexts={contexts} error={loadError} onConnect={connect} onReload={user.admin ? () => loadContexts(true) : null} />
          </div>
        </main>
      )}
      </div>
      </PollingPaused.Provider>
      {dialog}
      {paletteOpen && (
        <Palette
          context={ctx ? contextName : null}
          contexts={contexts}
          namespace={namespace}
          namespaces={namespaces.data}
          onClose={() => setPaletteOpen(false)}
          commands={paletteCommands}
        />
      )}
    </div>
    </MetricsContext.Provider>
    </AccessContext.Provider>
  );
}
