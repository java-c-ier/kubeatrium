import { RefreshCw } from 'lucide-react';
import { colorFor, contextInitials, namesBesideFile } from '../util.js';
import KubectlHint from './KubectlHint.jsx';
import ErrorBox from './ErrorBox.jsx';

// onReload is only given to administrators.
export default function Welcome({ contexts, error, onConnect, onReload }) {
  return (
    <div className="welcome">
      <div className="welcome-inner">
        <div className="brand"><span className="brand-mark" /> kubeglass</div>
        <div className="welcome-header">
          <p className="muted" style={{ margin: 0 }}>Pick a cluster to connect.</p>
          {onReload && <button className="btn" onClick={onReload}><RefreshCw size={14} /> Reload kubeconfig</button>}
        </div>
        <KubectlHint command="kubectl config get-contexts" />
        <ErrorBox error={error} />
        {!contexts && !error && <div className="muted">Loading…</div>}
        <div className="cluster-grid">
          {(contexts || []).map((c) => ({ ...c, ...namesBesideFile(c.name, c.file) })).map((c) => (
            <button key={c.name} className="cluster-card" onClick={() => onConnect(c.name)}>
              <span className="avatar" style={{ background: colorFor(c.name), width: 40, height: 40, borderRadius: 10 }}>{contextInitials(c.name)}</span>
              <span className="cluster-card-body">
                <span className="cluster-card-title">
                  {c.title}
                  {c.current && <span className="badge">current</span>}
                </span>
                {c.original !== c.title && <span className="muted small" title={c.original}>{c.original}</span>}
                <span className="muted small mono" title={c.server}>{c.server}</span>
                {c.file && <span className="muted small">file: {c.file}{c.uploaded && ' (uploaded)'}</span>}
                {c.namespace && <span className="muted small">namespace: {c.namespace}</span>}
              </span>
            </button>
          ))}
        </div>
        {contexts?.length === 0 && <div className="muted">{onReload ? 'No clusters to show. Show a hidden one or upload a config file in the Admin panel, under Clusters.' : 'You have no access to any cluster yet. Ask an administrator.'}</div>}
      </div>
    </div>
  );
}
