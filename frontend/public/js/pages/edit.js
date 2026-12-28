import { EMOTICON_SPEC, emoticonText } from '../features/image-editor/minipaint-ko.js';
import { api, download, exportAs, fileIcon, imageConversions, toast, kindOf, esc, setShare, getUser, setUserName, connectRoom, requireLogin, getToken, setSession, clearSession } from '../shared/common.js';

import { prepareDrive, saveDrive, withDriveToken } from '../features/drive/drive.js';

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
let id = params.get('id');
let file;
let room;
let me = getUser();

function setStatus(text, kind = '') { const s = $('#status'); s.textContent = text; s.className = `status ${kind}`; }
function setLoading(msg) { const m = $('#loading-msg'); if (m) m.textContent = msg; }
const previewRequest = new AbortController();
let previewUrl;

async function showPreview() {
  // edit.html 이 이미 요청했으면(일반 열기) 그쪽 결과를 쓴다.
  if (window.__rhwpPreview) return;
  const { signal } = previewRequest;
  try {
    const response = await api(`/api/files/${id}/preview`, { signal });
    const blob = await response.blob();
    if (signal.aborted) return;
    const image = new Image();
    image.alt = '문서 첫 페이지';
    previewUrl = URL.createObjectURL(blob);
    image.src = previewUrl;
    await image.decode();
    if (signal.aborted) return;
    const overlay = document.createElement('div');
    overlay.id = 'doc-preview';
    const chip = document.createElement('span');
    chip.textContent = '문서를 여는 중…';
    overlay.append(image, chip);
    $('#loading').append(overlay);
  } catch {
    // 미리보기가 아직 없으면 기존 로딩 표시를 유지한다.
    clearPreview();
  }
}

function clearPreview() {
  previewRequest.abort();
  $('#doc-preview')?.remove();
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  if (window.__rhwpPreviewUrl) URL.revokeObjectURL(window.__rhwpPreviewUrl);
  window.__rhwpPreviewUrl = null;
}

function doneLoading() {
  clearPreview();
  $('#loading')?.remove();
}
function fail(msg, error) {
  clearPreview();
  window.reportClientError?.('editor', msg, error?.stack);
  setLoading(msg);
  $('.loading .bar')?.remove();
}
function banner(msg, btn, onClick) {
  $('#banner').hidden = !msg;
  $('#banner-msg').textContent = msg || '';
  const b = $('#banner-btn');
  b.hidden = !btn; b.textContent = btn || ''; b.onclick = onClick || null;
}

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('편집기 서버에 연결할 수 없습니다'));
    document.head.appendChild(s);
  });
}

async function askName(force = false) {
  if (me.account) { if (force) toast('이름은 홈 화면 계정 메뉴에서 바꿀 수 있습니다'); return; }
  if (me.name && !force) return;
  const d = $('#name-dialog');
  $('#name-input').value = me.name || '';
  d.showModal();
  await new Promise((r) => d.addEventListener('close', r, { once: true }));
  const v = $('#name-input').value.trim();
  if (v) { setUserName(v); me.name = v; room?.send({ type: 'name', name: v }); }
  else if (!me.name) { setUserName(`손님${Math.floor(Math.random() * 900 + 100)}`); me.name = getUser().name; }
}

// ---------------------------------------------------------------- 접속자 표시
let presence = { users: [], lock: null };
function renderPeople() {
  const initials = (n) => [...(n || '?')].slice(0, n && /^[가-힣]/.test(n) ? 2 : 1).join('').toUpperCase();
  $('#people').innerHTML = presence.users.map((u) => `
    <span class="avatar ${u.uid === presence.lock && file.type === 'hwp' ? 'lock' : ''} ${u.uid === me.uid ? 'me' : ''}"
      style="--c:${u.color}" data-uid="${esc(u.uid)}"
      title="${esc(u.name)}${u.uid === me.uid ? ' (나 — 눌러서 이름 바꾸기)' : ''}${u.uid === presence.lock && file.type === 'hwp' ? ' · 편집 중' : ''}">${esc(initials(u.name))}</span>`).join('');
}
$('#people').addEventListener('click', (e) => { if (e.target.closest('.avatar.me')) askName(true); });

// ---------------------------------------------------------------- 마우스 포인터
const remoteCursors = new Map();
const CURSOR_REFRESH_MS = 5000;
let cursorFrame = 0, cursorTimer = 0, cursorOnline = false;
let cursorPointer, pendingCursor, lastCursor, lastCursorTime = -Infinity;

function flushCursor() {
  cursorTimer = 0;
  if (!cursorOnline || !pendingCursor || (document.hidden && pendingCursor.x !== null)) return;
  const pos = pendingCursor;
  pendingCursor = undefined;
  const key = JSON.stringify(pos);
  const now = performance.now();
  if (key === lastCursor?.key && now - lastCursorTime < CURSOR_REFRESH_MS) return;
  room.send({ type: 'cursor', ...pos });
  lastCursor = pos.x === null ? undefined : { key };
  lastCursorTime = now;
}

function queueCursor(pos) {
  if (!cursorOnline || (pos.x === null && !lastCursor && !pendingCursor)) return;
  pendingCursor = pos;
  if (cursorTimer) return;
  const delay = 50 - (performance.now() - lastCursorTime);
  if (delay <= 0) flushCursor();
  else cursorTimer = setTimeout(flushCursor, Math.ceil(delay));
}

function hideCursor() {
  cursorPointer = undefined;
  if (lastCursor) queueCursor({ x: null });
  else pendingCursor = undefined;
}

// 중첩 iframe 좌표도 바깥 창 기준으로 맞춘다.
function cursorOrigin(win) {
  let x = 0, y = 0;
  while (win !== window) {
    const frame = win.frameElement;
    const rect = frame.getBoundingClientRect();
    x += rect.left + frame.clientLeft;
    y += rect.top + frame.clientTop;
    win = win.parent;
  }
  return { x, y };
}

function cursorEditorSurface(win) {
  const doc = win.document;
  const scroll = doc.querySelector('#scroll-container');
  if (file.type === 'hwp' && scroll && win.frameElement?.matches('#hwp iframe')) return scroll;
  if (file.type !== 'hwp' && win.frameElement?.name === 'frameEditor') {
    return doc.querySelector(file.type === 'word' ? '#id_viewer' : '#editor_sdk');
  }
  return null;
}

function hwpCursorPages(scroll) {
  return [...scroll.querySelectorAll('canvas.document-page-canvas')].flatMap((canvas) => {
    // 렌더 캐시 키의 페이지 번호와 원본 치수로 같은 종이 위치를 찾는다.
    const match = canvas.dataset.rhwpSurfaceCacheLookupKey?.match(/\|page:(\d+)\|geometry:([\d.]+)x([\d.]+)/);
    const box = canvas.getBoundingClientRect();
    if (!match || !box.width || !box.height || !Number(match[2]) || !Number(match[3])) return [];
    return [{ page: Number(match[1]), box, scaleX: box.width / Number(match[2]), scaleY: box.height / Number(match[3]) }];
  });
}

