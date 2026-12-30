import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, FileText, Inbox, RotateCw, Scale, Search, SquareTerminal, Trash2 } from 'lucide-react';
import { api } from '../api.js';
import { KINDS, RESTARTABLE, SCALABLE } from '../../shared/kinds.js';
import { COLUMNS, DEFAULT_SORT } from '../columns.jsx';
import { usePoll, useRowWindow } from '../hooks.js';
import { countOf, kubectl, nsFlag } from '../util.js';
import { aggregate, useMetrics, workloadOf } from '../usage.jsx';
import { useAccess } from '../access.js';
import KubectlHint from './KubectlHint.jsx';
import { plain } from '../messages.js';
import ErrorBox from './ErrorBox.jsx';

const SKELETON_ROWS = 8;
const WORKLOAD_KINDS = new Set(['deployments', 'statefulsets', 'daemonsets']);

export default function ResourceList({ context, kind, namespace, selected, actions, refreshSignal }) {
  const def = KINDS[kind];
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState(DEFAULT_SORT[kind] || { col: 'Name', dir: 1 });
  const searchRef = useRef(null);
  const ns = def.namespaced ? namespace : '';

  const { data, error, loading, refresh } = usePoll(() => api(`/resources/${kind}`, { query: { context, namespace: ns } }), [context, kind, ns], { remember: `list ${context} ${kind} ${ns}` });
  useEffect(() => {
    if (refreshSignal) refresh();
  }, [refreshSignal, refresh]);

  // Workload tables sum the usage of their pods, so they need the pod list too.
  const metrics = useMetrics();
  const { allowList } = useAccess();
  const isWorkload = WORKLOAD_KINDS.has(kind) && allowList('pods', ns);
  const pods = usePoll(() => api('/resources/pods', { query: { context, namespace: ns } }), [context, ns], { enabled: isWorkload, remember: `list ${context} pods ${ns}` });
  const ctx = useMemo(() => {
    if (!isWorkload || !pods.data) return { metrics };
    const groups = aggregate(pods.data, metrics, (p) => {
      const w = workloadOf(p);
      return `${w.kind}/${p.metadata.namespace}/${w.name}`;
    });
    return { metrics, workloads: new Map(groups.map((g) => [g.key, g])) };
  }, [metrics, isWorkload, pods.data]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) && !e.target.closest?.('.xterm')) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const columns = useMemo(() => COLUMNS[kind].filter((c) => c.label !== 'Namespace' || (def.namespaced && !ns)), [kind, def, ns]);
  const rows = useMemo(() => {
    if (!data) return [];
    const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
    const filtered = terms.length
      ? data.filter((o) => {
          const text = columns.filter((c) => !c.usage).map((c) => String(c.value(o, ctx))).join(' ').toLowerCase();
          return terms.every((t) => text.includes(t));
        })
      : data;
    const col = columns.find((c) => c.label === sort.col) || columns[0];
    return [...filtered].sort((a, b) => compare(col.value(a, ctx), col.value(b, ctx)) * sort.dir);
  }, [data, search, sort, columns, ctx]);

  // The same functions on every render, calling the latest ones, so that rows which did not change are not drawn again.
  const latest = useRef(actions);
  latest.current = actions;
  const [rowActions] = useState(() => Object.fromEntries(Object.keys(actions).map((name) => [name, (...args) => latest.current[name](...args)])));

  const view = useRowWindow(rows.length);
  // Only some rows are drawn in a long table, so one hidden row with the widest cells keeps the columns from moving while scrolling.
  const widest = useMemo(() => (view.active ? columns.map((c) => c.usage ? data[0] : data.reduce((a, b) => (String(c.value(b, ctx)).length > String(c.value(a, ctx)).length ? b : a))) : null), [view.active, data, columns, ctx]);

  const toggleSort = (label) => setSort((s) => ({ col: label, dir: s.col === label ? -s.dir : 1 }));
  const hasActions = kind === 'pods' || SCALABLE.has(kind) || RESTARTABLE.has(kind);
  const colCount = columns.length + (hasActions ? 1 : 0);

  return (
    <section className="page">
      <header className="page-header">
        <span className="muted">{data && (search ? `${rows.length} of ${data.length}` : countOf(rows.length, 'item'))}</span>
        <div className="filter">
          <Search size={14} />
          <input ref={searchRef} placeholder={`Filter ${def.label.toLowerCase()}…`} value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setSearch('')} />
          {!search && <kbd>/</kbd>}
        </div>
      </header>
      <KubectlHint command={kubectl(context, 'get', kind, def.namespaced ? nsFlag(ns) : '', kind === 'pods' ? '-o wide' : '')} />
      {(kind === 'pods' || kind === 'nodes') && <KubectlHint command={kubectl(context, 'top', kind === 'pods' ? 'pods' : 'nodes', kind === 'pods' ? nsFlag(ns) : '', '--sort-by=cpu')} />}
      {metrics && !metrics.available && metrics.error && (kind === 'pods' || kind === 'nodes' || isWorkload) && <ErrorBox error={{ message: `CPU and memory usage can't be shown. ${plain(metrics.error)}` }} />}
      <ErrorBox error={error} />
      <div className="table-wrap">
        <table className={`table ${view.active ? 'windowed' : ''}`} aria-rowcount={rows.length + 1}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.label} onClick={() => toggleSort(c.label)} className={sort.col === c.label ? 'sorted' : ''}>
                  {c.label}
                  {sort.col === c.label && <span className="sort-arrow">{sort.dir > 0 ? <ArrowUp size={12} /> : <ArrowDown size={12} />}</span>}
                </th>
              ))}
              {hasActions && <th className="actions-col" />}
            </tr>
          </thead>
          <tbody ref={view.body}>
            {widest && (
              <tr className="sizer" aria-hidden="true" inert>
                {columns.map((c, i) => <td key={c.label} className={c.mono ? 'mono' : c.num ? 'num' : ''}><div>{c.render ? c.render(widest[i], ctx) : c.value(widest[i], ctx)}</div></td>)}
                {hasActions && <td className="actions-col"><div><RowActions kind={kind} obj={data[0]} actions={rowActions} /></div></td>}
              </tr>
            )}
            {view.above > 0 && <tr className="spacer" aria-hidden="true"><td colSpan={colCount} style={{ height: view.above }} /></tr>}
            {loading &&
              Array.from({ length: SKELETON_ROWS }, (_, i) => (
                <tr key={i} className="skeleton-row">
                  {Array.from({ length: colCount }, (_, j) => <td key={j} />)}
                </tr>
              ))}
            {rows.slice(view.start, view.end).map((o, i) => {
              const isSel = selected?.kind === kind && selected?.name === o.metadata.name && selected?.namespace === o.metadata.namespace;
              return <Row key={o.metadata.uid || `${o.metadata.namespace}/${o.metadata.name}`} kind={kind} obj={o} index={view.start + i + 2} selected={isSel} columns={columns} ctx={ctx} actions={rowActions} hasActions={hasActions} />;
            })}
            {view.below > 0 && <tr className="spacer" aria-hidden="true"><td colSpan={colCount} style={{ height: view.below }} /></tr>}
          </tbody>
        </table>
        {!loading && data && rows.length === 0 && (
          <div className="empty">
            <Inbox size={28} />
            {search ? `No ${def.label.toLowerCase()} match "${search}"` : `No ${def.label.toLowerCase()}${ns ? ` in ${ns}` : ''}`}
          </div>
        )}
      </div>
    </section>
  );
}

