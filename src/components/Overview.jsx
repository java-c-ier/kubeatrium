import { useState } from 'react';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { api } from '../api.js';
import { KINDS } from '../../shared/kinds.js';
import { KIND_ICONS } from '../icons.js';
import { Age, Status } from '../columns.jsx';
import { usePoll } from '../hooks.js';
import { kubectl, nsFlag } from '../util.js';
import KubectlHint from './KubectlHint.jsx';
import { plain } from '../messages.js';
import ErrorBox from './ErrorBox.jsx';
import UsageSummary from './UsageSummary.jsx';
import { UsageMeter, fmtCpu, fmtMem, historyPoints } from '../usage.jsx';

const POLL_MS = 30000;
const POD_GROUPS = [
  { tone: 'good', label: 'Running' },
  { tone: 'warning', label: 'Pending' },
  { tone: 'critical', label: 'Failing' },
  { tone: 'neutral', label: 'Completed' },
];

export default function Overview({ context, namespace, actions, onKind }) {
  const { data, error } = usePoll(() => api('/overview', { query: { context, namespace } }), [context, namespace], { interval: POLL_MS, remember: `overview ${context} ${namespace}` });

  return (
    <div className="overview-page">
      <header className="page-header">
        <span className="muted">{namespace ? `Namespace ${namespace}` : 'All namespaces'} · refreshes every {POLL_MS / 1000}s</span>
      </header>
      <ErrorBox error={error} />
      {!data && !error && <div className="muted">Loading cluster state…</div>}
      {data && <Dashboard data={data} context={context} namespace={namespace} actions={actions} onKind={onKind} />}
    </div>
  );
}

