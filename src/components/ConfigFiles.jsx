import { useRef, useState } from 'react';
import { FileCog, Trash2, Upload } from 'lucide-react';
import { api } from '../api.js';
import { forgetData, usePoll } from '../hooks.js';
import { formatTime } from '../time.js';
import { toast } from '../toast.jsx';
import { colorFor, contextInitials, countOf, namesBesideFile } from '../util.js';
import ErrorBox from './ErrorBox.jsx';

const MAX_BYTES = 1024 * 1024;

// The uploaded kubeconfig files and the clusters found in each. For administrators.
export default function ConfigFiles({ confirm, onChanged }) {
  const { data, error, refresh } = usePoll(() => api('/configs'), [], { interval: 60000 });
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const picker = useRef(null);

  const uploadOne = async (file) => {
    if (file.size > MAX_BYTES) throw new Error('This file is too large to be a kubeconfig');
    const send = async (replace) => api('/configs', { method: 'POST', body: { file: file.name, content: await file.text(), replace } });
    try {
      return await send(false);
    } catch (err) {
      if (err.status !== 409 || !/already uploaded/.test(err.message)) throw err;
      const ok = await confirm({
        title: `Replace ${file.name}?`,
        message: 'A file with this name is already uploaded. Clusters that are in both keep their access rules. Clusters missing from the new file are removed, along with their rules.',
        actionLabel: 'Replace file',
      });
      return ok ? send(true) : null;
    }
  };
  const upload = async (files) => {
    setBusy(true);
    for (const file of files) {
      try {
        const done = await uploadOne(file);
        if (done) toast(`${done.file} uploaded: ${countOf(done.clusters, 'cluster')}`);
      } catch (err) {
        toast(`${file.name}: ${err.message}`, 'error');
      }
    }
    setBusy(false);
    changed();
  };
  const changed = () => {
    forgetData();
    refresh();
    onChanged();
  };
  const remove = async (f) => {
    if (!(await confirm({
      title: `Remove ${f.file}?`,
      message: `${countOf(f.clusters.length, 'cluster')} will disappear from KubeAtrium for everyone, along with their access rules. Open shells, logs and port forwards to them end. The clusters themselves are not changed.`,
      actionLabel: 'Remove file',
      danger: true,
    }))) return;
    try {
      await api(`/configs/${encodeURIComponent(f.file)}`, { method: 'DELETE' });
      toast(`${f.file} removed`);
    } catch (err) {
      toast(err.message, 'error');
    }
    changed();
  };

  return (
    <section
      className={`config-files ${over ? 'over' : ''}`}
      aria-label="Uploaded config files"
      onDragOver={(e) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); setOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) upload([...e.dataTransfer.files]); }}
    >
      <header>
        <div>
          <h3>Uploaded config files</h3>
          <p className="muted small">KubeAtrium connects to every cluster in these files. Click the button or drop files here.</p>
        </div>
        <input ref={picker} type="file" multiple hidden onChange={(e) => { const files = [...e.target.files]; e.target.value = ''; upload(files); }} />
        <button className="btn btn-primary" disabled={busy} onClick={() => picker.current.click()}><Upload size={14} /> {busy ? 'Uploading…' : 'Upload config file'}</button>
      </header>
      <ErrorBox error={error} />
      {data?.length === 0 && <p className="muted config-none">No files uploaded yet.</p>}
      <ul>
        {(data || []).map((f) => (
          <li key={f.file}>
            <div className="config-file">
              <FileCog size={18} />
              <span className="config-name" title={f.file}>{f.file}</span>
              <span className="muted small config-by">{countOf(f.clusters.length, 'cluster')} · by {f.uploadedBy}, {formatTime(new Date(f.at).toISOString())}</span>
              <button className="btn-ghost" title="Remove" aria-label={`Remove ${f.file}`} onClick={() => remove(f)}><Trash2 size={15} /></button>
            </div>
            {f.clusters.map((c) => {
              const { title, original } = namesBesideFile(c.name, f.file);
              return (
                <div key={c.name} className="config-cluster">
                  <span className="avatar" style={{ background: colorFor(c.name) }}>{contextInitials(c.name)}</span>
                  <span className="config-title" title={original}>{title}</span>
                  <span className="muted small mono" title={c.server}>{c.server}</span>
                </div>
              );
            })}
          </li>
        ))}
      </ul>
    </section>
  );
}