// Drawing all rows again just to highlight one takes long enough to swallow the start of the details panel's animation.
const Row = memo(function Row({ kind, obj, index, selected, columns, ctx, actions, hasActions }) {
  const { namespace, name } = obj.metadata;
  return (
    <tr data-row aria-rowindex={index} className={selected ? 'selected' : ''} onClick={() => actions.select(kind, namespace, name)}>
      {columns.map((c) => (
        <td key={c.label} className={c.mono ? 'mono' : c.num ? 'num' : ''}>{c.render ? c.render(obj, ctx) : c.value(obj, ctx)}</td>
      ))}
      {hasActions && (
        <td className="actions-col" onClick={(e) => e.stopPropagation()}>
          <RowActions kind={kind} obj={obj} actions={actions} />
        </td>
      )}
    </tr>
  );
});

function RowActions({ kind, obj, actions }) {
  const { allow } = useAccess();
  const may = (action) => allow(kind, obj.metadata.namespace, obj.metadata.name, action);
  if (kind === 'pods') {
    const container = obj.spec.containers[0]?.name;
    return (
      <span className="row-actions">
        {may('logs') && <button className="btn-ghost" title="Logs" onClick={() => actions.openLogs(obj, container)}><FileText size={15} /></button>}
        {may('shell') && <button className="btn-ghost" title="Shell" onClick={() => actions.openShell(obj, container)}><SquareTerminal size={15} /></button>}
        {may('delete') && <button className="btn-ghost danger" title="Delete" onClick={() => actions.remove(kind, obj)}><Trash2 size={15} /></button>}
      </span>
    );
  }
  return (
    <span className="row-actions">
      {SCALABLE.has(kind) && may('scale') && <button className="btn-ghost" title="Scale" onClick={() => actions.scale(kind, obj)}><Scale size={15} /></button>}
      {RESTARTABLE.has(kind) && may('restart') && <button className="btn-ghost" title="Rollout restart" onClick={() => actions.restart(kind, obj)}><RotateCw size={15} /></button>}
    </span>
  );
}

function compare(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}
