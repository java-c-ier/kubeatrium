import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { store } from './util.js';

const POLL_MS = 10000;

// True around content that is mounted but not on screen, such as the cluster page behind an admin page.
export const PollingPaused = createContext(false);

// The last answer for each `remember` key, so a page visited before shows at once while it refreshes.
const REMEMBER_MS = 5 * 60 * 1000;
const REMEMBER_MAX = 40;
const remembered = new Map();
const recall = (key) => {
  const entry = key && remembered.get(key);
  return entry && Date.now() - entry.at < REMEMBER_MS ? { data: entry.data, error: null, loading: false } : { data: null, error: null, loading: true };
};
const keep = (key, data) => {
  if (!key) return;
  remembered.delete(key); // re-added last, so the first key is always the oldest
  remembered.set(key, { data, at: Date.now() });
  if (remembered.size > REMEMBER_MAX) remembered.delete(remembered.keys().next().value);
};
// Called when the user or their access changes.
export const forgetData = () => remembered.clear();

// Fetches immediately, then every `interval` while the tab is visible. Keeps the last good data on errors.
// Pausing stops every request but keeps the data; resuming fetches once straight away.
export function usePoll(fetcher, deps, { enabled = true, paused = false, interval = POLL_MS, remember } = {}) {
  const active = !useContext(PollingPaused) && !paused && enabled;
  const [state, setState] = useState(() => recall(remember));
  const rememberRef = useRef(remember);
  rememberRef.current = remember;
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const gen = generation.current;
    const key = rememberRef.current;
    try {
      const data = await fetcherRef.current();
      keep(key, data);
      if (gen === generation.current) setState({ data, error: null, loading: false });
    } catch (error) {
      const denied = error.status === 401 || error.status === 403; // what was allowed before must not stay on screen
      if (denied) remembered.delete(key);
      if (gen === generation.current) setState((s) => ({ data: denied ? null : s.data, error, loading: false }));
    }
  }, []);

  useEffect(() => {
    generation.current++;
    setState(recall(rememberRef.current));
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
  history.replaceState(null, '', location.pathname);
  store('context', null);
  forgetData();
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

const WINDOW_FROM = 200; // shorter tables are drawn whole
const WINDOW_STEP = 10;
const WINDOW_MARGIN = 15;

// For long tables: which rows are on screen, so only those are drawn. `body` goes on the <tbody>, and drawn rows need `data-row`.
export function useRowWindow(count) {
  const body = useRef(null);
  const active = count > WINDOW_FROM;
  const [view, setView] = useState({ start: 0, size: 60, height: 40 });
  useLayoutEffect(() => {
    if (!active) return undefined;
    const scroller = body.current.closest('.table-wrap');
    const update = () => {
      const height = body.current.querySelector('tr[data-row]')?.getBoundingClientRect().height || 40;
      const size = Math.ceil(scroller.clientHeight / height) + 2 * WINDOW_MARGIN + WINDOW_STEP;
      const start = Math.max(0, Math.floor((scroller.scrollTop / height - WINDOW_MARGIN) / WINDOW_STEP) * WINDOW_STEP);
      setView((v) => (v.start === start && v.size === size && v.height === height ? v : { start, size, height }));
    };
    update();
    const onScroll = () => flushSync(update); // drawn before the browser paints, so fast scrolling never shows a gap
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const resized = new ResizeObserver(update);
    resized.observe(scroller);
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      resized.disconnect();
    };
  }, [active, count]);
  if (!active) return { body, active, start: 0, end: count, above: 0, below: 0 };
  const start = Math.min(view.start, Math.max(0, count - view.size));
  const end = Math.min(count, start + view.size);
  return { body, active, start, end, above: start * view.height, below: (count - end) * view.height };
}