const wordCursorLayouts = new WeakMap();

function readWordCursorLayout(sdk) {
  // 배포용 SDK는 내부 속성 이름을 축약한다. 공개 메서드를 가짜 객체로
  // 호출해 페이지 범위와 사각형을 읽는 데 필요한 실제 속성 이름을 찾는다.
  const paths = new Map();
  const probe = (path = []) => new Proxy({}, {
    get(_target, key) {
      if (key === Symbol.toPrimitive) {
        // 첫 페이지는 0, 끝 페이지는 1로 취급해 두 페이지의 경계를 읽게 한다.
        return (hint) => hint === 'number' && path.length === 3 ? 1 : 0;
      }
      const next = [...path, key];
      paths.set(next.join('.'), next);
      return probe(next);
    },
  });
  try {
    sdk.GetCurrentVisiblePage.call(probe());
    const bottom = [...paths.values()].find((path) => path.length === 6 && path[3] === '0' && path[5] === 'bottom');
    if (!bottom) return null;
    const [control, drawing, pages, , bounds] = bottom;
    const range = [...paths.values()].filter((path) => path.length === 3 &&
      path[0] === control && path[1] === drawing && path[2] !== pages);
    if (range.length !== 2) return null;
    return { control, drawing, pages, bounds, first: range[0][2], last: range[1][2] };
  } catch {
    return null;
  }
}

function wordCursorPages(win, rect) {
  const sdk = win.Asc?.editor || win.editor;
  if (typeof sdk?.GetCurrentVisiblePage !== 'function') return [];
  if (!wordCursorLayouts.has(sdk)) wordCursorLayouts.set(sdk, readWordCursorLayout(sdk));
  const layout = wordCursorLayouts.get(sdk);
  const drawing = layout && sdk[layout.control]?.[layout.drawing];
  if (!drawing) return [];
  const pages = drawing[layout.pages];
  const first = drawing[layout.first], last = drawing[layout.last];
  if (!Array.isArray(pages) || !Number.isInteger(first) || !Number.isInteger(last)) return [];
  const visible = [];
  for (let page = Math.max(0, first); page <= last && page < pages.length; page++) {
    const bounds = pages[page]?.[layout.bounds];
    if (!bounds) continue;
    const { left, top, right, bottom } = bounds;
    if (!(right > left && bottom > top)) continue;
    visible.push({ page, box: {
      left: rect.left + left, top: rect.top + top,
      right: rect.left + right, bottom: rect.top + bottom,
    }, scaleX: right - left, scaleY: bottom - top });
  }
  return visible;
}

function cursorPosition(win, surface, x, y) {
  const rect = surface.getBoundingClientRect();
  const width = file.type === 'hwp' ? surface.clientWidth : rect.width;
  const height = file.type === 'hwp' ? surface.clientHeight : rect.height;
  if (!width || !height || x < rect.left || y < rect.top || x >= rect.left + width || y >= rect.top + height) return null;
  if (file.type === 'hwp' || file.type === 'word') {
    const pages = file.type === 'hwp' ? hwpCursorPages(surface) : wordCursorPages(win, rect);
    const page = pages.find(({ box }) => x >= box.left && x < box.right && y >= box.top && y < box.bottom);
    if (!page) return null;
    return {
      space: file.type === 'word' ? 'word-page' : 'hwp',
      page: page.page,
      x: (x - page.box.left) / page.scaleX,
      y: (y - page.box.top) / page.scaleY,
    };
  }
  return { space: 'viewport', x: (x - rect.left) / width, y: (y - rect.top) / height };
}

let cursorSurface;
const cursorDocs = new WeakSet();
function hookCursorWin(win) {
  const doc = win.document;
  const surface = cursorEditorSurface(win);
  if (surface) cursorSurface = { win, surface };
  if (cursorDocs.has(doc)) return;
  cursorDocs.add(doc);
  win.addEventListener('pointermove', (e) => {
    if (document.hidden || !e.isPrimary || !cursorSurface?.surface.isConnected) return;
    const origin = cursorOrigin(win);
    cursorPointer = { x: e.clientX + origin.x, y: e.clientY + origin.y };
    updateCursor();
  }, true);
  doc.addEventListener('pointerout', (e) => { if (!e.relatedTarget) hideCursor(); }, true);
  win.addEventListener('blur', hideCursor);
  win.addEventListener('pagehide', hideCursor);
}

function updateCursor() {
  if (!cursorPointer || document.hidden || !cursorSurface?.surface.isConnected) return;
  const { win, surface } = cursorSurface;
  const origin = cursorOrigin(win);
  const pos = cursorPosition(win, surface, cursorPointer.x - origin.x, cursorPointer.y - origin.y);
  if (pos) queueCursor(pos);
  else if (lastCursor || pendingCursor) queueCursor({ x: null });
}

function startCursors() {
  const scan = () => {
    // 편집기 아래의 같은 출처 프레임만 훑는다. 문서가 바뀌거나 늦게 만들어진 프레임도 다시 연결한다.
    for (const frame of document.querySelectorAll('#hwp iframe, #oo-holder iframe')) hookFrames(frame.contentWindow, hookCursorWin);
    if (!cursorSurface?.surface.isConnected) hideCursor();
    // 포인터가 멈춰 있어도 스크롤·확대로 바뀐 페이지 좌표를 갱신한다.
    updateCursor();
  };
  scan();
  setInterval(scan, 500);
  $('#stage').addEventListener('pointerleave', hideCursor);
  $('#stage').addEventListener('pointermove', hideCursor);
  window.addEventListener('blur', hideCursor);
  window.addEventListener('pagehide', hideCursor);
  document.addEventListener('visibilitychange', () => { if (document.hidden) hideCursor(); });
}

function removeRemoteCursor(uid) {
  remoteCursors.get(uid)?.el.remove();
  remoteCursors.delete(uid);
}

function receiveCursor(msg) {
  if (msg.uid === me.uid) return;
  const user = presence.users.find((u) => u.uid === msg.uid);
  if (msg.x === null || !user || (msg.space !== 'viewport' && !Number.isInteger(msg.page))) return removeRemoteCursor(msg.uid);
  let entry = remoteCursors.get(msg.uid);
  if (!entry) {
    const el = document.createElement('div');
    el.className = 'remote-cursor';
    el.dataset.uid = msg.uid;
    el.hidden = true;
    el.innerHTML = '<svg viewBox="0 0 16 19"><path d="M2 1l12 11-6 1-3 5z" fill="currentColor" stroke="white" stroke-linejoin="round"/></svg><span></span>';
    $('#remote-cursors').appendChild(el);
    entry = { el, label: el.querySelector('span') };
    remoteCursors.set(msg.uid, entry);
  }
  entry.msg = msg;
  entry.expires = performance.now() + 10000;
  if (!cursorFrame) drawCursors(performance.now());
}

