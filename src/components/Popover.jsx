import { useEffect, useRef } from 'react';
import { useDropdown } from '../hooks.js';

// A button that opens a small menu below it. `children` is a function given `close`.
export default function Popover({ label, trigger, buttonClass, children }) {
  const menu = useDropdown();
  const root = useRef(null);
  const button = useRef(null);
  useEffect(() => {
    if (!menu.isOpen) return undefined;
    const outside = (e) => !root.current.contains(e.target) && menu.close();
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu.isOpen]);

  const onKeyDown = (e) => {
    if (e.key !== 'Escape' || !menu.isOpen) return;
    e.stopPropagation(); // must not also close the panel behind
    menu.close();
    button.current.focus();
  };
  return (
    <div ref={root} className="popover" onKeyDown={onKeyDown}>
      <button ref={button} className={buttonClass} aria-expanded={menu.isOpen} aria-label={label} title={label} onClick={menu.isOpen ? menu.close : menu.open}>{trigger}</button>
      {menu.shown && <div className={`popover-menu ${menu.closing ? 'closing' : ''}`}>{children(menu.close)}</div>}
    </div>
  );
}
