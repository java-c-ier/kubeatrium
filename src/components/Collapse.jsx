import { useState } from 'react';

// Slides its content open and shut. Content is first rendered when opened, then kept so it can slide away.
export default function Collapse({ open, children }) {
  const [seen, setSeen] = useState(open);
  if (open && !seen) setSeen(true);
  return (
    <div className={`collapse ${open ? 'open' : ''}`} inert={!open}>
      <div>{(open || seen) && children}</div>
    </div>
  );
}