function drawCursors(now) {
  cursorFrame = 0;
  for (const [uid, entry] of remoteCursors) {
    const user = presence.users.find((u) => u.uid === uid);
    if (!user || now >= entry.expires) removeRemoteCursor(uid);
  }
  if (!remoteCursors.size) return;
  // 스크롤·확대 중에는 새 패킷이 없어도 현재 편집기 위치로 다시 그린다.
  cursorFrame = requestAnimationFrame(drawCursors);
  if (!cursorSurface?.surface.isConnected) {
    for (const { el } of remoteCursors.values()) el.hidden = true;
    return;
  }
  try {
    const { win, surface } = cursorSurface;
    const rect = surface.getBoundingClientRect(), origin = cursorOrigin(win);
    const layer = $('#remote-cursors').getBoundingClientRect();
    const hwp = file.type === 'hwp' ? hwpCursorPages(surface) : null;
    const pages = hwp || (file.type === 'word' ? wordCursorPages(win, rect) : null);
    const width = hwp ? surface.clientWidth : rect.width;
    const height = hwp ? surface.clientHeight : rect.height;
    for (const [uid, { el, label, msg }] of remoteCursors) {
      const user = presence.users.find((u) => u.uid === uid);
      let x, y;
      if (pages && msg.space === (hwp ? 'hwp' : 'word-page')) {
        const page = pages.find((p) => p.page === msg.page);
        if (page) {
          x = page.box.left - rect.left + msg.x * page.scaleX;
          y = page.box.top - rect.top + msg.y * page.scaleY;
        }
      } else if (msg.space === 'viewport' && !pages) {
        x = msg.x * width;
        y = msg.y * height;
      }
      el.hidden = !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x >= width || y < 0 || y >= height;
      if (el.hidden) continue;
      el.classList.toggle('above-label', y + 33 > height);
      x += origin.x + rect.left - layer.left;
      y += origin.y + rect.top - layer.top;
      el.classList.toggle('left-label', x > layer.width - 115);
      el.style.transform = `translate(${x}px, ${y}px)`;
      el.style.setProperty('--cursor-color', user.color);
      if (label.textContent !== user.name) label.textContent = user.name;
    }
  } catch {
    for (const { el } of remoteCursors.values()) el.hidden = true;
  }
}

// ---------------------------------------------------------------- ONLYOFFICE (실시간 공동 편집은 ONLYOFFICE 자체 WebSocket)
async function openOnlyOffice() {
  const mobile = matchMedia('(max-width: 700px)').matches;
  const q = new URLSearchParams({ mobile, uid: me.uid, name: me.name });
  const { config, apiUrl } = await api(`/api/files/${id}/onlyoffice?${q}`);
  setLoading('문서를 여는 중…');
  await loadScript(apiUrl);
  config.events = {
    // 편집기 자체 진행률(%)이 튀는 대신, 문서가 실제로 준비될 때까지 우리 로딩 화면 유지
    onDocumentReady: () => { ooReady = true; doneLoading(); },
    onAppReady: () => {
      // 편집기 안에서 누른 Ctrl+S: 브라우저 저장 창만 막고 키는 편집기에도 전달 (엑셀은 입력 중인 셀을 먼저 확정해야 함)
      // → 잠시 뒤 서버 저장 확인. 보기 전용이면 안내만.
      try {
        document.querySelector('iframe[name="frameEditor"]').contentWindow.addEventListener('keydown', (e) => {
          if (!isSaveKey(e)) return;
          e.preventDefault();
          if (config.editorConfig.mode !== 'edit' || file.role === 'view') { e.stopImmediatePropagation(); saveNow(); }
          else saveNow(true);  // 키는 편집기에도 전달 → 엑셀은 입력 중인 셀을 확정
        }, true);
      } catch {}
    },
    onDocumentStateChange: (e) => {
      // e.data=true: 아직 서버(문서 서버)로 안 보낸 변경이 있음 → false 가 되면 다 보냄
      ooPending = !!e.data;
      if (!ooPending) ooFlushed.splice(0).forEach((r) => r());
      if (config.editorConfig.mode === 'edit' && !ooSaving) setStatus(e.data ? '수정 중…' : '자동 저장됨', e.data ? '' : 'ok');
    },
    onError: (e) => {
      const { errorCode, errorDescription } = e.data || {};
      const message = `편집기 오류: ${errorDescription || errorCode}`;
      window.reportClientError?.('editor', message, '', {
        errorCode: Number.isSafeInteger(Number(errorCode)) ? Number(errorCode) : undefined,
      });
      doneLoading();
      toast(message, 'err');
    },
  };
  setTimeout(doneLoading, 60000);
  // eslint-disable-next-line no-undef
  new DocsAPI.DocEditor('oo', config);
  if (!file.editable) setStatus('보기 전용 — docx/xlsx/pptx로 변환하면 편집할 수 있습니다');
  else if (file.role === 'view') setStatus('보기 전용 공유');
}

// ---------------------------------------------------------------- 편집기(iframe) 안의 파일 기능을 이 화면으로
// 한글 편집기 '파일' 메뉴의 새로 만들기·열기는 편집기 안에서 다른 파일을 열어, 이어지는 저장이 지금 파일을 덮어쓴다.
// → 저장은 이 화면의 저장으로, 다른 형식 저장은 내려받기로, 새로 만들기·열기는 홈 화면에서 하게 한다.
async function hwpExport(ext) {
  const bytes = ext === 'hwpx' ? await editor.exportHwpx() : await editor.exportHwp();
  const name = `${file.name.replace(/\.[^.]+$/, '')}.${ext}`;
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([bytes])), download: name });
  document.body.appendChild(a); a.click(); a.remove();
}
const goHomeMsg = () => toast('홈 화면에서 새로 만들거나 업로드해 주세요');
const HWP_FILE_CMDS = {
  'file:new-doc': goHomeMsg,
  'file:open': goHomeMsg,
  'file:save': () => saveNow(),
  'file:save-as': () => hwpExport(file.ext),
  'file:save-as-hwp': () => hwpExport('hwp'),
  'file:save-as-hwpx': () => hwpExport('hwpx'),
};
const DOC_EXT = /\.(docx?|odt|rtf|txt|xlsx?|ods|csv|pptx?|odp|hwpx?|pdf)$/i;
const hookedWins = new WeakSet();
function hookWin(win) {
  try {
    if (!win || win === window || hookedWins.has(win)) return;
    hookedWins.add(win);
    const doc = win.document;
    win.addEventListener('keydown', onSaveKey, true);
    const onCmd = (e) => {
      const run = HWP_FILE_CMDS[e.target.closest?.('[data-cmd]')?.dataset.cmd];
      if (!run) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.type === 'click') {
        doc.querySelectorAll('.menu-item.open, .menu-item.active').forEach((m) => m.classList.remove('open', 'active'));
        doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
        Promise.resolve(run()).catch((er) => toast(er.message, 'err'));
      }
    };
    for (const t of ['pointerdown', 'mousedown', 'mouseup', 'click']) win.addEventListener(t, onCmd, true);
    const style = doc.createElement('style');
    style.textContent = '.md-sub[data-recent],[data-cmd="file:open-recent"],[data-cmd="file:clear-recent"]{display:none!important}';
    (doc.head || doc.documentElement).appendChild(style);
    // 문서 파일을 편집기 위에 끌어다 놓으면 편집기 안에서 열리는 것을 막는다 (그림 등은 그대로)
    win.addEventListener('drop', (e) => {
      if ([...(e.dataTransfer?.files || [])].some((f) => DOC_EXT.test(f.name))) {
        e.preventDefault(); e.stopImmediatePropagation();
        toast('문서는 홈 화면에 끌어다 놓아 업로드하세요');
      }
    }, true);
  } catch { /* 다른 출처 */ }
}
// ONLYOFFICE 는 iframe 안에 또 iframe 을 만든다 → 같은 출처 frame 을 주기적으로 찾아 건다
function hookFrames(win = window, hook = hookWin) {
  try {
    hook(win);
    for (let i = 0; i < win.frames.length; i++) hookFrames(win.frames[i], hook);
  } catch { /* 다른 출처 */ }
}

