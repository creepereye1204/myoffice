import { api, esc, fileIcon, kindOf, toast } from '../shared/common.js';

const GRID = 96;
const MAX_CELL = Math.floor(10000 / GRID);
const surface = document.querySelector('#desktop');
const canvas = document.querySelector('#desktop-icons');

export const folderIcon = '<span class="folder-icon" aria-hidden="true"></span>';

export function createDesktop({ select, open, remove, menu, positioned }) {
  let entries = [];
  let icons = new Map();
  let focused;
  let gesture;
  let thumbnails;
  let observer;
  const urls = new Set();
  const writes = new Map();

  const columns = () => Math.max(1, Math.floor(surface.clientWidth / GRID));
  const buttons = () => icons.values();
  const buttonFor = (id) => icons.get(id);
  const key = ({ x, y }) => `${x},${y}`;

  function place(entry, pos) {
    entry.layout = pos;
    const button = buttonFor(entry.id);
    button.style.left = `${pos.x}px`;
    button.style.top = `${pos.y}px`;
  }

  function layout(arrange = false) {
    const occupied = new Set();
    const cols = columns();
    if (!arrange) {
      for (const entry of entries) {
        const pos = entry.pos;
        const cell = pos && { x: Math.min(cols - 1, Math.round(pos.x / GRID)) * GRID,
          y: Math.min(MAX_CELL, Math.round(pos.y / GRID)) * GRID };
        if (!cell || occupied.has(key(cell))) continue;
        place(entry, cell);
        occupied.add(key(cell));
      }
    }
    let index = 0;
    for (const entry of entries) {
      if (entry.layout && !arrange) continue;
      let pos;
      do {
        pos = { x: (index % cols) * GRID, y: Math.floor(index / cols) * GRID };
        index++;
      } while (occupied.has(key(pos)));
      place(entry, pos);
      occupied.add(key(pos));
    }
    resizeCanvas();
  }

  function resizeCanvas() {
    canvas.style.height = `${Math.max(0, ...entries.map(({ layout }) => layout.y + GRID))}px`;
  }

  function queuePosition(entry) {
    const previous = writes.get(entry.id);
    clearTimeout(previous?.timer);
    const body = { ...entry.layout };
    entry.pos = body;
    const path = `/api/${entry.isFolder ? 'folders' : 'files'}/${entry.id}/position`;
    const pending = { body, request: previous?.request };
    pending.send = () => {
      clearTimeout(pending.timer);
      pending.timer = null;
      pending.request = Promise.resolve(pending.request)
        .then(() => api(path, { method: 'PATCH', body, keepalive: true }))
        .then(() => positioned(entry, body))
        .catch((error) => toast(error.message, 'err'))
        .finally(() => { if (writes.get(entry.id) === pending) writes.delete(entry.id); });
      return pending.request;
    };
    pending.timer = setTimeout(pending.send, 180);
    writes.set(entry.id, pending);
  }

  function flush(ids) {
    return Promise.all(ids.map((id) => {
      const pending = writes.get(id);
      return pending?.timer ? pending.send() : pending?.request;
    }));
  }

  window.addEventListener('pagehide', () => flush([...writes.keys()]));

  function size() {
    if (!surface.hidden) {
      const toolbar = document.querySelector('#pdf-selection');
      const actionsHeight = toolbar.hidden ? 0 : toolbar.offsetHeight + 12;
      const top = surface.getBoundingClientRect().top + window.scrollY;
      surface.style.height = `${Math.max(112, window.innerHeight - top - actionsHeight - 48)}px`;
    }
  }

  function render(items) {
    thumbnails?.abort();
    observer?.disconnect();
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
    entries = items.map((item) => ({ ...item, pos: writes.get(item.id)?.body ?? item.pos }));
    if (surface.hidden) {
      canvas.replaceChildren();
      icons.clear();
      return;
    }
    const restoreFocus = canvas.contains(document.activeElement);
    if (!entries.some((entry) => entry.id === focused)) focused = entries[0]?.id;
    canvas.innerHTML = entries.map((entry) => `
      <button type="button" class="desktop-icon" data-id="${entry.id}" tabindex="${entry.id === focused ? 0 : -1}"
        aria-pressed="false" title="${esc(entry.name)}">
        <span class="desktop-picture">${entry.isFolder ? folderIcon : fileIcon(kindOf(entry), entry.ext)}</span>
        <span class="desktop-name">${esc(entry.name)}</span>
      </button>`).join('');
    icons = new Map([...canvas.children].map((button) => [button.dataset.id, button]));
    size();
    layout();
    if (restoreFocus) (buttonFor(focused) || surface).focus({ preventScroll: true });
    thumbnails = new AbortController();
    const { signal } = thumbnails;
    observer = new IntersectionObserver((observed) => {
      for (const { target, isIntersecting } of observed) {
        if (!isIntersecting) continue;
        observer.unobserve(target);
        api(`/api/files/${target.dataset.id}/content`, { signal }).then((response) => response.blob()).then((blob) => {
          if (signal.aborted) return;
          const img = new Image();
          const url = URL.createObjectURL(blob);
          urls.add(url);
          img.alt = '';
          img.draggable = false;
          img.onload = () => target.querySelector('.desktop-picture').replaceChildren(img);
          img.src = url;
        }).catch(() => {});
      }
    }, { root: surface });
    for (const entry of entries) {
      if (entry.type === 'image' && ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'].includes(entry.ext)) {
        observer.observe(buttonFor(entry.id));
      }
    }
  }

  function entryAt(target) {
    return entries.find((entry) => entry.id === target.closest('.desktop-icon')?.dataset.id);
  }

  function point(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  surface.addEventListener('focusin', (event) => {
    const entry = entryAt(event.target);
    if (!entry) return;
    focused = entry.id;
    for (const button of buttons()) button.tabIndex = button.dataset.id === focused ? 0 : -1;
  });

  surface.addEventListener('pointerdown', (event) => {
    const onScrollbar = event.target === surface && event.offsetX >= surface.clientWidth;
    if (event.button !== 0 || onScrollbar) return;
    const entry = entryAt(event.target);
    (entry ? buttonFor(entry.id) : surface).focus({ preventScroll: true });
    surface.setPointerCapture(event.pointerId);
    gesture = { start: point(event), entry, additive: event.ctrlKey || event.metaKey || event.shiftKey };
  });

  surface.addEventListener('pointermove', (event) => {
    if (!gesture) return;
    const { x, y } = point(event);
    const { start, entry } = gesture;
    if (!gesture.dragged && Math.hypot(x - start.x, y - start.y) < 5) return;
    gesture.dragged = true;
    if (entry) {
      buttonFor(entry.id).style.transform = `translate(${x - start.x}px, ${y - start.y}px)`;
      buttonFor(entry.id).classList.add('desktop-dragging');
      return;
    }
    if (!gesture.band) {
      gesture.band = document.createElement('div');
      gesture.band.className = 'desktop-band';
      canvas.append(gesture.band);
    }
    const left = Math.min(x, start.x), right = Math.max(x, start.x);
    const top = Math.min(y, start.y), bottom = Math.max(y, start.y);
    Object.assign(gesture.band.style, { left: `${left}px`, top: `${top}px`,
      width: `${right - left}px`, height: `${bottom - top}px` });
    gesture.hits = entries.filter(({ layout }) => layout.x < right && layout.x + GRID > left &&
      layout.y < bottom && layout.y + GRID > top);
    const ids = new Set(gesture.hits.map(({ id }) => id));
    for (const button of buttons()) button.classList.toggle('band-hit', ids.has(button.dataset.id));
  });

  function clearGesture() {
    gesture?.band?.remove();
    for (const button of buttons()) {
      button.style.transform = '';
      button.classList.remove('band-hit', 'desktop-dragging');
    }
    gesture = null;
  }

  surface.addEventListener('pointercancel', clearGesture);
  surface.addEventListener('lostpointercapture', clearGesture);
  surface.addEventListener('pointerup', (event) => {
    if (!gesture) return;
    const { entry, start, dragged, additive, hits } = gesture;
    clearGesture();
    if (entry && dragged) {
      const end = point(event);
      const pos = {
        x: Math.max(0, Math.min(columns() - 1, Math.round((entry.layout.x + end.x - start.x) / GRID))) * GRID,
        y: Math.max(0, Math.min(MAX_CELL, Math.round((entry.layout.y + end.y - start.y) / GRID))) * GRID,
      };
      const other = entries.find((candidate) => candidate !== entry && key(candidate.layout) === key(pos));
      if (other) { place(other, entry.layout); queuePosition(other); }
      place(entry, pos);
      queuePosition(entry);
      resizeCanvas();
      return;
    }
    select(entry ? [entry] : hits || [], additive, !!entry);
  });

  // Pointer capture routes clicks to the surface, so use the hit-tested icon.
  surface.addEventListener('dblclick', (event) => {
    const entry = entryAt(document.elementFromPoint(event.clientX, event.clientY) || surface);
    if (entry) open(entry);
  });

  surface.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    const entry = entryAt(event.target);
    (entry ? buttonFor(entry.id) : surface).focus({ preventScroll: true });
    menu(entry, event.clientX, event.clientY);
  });

  surface.addEventListener('keydown', (event) => {
    const entry = entryAt(event.target);
    if (event.key === 'Delete') remove(entry);
    else if (event.key === 'Enter' && entry) open(entry);
    else if (event.key === ' ' && entry) select([entry], true, true);
    else if ((event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) {
      const rect = event.target.getBoundingClientRect();
      menu(entry, rect.left, rect.bottom);
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      const horizontal = ['ArrowLeft', 'ArrowRight'].includes(event.key);
      const axis = horizontal ? 'x' : 'y';
      const cross = horizontal ? 'y' : 'x';
      const direction = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1;
      const distance = (item) => Math.abs(item.layout[axis] - entry.layout[axis]) +
        2 * Math.abs(item.layout[cross] - entry.layout[cross]);
      const next = entry ? entries.filter((item) => (item.layout[axis] - entry.layout[axis]) * direction > 0)
        .sort((a, b) => distance(a) - distance(b))[0] : entries[0];
      if (next) buttonFor(next.id).focus();
    } else return;
    event.preventDefault();
  });

  return {
    render, size, flush,
    sync(ids) {
      for (const button of buttons()) button.setAttribute('aria-pressed', ids.has(button.dataset.id));
    },
    arrange() {
      layout(true);
      entries.forEach(queuePosition);
    },
  };
}
