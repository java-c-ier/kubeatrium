import { useState } from 'react';
import { ShieldAlert, TriangleAlert } from 'lucide-react';
import Field from './Field.jsx';
import KubectlHint from './KubectlHint.jsx';

export function Modal({ title, danger, wide, children, onClose }) {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${danger ? 'danger' : ''} ${wide ? 'wide' : ''}`} onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation(); // must not also close the panel behind
        onClose();
      }}>
        <h3>{danger && <TriangleAlert size={17} />}{title}</h3>
        {children}
      </div>
    </div>
  );
}

// On production contexts the user must type the resource name to confirm.
export function ConfirmDialog({ title, message, details, command, prod, confirmWord, actionLabel = 'Confirm', danger, onResult }) {
  const [typed, setTyped] = useState('');
  const needsTyping = prod && confirmWord;
  const ok = !needsTyping || typed === confirmWord;
  return (
    <Modal title={title} danger={danger} wide={!!details} onClose={() => onResult(false)}>
      {prod && <div className="prod-warning"><ShieldAlert size={15} /> Production cluster. Double-check before you continue.</div>}
      <p>{message}</p>
      {details}
      {command && <KubectlHint command={command} />}
      {needsTyping && (
        <Field label={<>Type <b>{confirmWord}</b> to confirm</>} autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ok && onResult(true)} />
      )}
      <div className="modal-actions">
        <button className="btn" onClick={() => onResult(false)}>Cancel</button>
        <button className={`btn ${danger ? 'btn-danger-solid' : 'btn-primary'}`} disabled={!ok} autoFocus={!needsTyping} onClick={() => onResult(true)}>
          {actionLabel}
        </button>
      </div>
    </Modal>
  );
}

export function PromptDialog({ title, label, initial, type = 'text', prod, commandFor, actionLabel = 'OK', onResult }) {
  const [value, setValue] = useState(String(initial ?? ''));
  const ok = type !== 'number' || /^\d+$/.test(value); // Number('') is 0, so an empty box must not go through
  const submit = () => ok && onResult(value);
  return (
    <Modal title={title} onClose={() => onResult(null)}>
      {prod && <div className="prod-warning"><ShieldAlert size={15} /> Production cluster. Double-check before you continue.</div>}
      <Field label={label} autoFocus type={type} min={type === 'number' ? 0 : undefined} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
      {commandFor && <KubectlHint command={commandFor(value)} />}
      <div className="modal-actions">
        <button className="btn" onClick={() => onResult(null)}>Cancel</button>
        <button className="btn btn-primary" disabled={!ok} onClick={submit}>{actionLabel}</button>
      </div>
    </Modal>
  );
}