// ---------------------------------------------------------------- Ctrl+S
// 어디에 초점이 있든(제목칸, 로딩 중, 편집기 안) 브라우저의 '페이지를 HTML로 저장'이 뜨지 않게 하고 서버에 저장.
// 한글 입력 상태에서는 e.key 가 'ㄴ' 이라 e.code 로도 확인.
const isSaveKey = (e) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.code === 'KeyS' || e.key.toLowerCase() === 's');
let ooSaving = false, ooReady = false, ooPending = false;
const ooFlushed = [], ooSavedWaiters = [];
const waitFor = (list, ms) => Promise.race([new Promise((r) => list.push(r)), new Promise((r) => setTimeout(r, ms))]);
async function saveNow(fromEditor = false) {
  if (!file) return;
  if (file.role === 'view' || (file.type !== 'hwp' && !file.editable)) return toast('보기 전용 문서입니다');
  if (file.type === 'image') {
    const savedId = await saveImage();
    if (savedId && savedId !== id) {
      if (saveAsPng) sessionStorage.setItem(backgroundCopyKey, savedId);
      location.href = `/edit?id=${savedId}`;
    }
    return !!savedId;
  }
  if (file.type === 'hwp') {
    if (!editor) return toast('문서를 여는 중입니다');
    return canWrite ? saveHwp(true) : nudge();
  }
  if (ooSaving) return;
  if (!ooReady) return toast('문서를 여는 중입니다');
  ooSaving = true; setStatus('저장 중…');
  try {
    // 편집기가 방금 입력한 내용을 문서 서버로 다 보낼 때까지 기다린 뒤 (최대 10초) 저장소에 저장
    // 편집기 안에서 누른 Ctrl+S 는 편집기가 직접 저장한다 (엑셀은 입력 중인 셀을 확정한 뒤, ~1초).
    // 저장소에 반영되면 서버가 실시간 연결로 알려 준다. 바뀐 게 없으면 알림이 없으니 잠시 뒤 직접 확인.
    let done = false;
    if (fromEditor) done = await waitFor(ooSavedWaiters, 4000) === 'saved';
    if (!done) {
      if (ooPending) await waitFor(ooFlushed, 10000);
      const r = await api(`/api/files/${id}/save`, { method: 'POST', timeout: 30000 });
      if (!r.saved) throw new Error('저장을 확인하지 못했습니다 — 잠시 뒤 다시 시도해 주세요 (자동 저장은 계속됩니다)');
    }
    setStatus(`저장됨 · ${new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`, 'ok');
    toast('저장했습니다', 'ok');
    return true;
  } catch (e) { setStatus('저장 실패', 'err'); toast(e.message, 'err'); } finally { ooSaving = false; }
}
function onSaveKey(e) { if (!isSaveKey(e)) return; e.preventDefault(); e.stopImmediatePropagation(); saveNow(); }
window.addEventListener('keydown', onSaveKey, true);

const imageMime = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', psd: 'image/vnd.adobe.photoshop',
};
let imageEditor, imageBusy = false, saveAsPng = false;
const backgroundCopyKey = 'rhwp.backgroundPngCopy';

function setImageBusy(busy) {
  imageBusy = $('#save').disabled = $('#image-tools').disabled = busy;
}

function labelImageSave(label) {
  const button = $('#save');
  button.querySelector('span').textContent = label;
  button.title = label;
  button.setAttribute('aria-label', label);
}

async function uploadImageCopy(blob, ext) {
  const form = new FormData();
  form.append('file', blob, file.name.replace(/\.[^.]+$/, `.${ext}`));
  return api('/api/files/upload', { method: 'POST', body: form, includeShare: false });
}

async function saveImage() {
  if (!imageEditor || imageBusy) return;
  setImageBusy(true);
  setStatus('저장 중…');
  try {
    const pngCopy = saveAsPng || (getToken() && imageEditor.isEmoticonCanvas() &&
      (file.ext === 'jpg' || file.ext === 'jpeg' || (file.ext === 'gif' && !imageEditor.canAnimate())));
    const mime = pngCopy ? undefined : imageMime[file.ext];
    const revision = imageEditor.revision();
    const blob = await imageEditor.encode(mime || imageMime.png);
    if (!mime) {
      const copy = await uploadImageCopy(blob, 'png');
      imageEditor.markSaved(revision);
      setStatus('PNG 사본을 저장했습니다', 'ok');
      if (pngCopy) toast('투명 배경을 유지하기 위해 PNG 사본으로 저장했습니다', 'ok');
      return copy.id;
    }
    const saved = await api(`/api/files/${id}/content`, { method: 'PUT', body: blob });
    file = { ...file, ...saved };
    imageEditor.markSaved(revision);
    setStatus('저장했습니다', 'ok');
    toast('저장했습니다', 'ok');
    return id;
  } catch (error) {
    setStatus('저장 실패', 'err');
    toast(error.message, 'err');
  } finally {
    setImageBusy(false);
  }
}

