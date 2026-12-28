import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDropdown } from '../hooks.js';
import { Check, ChevronDown, Search } from 'lucide-react';

const SEARCH_FROM = 9; // shorter lists are quicker to scan than to search
const MAX_HEIGHT = 340;
const MIN_WIDTH = 180;
const GAP = 4;
const EDGE = 8;

// Dropdown in the app's own style. `options` are [{ value, label, hint, disabled }]; `label` names it for screen readers.
export default function Select({ label, value, options, onChange, icon: Icon, className = '' }) {
  const [place, setPlace] = useState(null); // where the menu goes, and whether it opens upward
  const menu = useDropdown();
  const button = useRef(null);
  const current = options.find((o) => o.value === value);

  const toggle = () => {
    if (menu.isOpen) return menu.close();
    const r = button.current.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - GAP - EDGE;
    const above = r.top - GAP - EDGE;
    const up = below < Math.min(MAX_HEIGHT, 220) && above > below;
    const width = Math.max(r.width, MIN_WIDTH);
    setPlace({
      up,
      style: {
        left: Math.max(EDGE, Math.min(r.left, window.innerWidth - width - EDGE)),
        width,
        maxHeight: Math.min(MAX_HEIGHT, up ? above : below),
        ...(up ? { bottom: window.innerHeight - r.top + GAP } : { top: r.bottom + GAP }),
      },
    });
    menu.open();
  };
  const close = (refocus) => {
    menu.close();
    if (refocus) button.current.focus();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`select ${className}`}
        aria-haspopup="listbox"
        aria-expanded={menu.isOpen}
        aria-label={`${label}: ${current?.label}`}
        onClick={toggle}
        onKeyDown={(e) => {
          if (menu.isOpen || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
          e.preventDefault();
          toggle();
        }}
      >
        {Icon && <Icon size={14} />}
        <span className="select-value">{current?.label}</span>
        <ChevronDown size={14} className="select-chevron" />
      </button>
      {menu.shown && createPortal(<Menu key={menu.id} closing={menu.closing} label={label} value={value} options={options} place={place} button={button} onClose={close} onChange={onChange} />, document.body)}
    </>
  );
}

function Menu({ label, value, options, place, closing, button, onClose, onChange }) {
  const id = useId();
  const menu = useRef(null);
  const list = useRef(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => o.value === value)));
  const searchable = options.length >= SEARCH_FROM;
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = options.filter((o) => terms.every((t) => `${o.label} ${o.hint || ''}`.toLowerCase().includes(t)));

  useEffect(() => {
    if (!searchable) list.current.focus();
    const outside = (e) => {
      if (!menu.current.contains(e.target) && !button.current.contains(e.target)) onClose(false);
    };
    const gone = () => onClose(false);
    // The menu does not follow its button, so close it when the page underneath moves.
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', outside, true);
    window.addEventListener('resize', gone);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', gone);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    list.current.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, query]);

  const choose = (option) => {
    if (!option || option.disabled) return;
    onClose(true);
    if (option.value !== value) onChange(option.value);
  };
  const onKeyDown = (e) => {
    const last = shown.length - 1;
    const moves = { ArrowDown: Math.min(active + 1, last), ArrowUp: Math.max(active - 1, 0), ...(!searchable && { Home: 0, End: last }) };
    if (e.key in moves) setActive(moves[e.key]);
    else if (e.key === 'Enter' || (e.key === ' ' && !searchable)) choose(shown[active]);
    else if (e.key === 'Escape' || e.key === 'Tab') onClose(true);
    else return;
    e.preventDefault();
    e.stopPropagation(); // Escape must not also close the panel behind
  };
  const focusProps = { 'aria-controls': `${id}-list`, 'aria-activedescendant': shown[active] ? `${id}-${active}` : undefined };

  return (
    <div ref={menu} className={`menu ${place.up ? 'up' : ''} ${closing ? 'closing' : ''}`} style={place.style} onKeyDown={onKeyDown}>
      {searchable && (
        <div className="menu-search">
          <Search size={14} />
          <input autoFocus role="combobox" aria-expanded="true" aria-label={`Search ${label.toLowerCase()}`} placeholder="Search…" value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }} {...focusProps} />
        </div>
      )}
      <div ref={list} id={`${id}-list`} className="menu-list" role="listbox" aria-label={label} tabIndex={-1} {...(!searchable && focusProps)}>
        {shown.map((o, i) => (
          <div key={o.value} id={`${id}-${i}`} role="option" aria-selected={o.value === value} aria-disabled={o.disabled} className={`menu-item ${i === active ? 'active' : ''}`} onMouseMove={() => setActive(i)} onClick={() => choose(o)}>
            <span className="menu-label" title={o.label}>{o.label}</span>
            {o.hint && <span className="menu-hint">{o.hint}</span>}
            <Check size={14} className="menu-check" />
          </div>
        ))}
      </div>
      {shown.length === 0 && <div className="menu-empty">No matches</div>}
    </div>
  );
}
