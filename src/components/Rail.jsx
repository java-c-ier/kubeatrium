import { LayoutGrid, ScrollText, Search } from 'lucide-react';
import { colorFor, contextInitials, shortContext } from '../util.js';

// Lens-style hotbar: one tile per kubeconfig context.
export default function Rail({ contexts, active, home, onSelect, onHome, user, page, onPage, onPalette }) {
  return (
    <nav className="rail">
      <button className={`rail-btn ${home ? 'active' : ''}`} title="All clusters" onClick={onHome}>
        <LayoutGrid size={18} />
      </button>
      <div className="rail-sep" />
      <div className="rail-list">
        {contexts.map((c) => (
          <div key={c.name} className={`rail-item ${c.name === active ? 'active' : ''}`}>
            <button className="avatar" style={{ background: colorFor(c.name) }} title={shortContext(c.name)} onClick={() => onSelect(c.name)}>
              {contextInitials(c.name)}
            </button>
          </div>
        ))}
      </div>
      <button className="rail-btn" title="Search (⌘K)" aria-label="Search" onClick={onPalette}>
        <Search size={17} />
      </button>
      {user.admin && (
        <button className={`rail-btn ${page === 'audit' ? 'active' : ''}`} title="Audit log" aria-label="Audit log" onClick={() => onPage('audit')}>
          <ScrollText size={17} />
        </button>
      )}
    </nav>
  );
}