function setupImageTools(editable) {
  const tools = $('#image-tools');
  const menu = $('#image-tools-menu');
  const animation = $('#image-animation');
  const gifExport = $('#image-gif-export');
  const conversions = imageConversions(file.ext);
  tools.hidden = !editable && !conversions.length;

  menu.addEventListener('beforetoggle', (event) => {
    if (event.newState !== 'open') return;
    const canAnimate = imageEditor?.canAnimate();
    animation.disabled = gifExport.disabled = !canAnimate;
  });

  function action(button, handler, failure) {
    button.hidden = false;
    button.addEventListener('click', async () => {
      menu.hidePopover();
      if (imageBusy) return;
      setImageBusy(true);
      try {
        await handler();
      } catch (error) {
        setStatus(failure, 'err');
        toast(error.message || failure, 'err');
      } finally {
        setImageBusy(false);
      }
    });
  }

  for (const to of conversions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${to.toUpperCase()}로 다운로드`;
    $('#image-conversions').append(button);
    action(button, () => exportAs(id, to), '이미지 다운로드 실패');
  }
  if (!editable) return;

  const emoticon = $('#image-emoticon');
  emoticon.textContent = emoticonText.title;
  const emoticonDialog = $('#image-emoticon-dialog');
  $('#image-emoticon-title').textContent = emoticonText.title;
  $('#image-emoticon-preset-label').textContent = emoticonText.preset;
  $('#image-emoticon-new').textContent = emoticonText.newCanvas;
  const preset = $('#image-emoticon-preset');
  for (const [key, spec] of Object.entries(EMOTICON_SPEC.presets)) {
    for (const [index, [w, h]] of spec.sizes.entries()) {
      preset.add(new Option(`${spec.label} · ${w}×${h}`, `${key}:${index}`));
    }
  }
  gifExport.textContent = emoticonText.gifExport;
  const format = $('#image-emoticon-format');
  const delay = $('#image-emoticon-delay');
  const results = $('#image-emoticon-results');
  const progress = $('#image-emoticon-progress');
  const check = $('#image-emoticon-check');
  const exportButton = $('#image-emoticon-export');
  $('#image-emoticon-format-label').textContent = emoticonText.format;
  $('#image-emoticon-delay-label').textContent = emoticonText.frameDelay;
  $('#image-emoticon-frame-help').textContent = emoticonText.frameHelp;
  $('#image-emoticon-hint').textContent = `${emoticonText.outlineHint(EMOTICON_SPEC.textOutline)} ${emoticonText.verify}`;
  check.textContent = emoticonText.check;
  exportButton.textContent = emoticonText.export;
  function refreshEmoticonFormat() {
    const animated = format.value === 'animated';
    delay.disabled = !animated;
    $('#image-emoticon-frame-help').hidden = $('#image-emoticon-delay-field').hidden = !animated;
    results.replaceChildren();
  }
  function refreshEmoticonPreset() {
    const [key] = preset.value.split(':');
    const spec = EMOTICON_SPEC.presets[key];
    format.replaceChildren(new Option(EMOTICON_SPEC.format.still, 'still'));
    if (spec.animatedMinimum) format.add(new Option(EMOTICON_SPEC.format.animated, 'animated'));
    $('#image-emoticon-spec').textContent = emoticonText.set(spec, EMOTICON_SPEC);
    refreshEmoticonFormat();
  }
  preset.addEventListener('change', refreshEmoticonPreset);
  format.addEventListener('change', refreshEmoticonFormat);
  delay.addEventListener('input', () => results.replaceChildren());
  let preparing = false;
  emoticonDialog.addEventListener('cancel', (event) => {
    if (preparing) event.preventDefault();
  });
  async function prepareEmoticon(downloadFile) {
    if (preparing || !delay.reportValidity()) return;
    const [key, index] = preset.value.split(':');
    preparing = true;
    const controls = [...emoticonDialog.querySelectorAll('button, select, input')].filter((control) => !control.disabled);
    controls.forEach((control) => { control.disabled = true; });
    results.replaceChildren();
    progress.hidden = false;
    progress.textContent = emoticonText.working;
    try {
      const { checks, blob } = await imageEditor.prepareEmoticon(key, Number(index), format.value === 'animated', delay.valueAsNumber);
      for (const { pass, text } of checks) {
        const item = document.createElement('li');
        item.textContent = `${pass ? emoticonText.passed : emoticonText.warning} · ${text}`;
        results.append(item);
      }
      if (downloadFile && blob) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${file.name.replace(/\.[^.]+$/, '')}${key === 'icon' ? '-icon' : ''}.${blob.type.split('/')[1]}`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    } catch (error) {
      const item = document.createElement('li');
      item.textContent = error.message || emoticonText.failed;
      results.append(item);
    } finally {
      progress.hidden = true;
      controls.forEach((control) => { control.disabled = false; });
      preparing = false;
    }
  }
  check.addEventListener('click', () => prepareEmoticon(false));
  exportButton.addEventListener('click', () => prepareEmoticon(true));
  refreshEmoticonPreset();
  for (const node of document.querySelectorAll('[data-emoticon-label]')) {
    node.textContent = emoticonText[node.dataset.emoticonLabel];
  }
  const strength = $('#image-emoticon-strength');
  const strengthValue = $('#image-emoticon-strength-value');
  const padding = $('#image-emoticon-padding');
  const outlineWidth = $('#image-emoticon-outline-width');
  const outlineColor = $('#image-emoticon-outline-color');
  const guide = $('#image-emoticon-guide');
  const chat = $('#emoticon-chat-preview');
  const chatImage = $('#emoticon-chat-image');
  chatImage.alt = emoticonText.previewImage;
  strength.addEventListener('input', () => { strengthValue.value = `${strength.value}%`; });
  function refreshGuideLabel() {
    guide.textContent = imageEditor.emoticonToolSettings().guidePadding === padding.valueAsNumber
      ? emoticonText.guideOff : emoticonText.guideOn;
  }
  padding.addEventListener('input', refreshGuideLabel);
  emoticonDialog.addEventListener('submit', (event) => {
    const tool = event.submitter?.value;
    if (tool === 'outline' && !outlineWidth.reportValidity()) event.preventDefault();
    if ((tool === 'guide' || tool === 'center') && !padding.reportValidity()) event.preventDefault();
  });

  async function previewEmoticon() {
    const url = URL.createObjectURL(await imageEditor.previewEmoticon());
    try {
      chatImage.src = url;
      await chatImage.decode();
      chat.showModal();
      await new Promise((resolve) => chat.addEventListener('close', resolve, { once: true }));
    } finally {
      chatImage.removeAttribute('src');
      URL.revokeObjectURL(url);
    }
  }

  action(emoticon, async () => {
    results.replaceChildren();
    const settings = imageEditor.emoticonToolSettings();
    strength.value = settings.strength;
    strengthValue.value = `${strength.value}%`;
    if (settings.guidePadding) padding.value = settings.guidePadding;
    refreshGuideLabel();
    emoticonDialog.returnValue = '';
    emoticonDialog.showModal();
    await new Promise((resolve) => emoticonDialog.addEventListener('close', resolve, { once: true }));
    const tool = emoticonDialog.returnValue;
    const [key, index] = preset.value.split(':');
    const commands = {
      new: () => imageEditor.newEmoticonCanvas(key, Number(index)),
      stabilize: () => imageEditor.stabilizeBrush(strength.valueAsNumber),
      refine: () => imageEditor.refineEdges(),
      outline: () => imageEditor.outlineSticker(outlineWidth.valueAsNumber, outlineColor.value),
      guide: () => imageEditor.toggleEmoticonGuide(padding.valueAsNumber),
      center: () => imageEditor.centerEmoticon(padding.valueAsNumber),
      preview: previewEmoticon,
    };
    if (Object.hasOwn(commands, tool)) await commands[tool]();
    if (tool === 'new') setStatus(emoticonText.created, 'ok');
  }, emoticonText.failed);

  action($('#ocr-open'), async () => {
    const { openOcr } = await import('../features/ocr/ocr.js');
    openOcr({ file, image: () => imageEditor.ocrImage() });
  }, '글자 인식을 열 수 없습니다');

  action($('#bg-remove'), async () => {
    setStatus('배경 제거 모델 불러오는 중…');
    toast('배경 제거 모델 불러오는 중…');
    try {
      await imageEditor.removeBackground(() => setStatus('배경 제거 중…'));
    } catch {
      throw new Error('배경 제거에 실패했습니다. 다시 시도해 주세요');
    }
    if (imageMime[file.ext] === imageMime.jpg) {
      saveAsPng = true;
      labelImageSave('PNG 사본 저장');
    }
    setStatus('배경을 제거했습니다', 'ok');
    toast('배경을 제거했습니다', 'ok');
  }, '배경 제거 실패');

  const dialog = $('#image-obscure-dialog');
  const mode = $('#image-obscure-mode');
  const amount = $('#image-obscure-amount');
  mode.addEventListener('change', () => {
    $('#image-obscure-amount-label').textContent = mode.value === 'blur' ? '흐림 반경' : '블록 크기';
  });
  amount.addEventListener('input', () => { $('#image-obscure-value').value = `${amount.value}픽셀`; });
  action($('#image-obscure'), async () => {
    dialog.returnValue = '';
    dialog.showModal();
    await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
    if (dialog.returnValue !== 'apply') return;
    const applied = await imageEditor.obscure({ mode: mode.value, amount: amount.valueAsNumber }, () => {
      setStatus('가릴 영역을 드래그하세요');
      toast('가릴 영역을 드래그하세요. 취소하려면 Esc 키를 누르세요.');
    });
    setStatus(applied ? '선택한 영역을 가렸습니다' : '', applied ? 'ok' : '');
  }, '가리기 실패');

  action(animation, () => imageEditor.showAnimation(), '애니메이션 도구를 열지 못했습니다');
  if (getToken()) {
    action(gifExport, async () => {
      setStatus('GIF 만드는 중…');
      const blob = await imageEditor.encode(imageMime.gif, 2);
      const copy = await uploadImageCopy(blob, 'gif');
      await download(copy.id);
      setStatus('GIF 사본을 저장했습니다', 'ok');
    toast('GIF 사본을 저장했습니다', 'ok');
    }, 'GIF 내보내기 실패');
  }
}

