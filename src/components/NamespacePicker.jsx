import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, X } from 'lucide-react';
import { api } from '../api.js';
import { useDropdown } from '../hooks.js';

const MAX_HEIGHT = 340;
const GAP = 4;
const EDGE = 8;

// A text box that suggests the cluster's namespaces. The list stays open while several are picked,
// and names it does not know can still be typed, since the cluster may be unreachable.
export default function NamespacePicker({ context, value, onChange }) {
  const id = useId();
  const input = useRef(null);
  const list = useRef(null);
  const menu = useDropdown();
  const [place, setPlace] = useState(null);
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const [known, setKnown] = useState([]);
  useEffect(() => {
    let cancelled = false;
    setKnown([]);
    if (context !== '*') api('/namespaces', { query: { context } }).then((names) => !cancelled && setKnown(names), () => {});
    return () => {
      cancelled = true;
    };
  }, [context]);

  // Names that start with the typed letters come first, then those that contain them.
  const typed = text.trim().toLowerCase();
  const matches = known.filter((n) => n.includes(typed)).sort((a, b) => b.startsWith(typed) - a.startsWith(typed));
  const isNew = typed && !matches.length && !value.includes(typed);
  const options = [...matches.map((name) => ({ name })), ...(isNew ? [{ name: typed, isNew }] : [])];
  const visible = menu.shown && options.length > 0;

  const open = () => {
    if (menu.isOpen) return;
    const r = input.current.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - GAP - EDGE;
    const above = r.top - GAP - EDGE;
    const up = below < 220 && above > below;
    setPlace({ up, style: { left: r.left, width: r.width, maxHeight: Math.min(MAX_HEIGHT, up ? above : below), ...(up ? { bottom: window.innerHeight - r.top + GAP } : { top: r.bottom + GAP }) } });
    menu.open();
  };
  const type = (next) => {
    setText(next);
    setActive(0);
    open();
  };
  const add = (raw) => {
    const names = raw.toLowerCase().split(/[\s,]+/).filter((n) => n && !value.includes(n));
    if (names.length) onChange([...value, ...new Set(names)]);
    setText('');
  };
  const toggle = ({ name }) => {
    if (value.includes(name)) onChange(value.filter((v) => v !== name));
    else add(name);
    if (typed) {
      setText('');
      setActive(Math.max(0, known.indexOf(name)));
    }
  };

  // The list does not follow the box, so close it when the page underneath moves.
  useEffect(() => {
    if (!menu.isOpen) return undefined;
    const moved = (e) => {
      if (e.type === 'resize' || (e.target !== input.current && !list.current?.contains(e.target))) menu.close();
    };
    window.addEventListener('scroll', moved, true);
    window.addEventListener('resize', moved);
    return () => {
      window.removeEventListener('scroll', moved, true);
      window.removeEventListener('resize', moved);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu.isOpen]);
  useLayoutEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, text]);

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (menu.isOpen) setActive(Math.max(0, Math.min(options.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1))));
      else open();
    } else if (e.key === 'Enter' || e.key === ',') {
      if (e.key === ',' || /[\s,]/.test(typed)) add(text); // several names at once, for example pasted
      else if (menu.isOpen && options[active]) toggle(options[active]);
    } else if (e.key === 'Escape' && menu.isOpen) {
      e.stopPropagation();
      menu.close();
    } else return;
    e.preventDefault(); // Enter must not submit the whole form
  };

  return (
    <div className="ns-input">
      <input
        ref={input}
        role="combobox"
        aria-label="Add namespaces"
        aria-expanded={visible && menu.isOpen}
        aria-controls={`${id}-list`}
        aria-activedescendant={visible && options[active] ? `${id}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={known.length ? 'Search namespaces' : 'Type a name, then Enter'}
        value={text}
        onChange={(e) => type(e.target.value)}
        onFocus={open}
        onClick={open}
        onKeyDown={onKeyDown}
        onBlur={() => {
          menu.close();
          // Half-typed text is only a search when there are suggestions; otherwise it is the name.
          if (known.length && !known.includes(typed)) setText('');
          else add(text);
        }}
      />
      {value.map((n) => (
        <span key={n} className="chip">{n}<button type="button" aria-label={`Remove ${n}`} onClick={() => onChange(value.filter((v) => v !== n))}><X size={12} /></button></span>
      ))}
      {visible && createPortal(
        // Keeping focus in the text box is what keeps the list open.
        <div className={`menu ${place.up ? 'up' : ''} ${menu.closing ? 'closing' : ''}`} style={place.style} onMouseDown={(e) => e.preventDefault()}>
          <div ref={list} id={`${id}-list`} className="menu-list" role="listbox" aria-multiselectable="true" aria-label="Namespaces">
            {options.map((o, i) => (
              <div key={o.name} id={`${id}-${i}`} role="option" aria-selected={value.includes(o.name)} className={`menu-item ${i === active ? 'active' : ''}`} onMouseMove={() => setActive(i)} onClick={() => toggle(o)}>
                <span className="menu-label" title={o.name}>{o.isNew ? `Add "${o.name}"` : o.name}</span>
                {o.isNew && known.length > 0 && <span className="menu-hint">not found in this cluster</span>}
                <Check size={14} className="menu-check" />
              </div>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
