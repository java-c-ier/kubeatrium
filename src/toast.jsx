import { useEffect, useState } from 'react';
import { CircleAlert, CircleCheck } from 'lucide-react';

const SHOW_MS = { ok: 5000, error: 8000 };

// Reports the outcome of something the user did. Callable from anywhere, also before sign-in.
export function toast(text, type = 'ok') {
  window.dispatchEvent(new CustomEvent('kubeglass:toast', { detail: { text, type } }));
}

export async function copyText(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
    return true;
  } catch {
    toast(`Could not copy the ${what.toLowerCase()}. The browser blocked access to the clipboard.`, 'error');
    return false;
  }
}

export function Toasts() {
  const [toasts, setToasts] = useState([]);
  useEffect(() => {
    const onToast = ({ detail }) => {
      const id = Math.random();
      setToasts((t) => [...t, { id, ...detail }]);
      setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), SHOW_MS[detail.type]);
    };
    window.addEventListener('kubeglass:toast', onToast);
    return () => window.removeEventListener('kubeglass:toast', onToast);
  }, []);
  return (
    <div className="toasts" role="status">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.type}`}>
          {t.type === 'error' ? <CircleAlert size={16} /> : <CircleCheck size={16} />}
          {t.text}
        </div>
      ))}
    </div>
  );
}