async function openImage() {
  const { openImageEditor } = await import('../features/image-editor/image-editor.js');
  const response = await api(`/api/files/${id}/content`);
  const sameFormat = Boolean(imageMime[file.ext]);
  const editable = file.role !== 'view' && (sameFormat || Boolean(getToken()));
  imageEditor = await openImageEditor(await response.blob(), file.name, $('#image-surface'), editable, onSaveKey);
  if (editable) {
    const button = $('#save');
    button.hidden = false;
    if (!sameFormat) labelImageSave('PNG 사본 저장');
    button.addEventListener('click', () => saveNow());
  }
  setupImageTools(editable);
  doneLoading();
  if (sessionStorage.getItem(backgroundCopyKey) === id) {
    sessionStorage.removeItem(backgroundCopyKey);
    toast('투명 배경을 유지하기 위해 PNG 사본으로 저장했습니다', 'ok');
  }
}

// ---------------------------------------------------------------- rhwp (HWP/HWPX) — 한 명 편집 + 나머지 실시간 보기
let editor, dirty = false, saving = false, version = 0, canWrite = false, guardOn = false, connected = false, connTimer;

let manualPending = false;
async function saveHwp(manual = false) {
  if (!editor || !canWrite) return;
  if (saving) { if (manual) manualPending = true; return; }  // 자동 저장 중에 누른 Ctrl+S 는 끝난 뒤 이어서
  saving = true;
  setStatus('저장 중…');
  try {
    const snapshot = await editor.getDocumentState();
    const bytes = file.ext === 'hwpx' ? await editor.exportHwpx() : await editor.exportHwp();
    file = { ...file, ...(await api(`/api/files/${id}/content`, {
      method: 'PUT', body: bytes, timeout: 30000,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Client': me.uid, 'X-Base-Version': String(version) },
    })) };
    version = file.version;
    const current = await editor.getDocumentState();
    if (current.documentEpoch !== snapshot.documentEpoch || current.changeSeq !== snapshot.changeSeq) {
      dirty = current.dirty;
      if (dirty) setStatus('수정됨 — 곧 자동 저장');
      return true;
    }
    try { await editor.notifySaved(file.name); } catch {}
    dirty = (await editor.getDocumentState()).dirty;
    if (dirty) {
      setStatus('수정됨 — 곧 자동 저장');
      return true;
    }
    setStatus(`${manual ? '저장됨' : '자동 저장됨'} · ${new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`, 'ok');
    if (manual) toast('저장했습니다', 'ok');
    return true;
  } catch (e) {
    window.reportClientError?.('editor', `저장 실패: ${e.message}`, e.stack);
    setStatus('저장 실패', 'err');
    toast(e.message, 'err');
    if (e.status === 409) await reloadHwp();
  } finally {
    saving = false;
    if (manualPending) {
      manualPending = false;
      if (dirty) saveHwp(true); else if ($('#status').classList.contains('ok')) toast('저장했습니다', 'ok');
    }
  }
}

async function reloadHwp(by) {
  const res = await api(`/api/files/${id}/content`);
  version = +(res.headers.get('X-File-Version') || version);
  await editor.loadFile(await res.arrayBuffer(), file.name, { skipUnsavedGuard: true });
  dirty = false;
  if (by) setStatus(`${by}님이 저장한 최신 내용`, 'ok');
}

// 잠금이 없을 때 iframe 안 입력을 막는다 (같은 출처라 직접 접근 가능). 스크롤·복사·찾기는 허용.
function installGuard(frame) {
  const win = frame.contentWindow;
  const block = (e) => { if (!guardOn) return; e.preventDefault(); e.stopImmediatePropagation(); nudge(); };
  const allowKey = (e) => ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Escape'].includes(e.key)
    || ((e.ctrlKey || e.metaKey) && ['c', 'f', 'a'].includes(e.key.toLowerCase()));
  win.addEventListener('keydown', (e) => {
    // 문서 안에서 누른 Ctrl+S 도 편집기 자체 '파일로 저장' 대신 서버 저장으로
    if (isSaveKey(e)) return onSaveKey(e);
    if (guardOn && !allowKey(e)) block(e);
  }, true);
  for (const t of ['beforeinput', 'paste', 'cut', 'drop', 'compositionstart']) win.addEventListener(t, block, true);
  win.addEventListener('dblclick', block, true);
}
let nudged = 0;
function nudge() { if (Date.now() - nudged > 3000) { nudged = Date.now(); toast('지금은 보기 모드입니다 — 편집 요청을 눌러 주세요'); } }

