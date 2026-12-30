import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { api } from '../api.js';
import { usePoll } from '../hooks.js';
import { toast } from '../toast.jsx';
import { colorFor, contextInitials, isRenamed, namesBesideFile, shortContext } from '../util.js';
import { useSubmit } from './Auth.jsx';
import ConfigFiles from './ConfigFiles.jsx';
import { Modal } from './Dialogs.jsx';
import ErrorBox from './ErrorBox.jsx';
import Field from './Field.jsx';

// Admin panel tab: every cluster found in the kubeconfig files, whether kubeglass offers it, and the uploaded files.
export default function Clusters({ confirm, onHide, onRenamed, onConfigsChanged }) {
  const [renaming, setRenaming] = useState(null);
  const { data, error, refresh } = usePoll(() => api('/clusters'), [], { interval: 60000 });
  return (
    <section className="page clusters">
      <p className="muted page-note">Hidden clusters are blocked for everyone, including administrators. The clusters and your kubeconfig files are not changed.</p>
      <ErrorBox error={error} />
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Cluster</th><th>Server</th><th>File</th><th>In kubeglass</th><th className="actions-col" /></tr></thead>
          <tbody>
            {(data || []).map((c) => ({ ...c, ...namesBesideFile(c.name, c.file) })).map((c) => (
              <tr key={c.name} className={c.hidden ? 'inactive' : ''}>
                <td title={c.original}>
                  <span className="user-cell">
                    <span className="avatar" style={{ background: colorFor(c.name) }}>{contextInitials(c.name)}</span>
                    <span className="user-text">
                      <span className="user-name">{c.title}</span>
                      {c.original !== c.title && <span className="muted small">{c.original}</span>}
                    </span>
                  </span>
                </td>
                <td className="mono" title={c.server}>{c.server}</td>
                <td>{c.file}{c.uploaded && <span className="muted"> (uploaded)</span>}</td>
                <td>
                  <span className="user-status">
                    <button role="switch" aria-checked={!c.hidden} aria-label={`Show ${shortContext(c.name)}`} className="switch" onClick={async () => { await onHide(c.name, !c.hidden); refresh(); }} />
                    {c.hidden ? 'Hidden' : 'Shown'}
                  </span>
                </td>
                <td className="actions-col"><button className="btn-ghost" title="Rename" aria-label={`Rename ${shortContext(c.name)}`} onClick={() => setRenaming(c.name)}><Pencil size={15} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data && !error && <div className="muted pad">Loading…</div>}
        {data?.length === 0 && <div className="empty">No clusters found. Upload a config file below.</div>}
        <ConfigFiles confirm={confirm} onChanged={() => { refresh(); onConfigsChanged(); }} />
      </div>
      {renaming && <Rename id={renaming} onClose={() => setRenaming(null)} onRenamed={onRenamed} />}
    </section>
  );
}

function Rename({ id, onClose, onRenamed }) {
  const [name, setName] = useState(isRenamed(id) ? shortContext(id) : '');
  const { busy, submit } = useSubmit(
    () => api('/clusters', { method: 'PUT', body: { context: id, name } }),
    () => {
      toast(name.trim() ? `Cluster renamed to ${name.trim()}` : 'Original name restored');
      onRenamed();
      onClose();
    },
  );
  return (
    <Modal title="Rename cluster" onClose={onClose}>
      <p className="muted">Changes the name shown in kubeglass, for everyone. Your kubeconfig file, access rules and kubectl commands keep the original.</p>
      <form onSubmit={submit}>
        <Field label="Name (leave empty for the original)" autoFocus autoComplete="off" maxLength={60} placeholder={id} value={name} onChange={(e) => setName(e.target.value)} />
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>Save name</button>
        </div>
      </form>
    </Modal>
  );
}
