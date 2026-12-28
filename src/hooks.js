import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { store } from './util.js';

const POLL_MS = 10000;

// True around content that is mounted but not on screen, such as the cluster page behind an admin page.
export const PollingPaused = createContext(false);

// Fetches immediately, then every `interval` while the tab is visible. Keeps the last good data on errors.
// Pausing stops every request but keeps the data; resuming fetches once straight away.
export function usePoll(fetcher, deps, { enabled = true, paused = false, interval = POLL_MS } = {}) {
  const active = !useContext(PollingPaused) && !paused && enabled;
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const gen = generation.current;
    try {
      const data = await fetcherRef.current();
      if (gen === generation.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (gen === generation.current) setState((s) => ({ ...s, error, loading: false }));
    }
  }, []);

  useEffect(() => {
    generation.current++;
    setState({ data: null, error: null, loading: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled]);

  useEffect(() => {
    if (!active) return undefined;
    refresh();
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, interval);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, active]);

  return { ...state, refresh };
}

// The page saved in the current history entry, so a reload stays put. Ignored when another user has signed in since.
export function savedPage(userId) {
  return history.state?.user === userId ? JSON.parse(history.state.page) : null;
}

// Called on sign-in, so the app opens at the first cluster and not where someone last left off.
export function forgetPage() {
  history.replaceState(null, '', '/');
  store('context', null);
}

// Adds a history entry whenever `page` changes (null: not decided yet), and calls `show(page)` when the browser goes back or
// forward. When that resolves to false, for unsaved changes, the current page stays.
export function usePageHistory(userId, page, show) {
  const showRef = useRef(show);
  showRef.current = show;
  const key = JSON.stringify(page);
  const keyRef = useRef(key);
  keyRef.current = key;

  useEffect(() => {
    if (key === 'null') return;
    if (history.state?.user === userId && history.state.page === key) return; // already there: reload, back or forward
    history[history.state?.user === userId ? 'pushState' : 'replaceState']({ user: userId, page: key }, '');
  }, [userId, key]);
  useEffect(() => {
    const onPop = async () => {
      const target = savedPage(userId);
      if (target && (await showRef.current(target)) === false) history.pushState({ user: userId, page: keyRef.current }, '');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [userId]);
}

const MENU_CLOSE_MS = 130; // matches the menu-out animation in styles.css

// Open state for a dropdown that stays rendered while it animates shut. `id` changes each time it opens.
export function useDropdown() {
  const [state, setState] = useState({ shown: false, closing: false, id: 0 });
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  const open = () => {
    clearTimeout(timer.current);
    setState((s) => ({ shown: true, closing: false, id: s.id + 1 }));
  };
  const close = () => {
    clearTimeout(timer.current);
    setState((s) => ({ ...s, closing: s.shown }));
    timer.current = setTimeout(() => setState((s) => ({ ...s, shown: false, closing: false })), MENU_CLOSE_MS);
  };
  return { ...state, isOpen: state.shown && !state.closing, open, close };
}