async function applyLock() {
  if (file.type !== 'hwp' || !editor) return;
  const holder = presence.users.find((u) => u.uid === presence.lock);
  const was = canWrite;
  // 실시간 서버에 못 붙으면 혼자 편집하게 둔다 (저장 시 서버가 잠금을 다시 확인)
  canWrite = file.role !== 'view' && (presence.lock === me.uid || !connected);
  guardOn = !canWrite;
  $('#save').hidden = !canWrite;
  try { await editor.chrome.set({ menu: canWrite, toolbar: canWrite }); } catch {}
  if (canWrite) {
    banner(null);
    if (!was && presence.users.length > 1) { await reloadHwp(); toast('이제 편집할 수 있습니다', 'ok'); }
  } else if (file.role === 'view') {
    banner('보기 전용으로 공유된 문서입니다. 다른 사람이 저장하면 자동으로 갱신됩니다.');
  } else {
    const asked = presence.requests?.includes(me.uid);
    banner(`${holder ? holder.name : '다른 사람'}님이 편집 중입니다. 저장할 때마다 자동으로 최신 내용으로 바뀝니다.`,
      asked ? '요청함' : '편집 요청', () => { room.send({ type: 'request' }); toast('편집 요청을 보냈습니다'); });
  }
}

async function openHwp() {
  const { createEditor } = await import('/vendor/rhwp-editor/index.js');
  const [mod, res] = await Promise.all([
    createEditor('#hwp', { studioUrl: '/rhwp/', requestTimeoutMs: 120000 }),
    api(`/api/files/${id}/content`),
  ]);
  editor = mod;
  version = +(res.headers.get('X-File-Version') || file.version);
  setLoading('문서를 여는 중…');
  await editor.loadFile(await res.arrayBuffer(), file.name);
  installGuard(editor.element);
  hookFrames();
  doneLoading();
  setStatus('');
  await applyLock();

  // 자동 저장: 마지막 수정 후 5초 동안 손을 떼면 저장 (변경 감지는 문서 변경 번호로)
  let lastSeq = -1, lastChange = 0;
  setInterval(async () => {
    let st;
    try { st = await editor.getDocumentState(); } catch { return; }
    if (st.changeSeq !== lastSeq) { if (lastSeq !== -1 || st.changeSeq > 0) lastChange = Date.now(); lastSeq = st.changeSeq; }
    if (st.dirty !== dirty) { dirty = st.dirty; if (dirty && canWrite) setStatus('수정됨 — 곧 자동 저장'); }
    if (dirty && canWrite && !saving && Date.now() - lastChange >= 5000) saveHwp();
    window.__autosave = { dirty, canWrite, saving, seq: st.changeSeq, idle: Date.now() - lastChange };  // 진단용
  }, 1500);

  $('#save').addEventListener('click', () => saveHwp(true));
  // 나가기 경고는 iframe이 현재 문서 상태를 기준으로 처리한다.
}

