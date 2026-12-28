import { useEffect, useState } from 'react';
import { storage, store } from './util.js';

const media = window.matchMedia('(prefers-color-scheme: dark)');

const resolve = (mode) => (mode === 'system' ? (media.matches ? 'dark' : 'light') : mode);

// Theme preference ('system' | 'light' | 'dark'), applied as <html data-theme="light|dark">.
export function useTheme() {
  const [mode, setMode] = useState(() => storage('theme', 'system'));
  const [resolved, setResolved] = useState(() => resolve(mode));

  useEffect(() => {
    document.documentElement.dataset.theme = resolved;
  }, [resolved]);
  useEffect(() => {
    const follow = () => setResolved(resolve(mode));
    follow();
    media.addEventListener('change', follow);
    return () => media.removeEventListener('change', follow);
  }, [mode]);

  // Every click switches the visible theme. Landing on the OS's own theme goes back to following the OS.
  const toggle = () => {
    const wanted = resolved === 'dark' ? 'light' : 'dark';
    const next = resolve('system') === wanted ? 'system' : wanted;
    setMode(next);
    setResolved(wanted); // the mode may already be `next` when the OS theme has just changed
    store('theme', next);
  };
  return { resolved, toggle };
}
