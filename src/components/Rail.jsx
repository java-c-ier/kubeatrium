import { LayoutGrid, ScrollText, Search } from 'lucide-react';
import { FIRST_CLUSTER } from '../hooks.js';
import { APP_TITLE } from '../title.js';
import { colorFor, contextInitials, shortContext } from '../util.js';

// Lens-style hotbar: one tile per kubeconfig context.
export default function Rail({ contexts, active, home, onSelect, onHome, user, page, onPage, onPalette }) {
  return (
    <nav className="rail">
      {/* A real link, so the browser opens a new tab for a Cmd, Ctrl or middle click. */}
      <a
        className="brand-mark"
        href={FIRST_CLUSTER}
        title={APP_TITLE}
        aria-label={`${APP_TITLE}: open the first cluster`}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          if (contexts.length) onSelect(contexts[0].name);
        }}
      />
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
