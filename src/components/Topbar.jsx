import { ChevronRight, Folder, Moon, ShieldCheck, Sun } from 'lucide-react';
import { ADMIN_TABS } from './AdminPanel.jsx';
import Select from './Select.jsx';

// The last crumb is the page's title, and `icon` belongs to it. `onAdmin` is only given to administrators.
export default function Topbar({ icon: Icon, crumbs, theme, page, onAdmin, profile, children }) {
  const other = theme.resolved === 'dark' ? 'light' : 'dark';
  return (
    <header className="topbar">
      <nav className="crumbs">
        {crumbs.map((c, i) => (
          <span key={c} className="crumbs">
            {i > 0 && <ChevronRight size={14} />}
            {i === crumbs.length - 1 ? <h1><Icon size={17} />{c}</h1> : c}
          </span>
        ))}
      </nav>
      <span className="spacer" />
      {children}
      <button className="rail-btn topbar-btn" title={`Switch to ${other} theme`} aria-label={`Switch to ${other} theme`} onClick={theme.toggle}>
        {other === 'light' ? <Sun size={17} /> : <Moon size={17} />}
      </button>
      {onAdmin && (
        <button className={`rail-btn topbar-btn ${ADMIN_TABS.includes(page) ? 'active' : ''}`} title="Admin panel" aria-label="Admin panel" onClick={onAdmin}>
          <ShieldCheck size={17} />
        </button>
      )}
      {profile}
    </header>
  );
}

export function NamespacePicker({ value, namespaces, onChange }) {
  // Without permission to list namespaces, fall back to typing one.
  if (namespaces.error && !namespaces.data) {
    return (
      <div className="ns-picker">
        <Folder size={14} />
        <input placeholder="namespace (empty = all)" defaultValue={value} onKeyDown={(e) => e.key === 'Enter' && onChange(e.target.value.trim())} />
      </div>
    );
  }
  const list = namespaces.data || [];
  const names = value && !list.includes(value) ? [value, ...list] : list;
  const options = [{ value: '', label: 'All namespaces' }, ...names.map((n) => ({ value: n, label: n }))];
  return <Select label="Namespace" icon={Folder} className="ns-select" value={value} options={options} onChange={onChange} />;
}
