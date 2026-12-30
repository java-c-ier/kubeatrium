import { useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';

const START_PX = 4; // a click with a shaky hand is not a drag
const SETTLE_MS = 180; // as in .sorting in styles.css
const NOT_FROM = 'button, a, input, [role="switch"]';

// Lets the rows of a table be dragged into another order. The row under the mouse is moved directly, without React, so it keeps up;
// the others slide aside. `onSort(from, to)` is called once the row has settled in its new place, and must reorder the rows at once.
export function useSortableRows(onSort) {
  const body = useRef(null);
  const latest = useRef(onSort);
  latest.current = onSort;
  const stop = useRef(null); // ends the drag in progress
  const busy = useRef(false);
  useEffect(() => () => stop.current?.(), []);

  const rowsOf = () => [...body.current.children];
  // Shifts the rows between the old and the new place by the height of the moving one, and returns how far that one has to go.
  const makeRoom = (rows, sizes, from, to) => {
    let distance = 0;
    rows.forEach((row, i) => {
      if (i === from) return;
      const shift = i > from && i <= to ? -1 : i < from && i >= to ? 1 : 0;
      distance -= shift * sizes[i];
      row.style.transform = shift ? `translateY(${shift * sizes[from]}px)` : '';
    });
    return distance;
  };
  const settle = (rows, from, to, distance) => {
    rows[from].classList.add('settling');
    rows[from].style.transform = `translateY(${distance}px)`;
    setTimeout(() => {
      body.current?.classList.remove('sorting'); // before the transforms go, so nothing slides back
      rows.forEach((row) => {
        row.classList.remove('dragged', 'settling');
        row.style.transform = '';
      });
      busy.current = false;
      if (from !== to && body.current) flushSync(() => latest.current(from, to));
    }, SETTLE_MS);
  };

  const onPointerDown = (e) => {
    const row = e.target.closest('tr');
    if (busy.current || e.button !== 0 || !row || e.target.closest(NOT_FROM)) return;
    if (e.pointerType === 'touch' && !e.target.closest('.grip')) return; // the rest of the row still scrolls the page
    const rows = rowsOf();
    const from = rows.indexOf(row);
    const boxes = rows.map((r) => r.getBoundingClientRect());
    const sizes = boxes.map((b) => b.height);
    const [least, most] = [boxes[0].top - boxes[from].top, boxes.at(-1).bottom - boxes[from].bottom];
    const middle = boxes[from].top + sizes[from] / 2;
    const scroller = body.current.closest('.table-wrap');
    const scrolled = scroller.scrollTop;
    let y = e.clientY;
    let started = false;
    let to = from;

    const update = () => {
      const by = Math.min(most, Math.max(least, y - e.clientY + scroller.scrollTop - scrolled));
      row.style.transform = `translateY(${by}px)`;
      const next = from + boxes.reduce((n, b, i) => {
        const other = b.top + b.height / 2;
        return n + (i > from && middle + by > other - sizes[from] / 2 ? 1 : i < from && middle + by < other + sizes[from] / 2 ? -1 : 0);
      }, 0);
      if (next === to) return;
      to = next;
      makeRoom(rows, sizes, from, to);
    };
    const onMove = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      y = ev.clientY;
      if (!started) {
        if (Math.abs(y - e.clientY) < START_PX) return;
        started = true;
        busy.current = true;
        window.getSelection().removeAllRanges();
        body.current.classList.add('sorting');
        row.classList.add('dragged');
        document.documentElement.classList.add('is-sorting');
      }
      ev.preventDefault();
      update();
    };
    const end = (keep) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      scroller.removeEventListener('scroll', onScroll);
      document.documentElement.classList.remove('is-sorting');
      stop.current = null;
      if (!started || !body.current) return;
      if (!keep) to = from;
      settle(rows, from, to, makeRoom(rows, sizes, from, to));
    };
    const onUp = (ev) => ev.pointerId === e.pointerId && end(true);
    const onCancel = () => end(false);
    const onScroll = () => started && update();
    const onKey = (ev) => {
      if (ev.key !== 'Escape') return;
      ev.stopPropagation();
      end(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    scroller.addEventListener('scroll', onScroll);
    stop.current = onCancel;
  };

  // For the keyboard, with the same movement.
  const move = (from, to) => {
    const rows = rowsOf();
    if (busy.current || to < 0 || to >= rows.length) return;
    busy.current = true;
    body.current.classList.add('sorting');
    rows[from].classList.add('dragged');
    settle(rows, from, to, makeRoom(rows, rows.map((r) => r.offsetHeight), from, to));
  };
  return { body, onPointerDown, move };
}