// ---------------------------------------------------------------- 공유 (사용자 지정 + 링크)
async function openShare() {
  const d = $('#share-dialog');
  const renderGrants = (list) => {
    $('#grant-list').innerHTML = list.length ? list.map((g) => `
      <li><span class="avatar small" style="--c:var(--accent)">${esc([...g.name].slice(0, 2).join(''))}</span>
        <span class="who"><b>${esc(g.name)}</b> <small>@${esc(g.username)}</small></span>
        <select data-user="${esc(g.username)}"><option value="edit" ${g.role === 'edit' ? 'selected' : ''}>편집 가능</option><option value="view" ${g.role === 'view' ? 'selected' : ''}>보기만</option></select>
        <button type="button" class="icon-btn" data-remove="${esc(g.username)}" title="공유 해제" aria-label="공유 해제">✕</button></li>`).join('')
      : '<li class="none">아직 공유한 사람이 없습니다</li>';
  };
  const renderLink = () => {
    const mode = file.share ? file.share.mode : 'off';
    d.querySelectorAll('#link-mode [data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    $('#link-row').hidden = !file.share;
    $('#share-url').value = file.share ? `${location.origin}/edit?s=${file.share.token}` : '';
  };
  renderLink();
  renderGrants(await api(`/api/files/${id}/grants`));
  d.showModal();

  $('#grant-add').onclick = async () => {
    const u = $('#grant-user').value.trim().toLowerCase();
    if (!u) return;
    try { renderGrants(await api(`/api/files/${id}/grants`, { method: 'POST', body: { username: u, role: $('#grant-role').value } })); $('#grant-user').value = ''; toast(`@${u}님에게 공유했습니다`, 'ok'); }
    catch (e) { toast(e.message, 'err'); }
  };
  $('#grant-user').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#grant-add').click(); } };
  $('#grant-list').onchange = async (e) => {
    const sel = e.target.closest('select[data-user]');
    if (sel) renderGrants(await api(`/api/files/${id}/grants`, { method: 'POST', body: { username: sel.dataset.user, role: sel.value } }));
  };
  $('#grant-list').onclick = async (e) => {
    const b = e.target.closest('[data-remove]');
    if (b) renderGrants(await api(`/api/files/${id}/grants/${encodeURIComponent(b.dataset.remove)}`, { method: 'DELETE' }));
  };
  d.querySelectorAll('#link-mode [data-mode]').forEach((b) => b.onclick = async () => {
    try {
      if (b.dataset.mode === 'off') {
        if (file.share && !confirm('링크 공유를 끌까요? 링크로 들어온 사람은 더 이상 열 수 없습니다.')) return;
        await api(`/api/files/${id}/share`, { method: 'DELETE' }); file.share = null;
      } else {
        file.share = await api(`/api/files/${id}/share`, { method: 'POST', body: { mode: b.dataset.mode } });
      }
      renderLink();
    } catch (e) { toast(e.message, 'err'); }
  });
  $('#share-copy').onclick = async () => { await navigator.clipboard.writeText($('#share-url').value); toast('링크를 복사했습니다', 'ok'); };
}

$('#image-tools-menu').addEventListener('beforetoggle', (event) => {
  if (event.newState !== 'open') return;
  const rect = $('#image-tools').getBoundingClientRect();
  event.currentTarget.style.top = `${rect.bottom + 4}px`;
  event.currentTarget.style.right = `${Math.max(8, Math.min(innerWidth - rect.right, innerWidth - 240))}px`;
});

// ---------------------------------------------------------------- 시작
async function main() {
  const s = params.get('s');
  try {
    if (s) {
      // 링크 공유: 로그인 없이도 열림 (로그인돼 있으면 계정 이름으로 표시)
      setShare(s);
      const token = getToken();
      if (token) {
        try { setSession(token, await api('/api/auth/me')); }
        catch (e) { if (e.status === 401) clearSession(); }
      }
      me = getUser();
      const info = await api(`/api/shared/${s}`);
      id = info.id;
      if (id) void showPreview();
      if (!getToken()) { $('#back').href = '/login'; $('#back').title = '로그인'; }
    } else {
      if (id && getToken()) void showPreview();
      await requireLogin();
      me = getUser();
    }
    if (!id) { location.href = '/'; return; }
    file = await api(`/api/files/${id}`);
  } catch (e) { fail(`파일을 열 수 없습니다: ${e.message}`, e); return; }

  const isImage = file.type === 'image';
  if (isImage) {
    document.body.classList.add('image-editor');
    $('#image-stage').hidden = false;
  } else {
    await askName();
  }
  document.title = `${file.name} — 알오피스`;
  $('#ficon').innerHTML = fileIcon(kindOf(file), file.ext);
  $('#share').hidden = file.role !== 'owner';
  const showShare = () => openShare().catch((e) => toast(e.message, 'err'));
  $('#share').addEventListener('click', showShare);
  if (file.role === 'owner' && params.get('share') === '1') showShare();

  const t = $('#title');
  const base = () => file.name.replace(/\.[^.]+$/, '');
  t.value = base();
  t.readOnly = file.role === 'view';
  t.addEventListener('change', async () => {
    const v = t.value.trim();
    if (!v || v === base()) { t.value = base(); return; }
    try { file = { ...file, ...(await api(`/api/files/${id}`, { method: 'PATCH', body: { name: v } })) }; document.title = `${file.name} — 알오피스`; toast('이름을 바꿨습니다', 'ok'); }
    catch (e) { toast(e.message, 'err'); t.value = base(); }
  });
  t.addEventListener('keydown', (e) => { if (e.key === 'Enter') t.blur(); });

  if (file.role !== 'view') {
    prepareDrive().then((config) => {
      if (!config) return;
      const button = $('#drive-save');
      button.hidden = false;
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await withDriveToken(config, async (token) => {
            if (file.type === 'hwp') {
              if (!editor || saving) return toast('문서를 열거나 저장하는 중입니다. 잠시 뒤 다시 시도해 주세요');
              if (dirty && (!canWrite || !await saveHwp())) return;
            } else if (isImage) {
              if ($('#loading')) return toast('이미지를 여는 중입니다');
              const savedId = imageEditor ? await saveImage() : id;
              if (!savedId) return;
              await saveDrive(savedId, token);
              return;
            } else if (file.editable) {
              if (ooSaving) return toast('저장 중입니다. 잠시 뒤 다시 시도해 주세요');
              if (!await saveNow()) return;
            }
            await saveDrive(id, token);
          });
        } catch (error) { toast(error.message, 'err'); }
        finally { button.disabled = false; }
      });
    }).catch(() => {});
  }

  if (file.type === 'pdf') {
    $('#image-tools').hidden = false;
    const ocr = $('#ocr-open');
    ocr.hidden = false;
    ocr.addEventListener('click', async () => {
      $('#image-tools-menu').hidePopover();
      ocr.disabled = true;
      try {
        const { openOcr } = await import('../features/ocr/ocr.js');
        openOcr({ file });
      } catch { toast('글자 인식을 열 수 없습니다', 'err'); }
      finally { ocr.disabled = false; }
    });
  }

  if (file.type === 'pdf' && getToken()) {
    const exportImages = $('#pdf-image-export');
    exportImages.hidden = false;
    exportImages.addEventListener('click', async () => {
      $('#image-tools-menu').hidePopover();
      exportImages.disabled = true;
      try {
        const { openPdfImageExport } = await import('../features/convert/convert.js');
        openPdfImageExport(file);
      } catch { toast('이미지 내보내기를 열 수 없습니다', 'err'); }
      finally { exportImages.disabled = false; }
    });
  }

  if (file.type === 'pdf' && (file.role === 'owner' || file.role === 'edit')) {
    $('#image-tools').hidden = false;
    for (const [selector, action, label] of [
      ['#pdf-edit', 'openPdfEditor', 'PDF 편집'],
      ['#pdf-organize', 'openPdfOrganizer', '페이지 정리'],
    ]) {
      const control = $(selector);
      control.hidden = false;
      control.addEventListener('click', async () => {
        $('#image-tools-menu').hidePopover();
        control.disabled = true;
        try {
          const tools = await import('../features/pdf-tools/pdf-tools.js');
          await tools[action](file);
        } catch (error) {
          toast(error.status !== undefined || error.name === 'Error' ? error.message : `${label} 열기에 실패했습니다`, 'err');
        }
        finally { control.disabled = false; }
      });
    }
  }

  $('#pdf').hidden = isImage || file.ext === 'pdf';
  $('#pdf').addEventListener('click', async () => {
    const b = $('#pdf'); b.disabled = true;
    try {
      if (file.type === 'hwp' && dirty && canWrite) await saveHwp();
      toast('PDF 만드는 중…');
      await exportAs(id, 'pdf');
    } catch (e) { toast(e.message, 'err'); } finally { b.disabled = false; }
  });

  $('#dl').addEventListener('click', async () => {
    if (file.type === 'hwp' && dirty && canWrite) await saveHwp();
    download(id).catch((e) => toast(e.message, 'err'));
  });

  if (isImage) {
    try { await openImage(); }
    catch (error) { fail(error.message || '이미지를 열 수 없습니다', error); }
    return;
  }

  // 실시간 방 (접속자, 마우스 포인터, HWP 잠금, 저장 알림)
  room = connectRoom(id, async (m) => {
    if (m.type === 'presence') {
      const before = presence.users.length;
      presence = m; renderPeople();
      for (const uid of remoteCursors.keys()) if (!m.users.some((u) => u.uid === uid)) removeRemoteCursor(uid);
      if (before && m.users.length > before) toast(`${m.users[m.users.length - 1].name}님이 들어왔습니다`);
      if (file.type === 'hwp' && m.lock === me.uid && m.requests?.length) {
        const who = m.users.find((u) => u.uid === m.requests[0]);
        banner(`${who?.name || '다른 사람'}님이 편집을 요청했습니다.`, '저장하고 넘기기', async () => {
          if (dirty) await saveHwp(); room.send({ type: 'release' });
        });
      }
      if (file.type === 'hwp' && !(m.lock === me.uid && m.requests?.length)) applyLock();
    } else if (m.type === 'cursor') {
      receiveCursor(m);
    } else if (m.type === 'saved' && file.type === 'hwp' && editor && !canWrite) {
      reloadHwp(m.by).catch(() => {});
    } else if (m.type === 'oo-saved') {
      ooSavedWaiters.splice(0).forEach((r) => r('saved'));
    } else if (m.type === 'renamed') {
      file.name = m.name; if (document.activeElement !== t) t.value = base(); document.title = `${file.name} — 알오피스`;
    }
  }, (on) => {
    cursorOnline = on;
    if (!on) {
      clearTimeout(cursorTimer);
      cursorTimer = 0;
      cursorPointer = pendingCursor = lastCursor = undefined;
      for (const uid of remoteCursors.keys()) removeRemoteCursor(uid);
    }
    clearTimeout(connTimer);
    if (on) connected = true; else connTimer = setTimeout(() => { connected = false; applyLock(); }, 8000);
    $('#conn').classList.toggle('on', on); $('#conn').title = on ? '실시간 연결됨' : '연결 끊김 — 다시 연결 중'; });

  startCursors();

  // 창을 닫거나 다른 페이지로 갈 때는 편집 잠금을 바로 넘긴다 (갑작스러운 끊김만 잠시 유지)
  window.addEventListener('pagehide', (e) => { if (!e.persisted) room.bye(); });

  try {
    if (file.type === 'hwp') await openHwp();
    else await openOnlyOffice();
  } catch (e) { fail(e.message || '편집기를 불러오지 못했습니다', e); }
}

// 검사용 (브라우저 E2E)
window.__edit = { get file() { return file; }, get editor() { return editor; }, get dirty() { return dirty; } };

main();