function Dashboard({ data, context, namespace, actions, onKind }) {
  const { pods, nodes, deployments, statefulsets, daemonsets, jobs, degraded, attention, warnings, usage } = data;
  const failing = pods?.tones.critical;
  const pending = pods?.tones.warning;
  const trend = (key) => (usage.history ? historyPoints({ points: usage.history }, key) : undefined);

  return (
    <>
      <div className="tiles">
        {nodes && (
          <Tile kind="nodes" onKind={onKind} value={nodes.ready} of={nodes.total}
            sub={nodes.ready === nodes.total ? <Status tone="good" value="All ready" /> : <Status tone="critical" value={`${nodes.total - nodes.ready} not ready`} />} />
        )}
        {pods && <Tile kind="pods" onKind={onKind} value={pods.tones.good} of={pods.total}
          sub={failing ? <Status tone="critical" value={`${failing} failing`} /> : pending ? <Status tone="warning" value={`${pending} pending`} /> : <span>running</span>} />}
        {deployments && <Tile kind="deployments" onKind={onKind} value={deployments.healthy} of={deployments.total} sub={<span>available</span>} />}
        {statefulsets && <Tile kind="statefulsets" onKind={onKind} value={statefulsets.healthy} of={statefulsets.total} sub={<span>ready</span>} />}
        {daemonsets && <Tile kind="daemonsets" onKind={onKind} value={daemonsets.healthy} of={daemonsets.total} sub={<span>ready</span>} />}
        {jobs && <Tile kind="jobs" onKind={onKind} value={jobs.total} sub={jobs.failed ? <Status tone="critical" value={`${jobs.failed} failed`} /> : <span>none failed</span>} />}
      </div>

      {usage?.available ? (
        <div className="usage-summary">
          <UsageSummary label={namespace ? `CPU · ${namespace}` : nodes ? 'Cluster CPU' : 'CPU'} used={usage.used.cpu} requested={usage.requested.cpu} limits={usage.limits.cpu} capacity={usage.capacity?.cpu} format={fmtCpu} points={trend('cpu')} />
          <UsageSummary label={namespace ? `Memory · ${namespace}` : nodes ? 'Cluster memory' : 'Memory'} used={usage.used.memory} requested={usage.requested.memory} limits={usage.limits.memory} capacity={usage.capacity?.memory} format={fmtMem} points={trend('memory')} />
        </div>
      ) : usage?.error ? (
        <ErrorBox error={{ message: `CPU and memory usage can't be shown. ${plain(usage.error)}` }} />
      ) : null}

      <div className="panels">
        {usage?.available && <TopPods title="Top pods by CPU" pods={usage.topCpu} usageKey="cpu" namespace={namespace} actions={actions} command={kubectl(context, 'top', 'pods', nsFlag(namespace), '--sort-by=cpu')} />}
        {usage?.available && <TopPods title="Top pods by memory" pods={usage.topMemory} usageKey="memory" namespace={namespace} actions={actions} command={kubectl(context, 'top', 'pods', nsFlag(namespace), '--sort-by=memory')} />}
        {pods && <section className="card panel">
          <div className="panel-head"><h3>Pod status</h3><span className="count-pill">{pods.total}</span></div>
          <div className="panel-body">
            <StackedBar groups={POD_GROUPS.map((g) => ({ ...g, count: pods.tones[g.tone] }))} />
            <div className="legend">
              {POD_GROUPS.map((g) => (
                <span key={g.tone} className="legend-item">
                  <i className={`legend-swatch tone-${g.tone}`} />
                  {g.label} <b>{pods.tones[g.tone]}</b>
                </span>
              ))}
            </div>
          </div>
          <KubectlHint command={kubectl(context, 'get', 'pods', nsFlag(namespace), "--field-selector=status.phase!=Running")} />
        </section>}

        {degraded && <section className="card panel">
          <div className="panel-head"><h3>Workloads not fully ready</h3>{degraded.total > 0 && <span className="count-pill">{degraded.total}</span>}</div>
          {degraded.total === 0 ? (
            <div className="all-good"><CircleCheck size={16} /> All {degraded.of} workloads have every replica ready</div>
          ) : (
            <table className="table compact">
              <thead><tr><th style={{ width: '42%' }}>Name</th><th>Kind</th><th style={{ width: 80 }}>Ready</th>{!namespace && <th>Namespace</th>}</tr></thead>
              <tbody>
                {degraded.items.map((w) => (
                  <tr key={w.uid} data-row onClick={() => actions.select(w.kind, w.namespace, w.name)}>
                    <td className="name">{w.name}</td>
                    <td>{KINDS[w.kind].kind}</td>
                    <td className="num"><Status tone={w.ready === 0 ? 'critical' : 'warning'} value={`${w.ready}/${w.want}`} /></td>
                    {!namespace && <td>{w.namespace}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>}

        {pods && <section className="card panel">
          <div className="panel-head"><h3>Pods needing attention</h3>{attention.total > 0 && <span className="count-pill">{attention.total}</span>}</div>
          {attention.total === 0 ? (
            <div className="all-good"><CircleCheck size={16} /> No failing, pending or frequently restarting pods</div>
          ) : (
            <table className="table compact">
              <thead><tr><th style={{ width: '46%' }}>Name</th><th>Status</th><th style={{ width: 80 }}>Restarts</th><th style={{ width: 64 }}>Age</th></tr></thead>
              <tbody>
                {attention.items.map((p) => (
                  <tr key={p.uid} data-row onClick={() => actions.select('pods', p.namespace, p.name)}>
                    <td className="name" title={`${p.namespace}/${p.name}`}>{p.name}</td>
                    <td><Status value={p.status} /></td>
                    <td className="num">{p.restarts}</td>
                    <td className="num"><Age ts={p.created} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>}

        {warnings && <section className="card panel">
          <div className="panel-head"><h3>Recent warnings</h3>{warnings.total > 0 && <span className="count-pill">{warnings.total}</span>}</div>
          {warnings.total === 0 ? (
            <div className="all-good"><CircleCheck size={16} /> No warning events in the last hour</div>
          ) : (
            <table className="table compact">
              <thead><tr><th style={{ width: '24%' }}>Reason</th><th style={{ width: '30%' }}>Object</th><th>Message</th><th style={{ width: 64 }}>Seen</th></tr></thead>
              <tbody>
                {warnings.items.map((e) => (
                  <tr key={e.uid} data-row onClick={() => actions.select('events', e.namespace, e.name)}>
                    <td><span className="status"><TriangleAlert size={13} style={{ color: 'var(--warning)' }} />{e.reason}</span></td>
                    <td title={`${e.object.kind}/${e.object.name}`}>{e.object.name}</td>
                    <td className="muted" title={e.message}>{e.message}</td>
                    <td className="num"><Age ts={e.time} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>}
      </div>
    </>
  );
}

function TopPods({ title, pods, usageKey, namespace, actions, command }) {
  const format = usageKey === 'cpu' ? fmtCpu : fmtMem;
  return (
    <section className="card panel">
      <div className="panel-head"><h3>{title}</h3></div>
      <table className="table compact">
        <thead><tr><th style={{ width: '50%' }}>Pod</th>{!namespace && <th>Namespace</th>}<th style={{ width: 170 }}>{usageKey === 'cpu' ? 'CPU' : 'Memory'} (% of limit)</th></tr></thead>
        <tbody>
          {pods.map((p) => (
            <tr key={p.uid} data-row onClick={() => actions.select('pods', p.namespace, p.name)}>
              <td className="name" title={p.name}>{p.name}</td>
              {!namespace && <td>{p.namespace}</td>}
              <td><UsageMeter used={p.used} req={p.requested} lim={p.limit} format={format} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <KubectlHint command={command} />
    </section>
  );
}

function Tile({ kind, value, of, sub, onKind }) {
  const Icon = KIND_ICONS[kind];
  return (
    <button className="card tile" onClick={() => onKind(kind)}>
      <div className="tile-label"><Icon size={14} /> {KINDS[kind].label}</div>
      <div className="tile-value">
        {value}
        {of !== undefined && <span className="of"> / {of}</span>}
      </div>
      <div className="tile-sub">{sub}</div>
    </button>
  );
}

// Proportional bar of pod states with a per-segment hover tooltip.
function StackedBar({ groups }) {
  const [hover, setHover] = useState(null);
  const total = groups.reduce((s, g) => s + g.count, 0);
  if (total === 0) return <div className="muted small">No pods</div>;
  let offset = 0;
  return (
    <div className="stack" onMouseLeave={() => setHover(null)}>
      {groups.filter((g) => g.count > 0).map((g) => {
        const pct = (g.count / total) * 100;
        const center = offset + pct / 2;
        offset += pct;
        return <div key={g.tone} className={`stack-seg tone-${g.tone}`} style={{ flexGrow: g.count }} onMouseEnter={() => setHover({ ...g, center, pct })} />;
      })}
      {hover && (
        <div className="tooltip" style={{ left: `${hover.center}%` }}>
          {hover.label}: <b>{hover.count}</b> ({Math.round(hover.pct)}%)
        </div>
      )}
    </div>
  );
}
