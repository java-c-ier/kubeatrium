import { useRef, useState } from 'react';
import { GripVertical, Pencil } from 'lucide-react';
import { api } from '../api.js';
import { Status } from '../columns.jsx';
import { usePoll } from '../hooks.js';
import { useSortableRows } from '../sortable.js';
import { toast } from '../toast.jsx';
import { colorFor, contextInitials, isRenamed, namesBesideFile, shortContext } from '../util.js';
import { useSubmit } from './Auth.jsx';
import ConfigFiles from './ConfigFiles.jsx';
import { Modal } from './Dialogs.jsx';
import ErrorBox from './ErrorBox.jsx';
import Field from './Field.jsx';

// Admin panel tab: every cluster found in the kubeconfig files, whether KubeAtrium offers it, and the uploaded files.
export default function Clusters({ confirm, onHide, onRenamed, onOrdered, onConfigsChanged }) {
  const [renaming, setRenaming] = useState(null);
  const { data, error, refresh } = usePoll(() => api('/clusters'), [], { interval: 60000 });
  const skipped = usePoll(() => api('/configs/problems'), [], { interval: 60000 });
  const [order, setOrder] = useState(null); // ids as just rearranged, until the server's list has caught up
  const saving = useRef(Promise.resolve()); // one at a time, so the last order is the one that stays
  const saves = useRef(0);
  const ids = order || (data || []).map((c) => c.name);
  const clusters = ids.flatMap((id) => (data || []).filter((c) => c.name === id));

  const sortable = useSortableRows((from, to) => {
    const next = ids.toSpliced(from, 1).toSpliced(to, 0, ids[from]);
    const mine = ++saves.current;
    setOrder(next);
    onOrdered(next);
    saving.current = saving.current.then(async () => {
      try {
        await api('/clusters/order', { method: 'PUT', body: { order: next } });
      } catch (err) {
        toast(err.message, 'error');
        onOrdered(null);
      }
      if (mine !== saves.current) return;
      await refresh();
      if (mine === saves.current) setOrder(null);
    });
  });
  const onGripKey = (e, id) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!by) return;
    e.preventDefault();
    sortable.move(ids.indexOf(id), ids.indexOf(id) + by);
  };
  return (
    <section className="page clusters">
      <p className="muted page-note">Drag clusters to change their order for everyone, here and in the left bar. Hidden clusters are blocked for everyone, including administrators. The clusters and your kubeconfig files are not changed.</p>
      <ErrorBox error={error} />
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Cluster</th><th>Server</th><th>File</th><th>In KubeAtrium</th><th className="actions-col" /></tr></thead>
          <tbody ref={sortable.body} onPointerDown={sortable.onPointerDown}>
            {clusters.map((c) => ({ ...c, ...namesBesideFile(c.name, c.file) })).map((c) => (
              <tr key={c.name} className={c.hidden ? 'inactive' : ''}>
                <td title={c.original}>
                  <span className="user-cell">
                    <span className="grip" role="button" tabIndex={0} title="Drag to rearrange, or use the up and down arrow keys" aria-label={`Move ${c.title}`} onKeyDown={(e) => onGripKey(e, c.name)}><GripVertical size={16} /></span>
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
          {!!skipped.data?.length && (
            <tbody className="skipped">
              {skipped.data.map((f) => (
                <tr key={f.path} title={f.problem}>
                  <td colSpan={2} className="muted">Clusters in this file are not shown until it is fixed</td>
                  <td>{f.file}</td>
                  <td colSpan={2}><Status tone="critical" value="Skipped" /></td>
                </tr>
              ))}
            </tbody>
          )}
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
      <p className="muted">Changes the name shown in KubeAtrium, for everyone. Your kubeconfig file, access rules and kubectl commands keep the original.</p>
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
