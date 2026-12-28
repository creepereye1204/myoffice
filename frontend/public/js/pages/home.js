import { api, download, exportAs, fileIcon, toast, esc, fmtSize, fmtTime, TYPE_INFO, imageConversions, kindOf, requireLogin, setSession, getToken, logout } from '../shared/common.js';

import { createDesktop, folderIcon } from './desktop.js';

import { importDrive, prepareDrive, saveDrive, withDriveToken } from '../features/drive/drive.js';

const $ = (s) => document.querySelector(s);
let files = [];
let folders = [];
let currentFolder = null;
const wide = matchMedia('(min-width: 900px)');
const viewKey = 'rhwp.file-view';
let desktopPreferred = localStorage.getItem(viewKey) === 'desktop';
let filter = 'all';
let scope = 'mine';
let me;
let drive;
const selection = new Map();
let listRequest = 0;

const CONVERT = {
  word: [['pdf', 'PDF'], ['docx', 'Word (.docx)']],
  cell: [['pdf', 'PDF'], ['xlsx', 'Excel (.xlsx)']],
  slide: [['pdf', 'PDF'], ['pptx', 'PowerPoint (.pptx)']],
  hwp: [['docx', 'Word (.docx)'], ['pdf', 'PDF']],
  pdf: [['docx', 'Word (.docx)']],
};
const ROLE = { edit: '편집 가능', view: '보기만' };

const selectable = (file) => scope === 'mine' || file.type === 'pdf' || file.type === 'image';

function openFile(id, share = false) { location.href = `/edit?id=${id}${share ? '&share=1' : ''}`; }

function folderPath(id) {
  const path = [];
  while (id) {
    const folder = folders.find((item) => item.id === id);
    if (!folder) break;
    path.unshift(folder);
    id = folder.parent;
  }
  return path;
}

function enterFolder(id) {
  for (const [key, entry] of selection) {
    if (entry.scope === 'mine') selection.delete(key);
  }
  currentFolder = id;
  $('#q').value = '';
  filter = 'all';
  syncFilter();
  render();
}

function openEntry(entry) {
  if (entry.isFolder) {
    enterFolder(entry.id);
    ($('#desktop').hidden ? $('#folder-trail').lastElementChild : $('#desktop')).focus();
  } else openFile(entry.id);
}

function syncFilter() {
  document.querySelectorAll('.tabs button').forEach((button) => button.classList.toggle('on', button.dataset.f === filter));
}

function render() {
  const q = $('#q').value.trim().toLowerCase();
  const mine = scope === 'mine';
  const searching = Boolean(q) || filter !== 'all';
  const useDesktop = mine && wide.matches && desktopPreferred && !searching;
  const shown = files.filter((f) => (!mine || searching || f.folder === currentFolder) &&
    (filter === 'all' || kindOf(f) === filter) && (!q || f.name.toLowerCase().includes(q)));
  const shownFolders = mine && filter === 'all' ? folders.filter((folder) => q
    ? folder.name.toLowerCase().includes(q) : folder.parent === currentFolder)
    .sort((a, b) => a.name.localeCompare(b.name, 'ko')) : [];
  $('#file-view').hidden = !mine || !wide.matches;
  $('#file-view').setAttribute('aria-pressed', String(desktopPreferred));
  $('#file-view').title = desktopPreferred ? '보기 방식 · 목록으로 전환' : '보기 방식 · 바탕화면으로 전환';
  $('#new-folder').hidden = !mine;
  $('#folder-trail').hidden = !mine || !currentFolder;
  $('#folder-trail').innerHTML = [{ id: '', name: '홈' }, ...folderPath(currentFolder)]
    .map(({ id, name }, index, path) => `<button data-folder="${id}" ${index === path.length - 1 ? 'aria-current="location"' : ''}>${esc(name)}</button>`).join('<span aria-hidden="true">›</span>');
  $('#desktop').hidden = !useDesktop;
  const toolbar = $('#pdf-selection');
  if (useDesktop && toolbar.previousElementSibling !== $('#desktop')) $('#desktop').after(toolbar);
  if (!useDesktop && toolbar.nextElementSibling !== $('#list')) $('#list').before(toolbar);
  document.body.classList.toggle('desktop-view', useDesktop);
  $('#list').hidden = useDesktop;
  const folderRows = shownFolders.map((folder) => {
    const count = folders.filter((item) => item.parent === folder.id).length + files.filter((file) => file.folder === folder.id).length;
    return `<li class="row folder-row" data-id="${folder.id}">
      <button class="open" data-act="open">${folderIcon}<span class="meta">
        <span class="name">${esc(folder.name)}</span><span class="sub">${count}개 항목${q ? pathHint(folder.parent) : ''}</span></span></button>
      <div class="row-actions"><button class="icon-btn" data-act="menu" title="더보기" aria-label="더보기">${moreIcon}</button></div>
    </li>`;
  }).join('');
  $('#list').innerHTML = useDesktop ? '' : folderRows + shown.map((f) => `
    <li class="row" data-id="${f.id}" ${mine && wide.matches ? 'draggable="true"' : ''}>
      ${selectable(f) ? `<input class="pdf-select" type="checkbox" aria-label="${esc(f.name)} 선택" title="${esc(f.name)} 선택" ${selection.has(f.id) ? 'checked' : ''}>` : ''}
      <button class="open" data-act="open" title="열기">
        ${fileIcon(kindOf(f), f.ext)}
        <span class="meta">
          <span class="name">${esc(f.name)}${f.shared ? ' <span class="badge">공유 중</span>' : ''}${f.role ? ` <span class="badge">${ROLE[f.role]}</span>` : ''}</span>
          <span class="sub">${f.owner ? `${esc(f.owner)} · ` : ''}${TYPE_INFO[kindOf(f)]?.label || ''} · ${fmtSize(f.size)} · ${fmtTime(f.modified)}${f.editable ? '' : ' · 보기 전용'}${mine && searching ? pathHint(f.folder) : ''}</span>
        </span>
      </button>
      <div class="row-actions">
        <button class="icon-btn" data-act="download" title="다운로드" aria-label="다운로드"><svg viewBox="0 0 24 24"><path d="M11 4h2v8.2l3.3-3.3 1.4 1.4L12 16l-5.7-5.7 1.4-1.4 3.3 3.3V4ZM5 18h14v2H5v-2Z"/></svg></button>
        <button class="icon-btn" data-act="menu" title="더보기" aria-label="더보기">${moreIcon}</button>
      </div>
    </li>`).join('');
  desktop.render(useDesktop ? [...shownFolders.map((item) => ({ ...item, isFolder: true })), ...shown] : []);
  renderSelection();
  $('#empty').hidden = useDesktop || shown.length > 0 || shownFolders.length > 0;
  $('#empty').textContent = searching ? '조건에 맞는 항목이 없습니다.'
    : currentFolder && mine ? '폴더가 비어 있습니다.'
    : scope === 'shared' ? '아직 공유받은 파일이 없습니다. 다른 사람이 내 아이디로 공유하면 여기에 나타납니다.'
    : '아직 파일이 없습니다. 새로 만들거나 파일을 올려 보세요.';
}

async function load() {
  const request = ++listRequest;
  try {
    const [result, folderResult] = await Promise.all([
      api(scope === 'shared' ? '/api/shared-with-me' : '/api/files'),
      scope === 'mine' ? api('/api/folders') : Promise.resolve([]),
    ]);
    if (request !== listRequest) return;
    files = result;
    folders = folderResult;
    if (scope === 'mine' && currentFolder && !folders.some((folder) => folder.id === currentFolder)) currentFolder = null;
    for (const [id, entry] of selection) {
      if (entry.scope !== scope) continue;
      const file = entry.file.isFolder
        ? folders.find((folder) => folder.id === id)
        : files.find((f) => f.id === id && selectable(f));
      if (file) entry.file = entry.file.isFolder ? { ...file, isFolder: true } : file;
      else selection.delete(id);
    }
    render();
    if (scope === 'mine') {
      const u = await api('/api/workspaces/me');
      if (request !== listRequest) return;
      $('#usage').textContent = `사용량 ${fmtSize(u.used)} / ${fmtSize(u.quota)} · 파일 ${u.files}개`;
    } else $('#usage').textContent = '';
  } catch (e) { toast(e.message, 'err'); }
}

function renderSelection() {
  $('#pdf-selection').hidden = !selection.size;
  $('#pdf-selection-count').textContent = `${selection.size}개 선택`;
  const chosen = selectedFiles();
  $('#pdf-merge').hidden = chosen.length < 2 || !chosen.every((file) => file.type === 'pdf');
  const images = chosen.length > 0 && chosen.every((file) => file.type === 'image');
  $('#images-to-pdf').hidden = !images;
  $('#image-batch-convert').hidden = !images;
  $('#image-ocr').hidden = !images;
  $('#image-emoticon-set').hidden = !images || chosen.length < 2;
  $('#selection-move').hidden = scope !== 'mine' || !selection.size ||
    [...selection.values()].some((entry) => entry.scope !== 'mine' || entry.file.isFolder);
  desktop.sync(selection);
  desktop.size();
}

function toggleSelection(checkbox) {
  const id = checkbox.closest('.row').dataset.id;
  if (checkbox.checked) selection.set(id, { file: files.find((f) => f.id === id), scope });
  else selection.delete(id);
  renderSelection();
}

$('#list').addEventListener('change', (event) => {
  if (event.target.matches('.pdf-select')) toggleSelection(event.target);
});

let holdTimer;
let heldRow;
$('#list').addEventListener('pointerdown', (event) => {
  heldRow = null;
  const open = event.target.closest('.open');
  const row = open?.closest('.row');
  const checkbox = row?.querySelector('.pdf-select');
  if (event.pointerType !== 'touch' || !checkbox) return;
  clearTimeout(holdTimer);
  holdTimer = setTimeout(() => {
    if (!checkbox.isConnected) return;
    heldRow = row;
    checkbox.checked = !checkbox.checked;
    toggleSelection(checkbox);
  }, 500);
});
for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
  $('#list').addEventListener(type, () => clearTimeout(holdTimer));
}

$('#pdf-clear').addEventListener('click', () => {
  selection.clear();
  for (const checkbox of $('#list').querySelectorAll('.pdf-select:checked')) checkbox.checked = false;
  renderSelection();
});
function selectedFiles() {
  return [...selection.values()].map(({ file }) => file);
}

function showSavedFiles() {
  selection.clear();
  if (scope !== 'mine') setScope('mine');
  else { render(); load(); }
}

function selectionAction(id, type, minimum, open) {
  const button = $(id);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const chosen = selectedFiles();
      if (chosen.length >= minimum && chosen.every((file) => file.type === type)) {
        await open(chosen);
      }
    } catch { toast('도구를 열 수 없습니다', 'err'); }
    finally { button.disabled = false; }
  });
}

selectionAction('#pdf-merge', 'pdf', 2, async (chosen) => {
  const { openPdfMerge } = await import('../features/pdf-tools/pdf-tools.js');
  openPdfMerge(chosen, showSavedFiles);
});
selectionAction('#images-to-pdf', 'image', 1, async (chosen) => {
  const { openImagesToPdf } = await import('../features/convert/convert.js');
  openImagesToPdf(chosen, showSavedFiles);
});
selectionAction('#image-batch-convert', 'image', 1, async (chosen) => {
  const { openImageBatch } = await import('../features/convert/convert.js');
  openImageBatch(chosen, showSavedFiles);
});

selectionAction('#image-emoticon-set', 'image', 2, async (chosen) => {
  const { openEmoticonSet } = await import('../features/convert/convert.js');
  openEmoticonSet(chosen);
});
selectionAction('#image-ocr', 'image', 1, async (chosen) => {
  const { openOcr } = await import('../features/ocr/ocr.js');
  openOcr({ files: chosen, onSaved: showSavedFiles });
});

// ---- 새로 만들기
document.querySelectorAll('.new-card').forEach((b) => b.addEventListener('click', async () => {
  b.disabled = true;
  try {
    const parent = scope === 'mine' ? currentFolder : null;
    const f = await api('/api/files/new', { method: 'POST', body: { type: b.dataset.type } });
    if (parent) await placeFile(f.id, parent);
    openFile(f.id);
  } catch (e) { toast(e.message, 'err'); b.disabled = false; load(); }
}));

// ---- 업로드
async function upload(list) {
  const parent = scope === 'mine' ? currentFolder : null;
  for (const file of list) {
    const fd = new FormData();
    fd.append('file', file);
    toast(`${file.name} 올리는 중…`);
    try {
      const uploaded = await api('/api/files/upload', { method: 'POST', body: fd });
      if (parent) await placeFile(uploaded.id, parent);
      toast(`${file.name} 업로드 완료`, 'ok');
    }
    catch (e) { toast(`${file.name}: ${e.message}`, 'err', [file.name, file.name.replace(/\.[^.]+$/, '')]); }
  }
  if (scope !== 'mine') setScope('mine'); else load();
}
$('#file-input').addEventListener('change', (e) => { upload([...e.target.files]); e.target.value = ''; });
$('#drive-import').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  button.disabled = true;
  try {
    await withDriveToken(drive, async (token) => {
      const file = await importDrive(drive, token);
      if (file) {
        if (scope === 'mine' && currentFolder) await placeFile(file.id, currentFolder);
        openFile(file.id);
      }
    });
  } catch (error) { toast(error.message, 'err'); }
  finally { button.disabled = false; }
});

let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  if (e.dataTransfer?.files.length) upload([...e.dataTransfer.files]);
});

// ---- 목록 동작
function closeMenus() { document.querySelectorAll('.menu.floating').forEach((m) => m.remove()); $('#account-menu').hidden = true; }
document.addEventListener('click', (e) => { if (!e.target.closest('.menu, [data-act="menu"], #account-btn')) closeMenus(); });

const moreIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4Zm0 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4Zm0 7a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z"/></svg>';

function pathHint(id) {
  return ` · ${esc(['홈', ...folderPath(id).map(({ name }) => name)].join(' › '))}`;
}

const patch = (url, body) => api(url, { method: 'PATCH', body });
const placeFile = (id, folder) => patch(`/api/files/${id}/folder`, { folder });
const entryUrl = (entry) => `/api/${entry.isFolder ? 'folders' : 'files'}/${entry.id}`;

async function newFolder() {
  const name = prompt('새 폴더 이름');
  if (name === null) return;
  await api('/api/folders', { method: 'POST', body: { name, parent: currentFolder } });
  await load();
}

async function renameEntry(entry) {
  const base = entry.isFolder ? entry.name : entry.name.replace(/\.[^.]+$/, '');
  const name = prompt('새 이름', base);
  if (name === null || name === base) return;
  await patch(entryUrl(entry), { name });
  await load();
}

function desktopDeleteTargets(entry) {
  if (entry && !selection.has(entry.id)) return [entry];
  return [...selection.values()].filter((item) => item.scope === 'mine').map(({ file }) => file);
}

async function deleteEntries(entries) {
  if (!entries.length) return;
  const label = entries.length === 1 ? `"${entries[0].name}"을(를)` : `선택한 ${entries.length}개 항목을`;
  if (!confirm(`${label} 삭제할까요? 되돌릴 수 없습니다.`)) return;
  await desktop.flush(entries.map(({ id }) => id));
  const results = await Promise.allSettled(entries.map((entry) => api(entryUrl(entry), { method: 'DELETE' })));
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) toast(failure.reason.message, 'err');
  else toast('삭제했습니다');
  await load();
}

const moveDialog = $('#move-dialog');
moveDialog.addEventListener('cancel', (event) => {
  if ($('#move-apply').disabled) event.preventDefault();
});
let moveEntries = [];
function moveTargets(entry) {
  if (entry.isFolder || !selection.has(entry.id)) return [entry];
  return [...selection.values()]
    .filter((item) => item.scope === 'mine' && !item.file.isFolder)
    .map(({ file }) => file);
}

async function moveItems(entries, parent) {
  await desktop.flush(entries.map(({ id }) => id));
  const results = await Promise.allSettled(entries.map((entry) => entry.isFolder
    ? patch(entryUrl(entry), { parent }) : placeFile(entry.id, parent)));
  const remaining = entries.filter((entry, i) => {
    if (results[i].status === 'rejected') return true;
    selection.delete(entry.id);
    return false;
  });
  const failure = results.find((result) => result.status === 'rejected');
  return { remaining, failure };
}

function openMove(entries) {
  moveEntries = entries;
  const moving = new Set(entries.filter((entry) => entry.isFolder).map(({ id }) => id));
  const tree = (parent) => folders.filter((folder) => folder.parent === parent && !moving.has(folder.id))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'))
    .map((folder) => `<li><label><input type="radio" name="destination" value="${folder.id}"> ${folderIcon} ${esc(folder.name)}</label>${tree(folder.id)}</li>`).join('');
  $('#move-tree').innerHTML = `<ul><li><label><input type="radio" name="destination" value="" checked> ${folderIcon} 홈</label><ul>${tree(null)}</ul></li></ul>`;
  $('#move-error').hidden = true;
  moveDialog.showModal();
}

moveDialog.querySelector('form').addEventListener('submit', async (event) => {
  const button = $('#move-apply');
  if (!button.disabled && event.submitter?.value === 'cancel') return;
  event.preventDefault();
  if (button.disabled) return;
  const parent = new FormData(event.currentTarget).get('destination') || null;
  button.disabled = true;
  const { remaining, failure } = await moveItems(moveEntries, parent);
  moveEntries = remaining;
  if (failure) {
    $('#move-error').textContent = failure.reason.message;
    $('#move-error').hidden = false;
  } else {
    moveDialog.close();
    toast('이동했습니다');
  }
  button.disabled = false;
  await load();
});

function showMenu(items, x, y, alignRight = false) {
  closeMenus();
  const menu = document.createElement('div');
  menu.className = 'menu floating file-menu';
  for (const [label, action, id] of items) {
    const button = document.createElement('button');
    button.textContent = label;
    button.dataset.m = id || '';
    if (id === 'delete') button.className = 'danger';
    if (id?.startsWith('conv-')) {
      button.dataset.m = 'conv';
      button.dataset.to = id.slice(5);
    }
    button.onclick = () => {
      closeMenus();
      menuAnchor?.focus({ preventScroll: true });
      Promise.resolve().then(action).catch((error) => toast(error.message, 'err'));
    };
    menu.append(button);
  }
  document.body.append(menu);
  menu.style.left = `${Math.max(4, Math.min(alignRight ? x - menu.offsetWidth : x, innerWidth - menu.offsetWidth - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
  menu.firstElementChild?.focus({ preventScroll: true });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeMenus();
      menuAnchor?.focus({ preventScroll: true });
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? event.target.nextElementSibling : event.target.previousElementSibling;
      next?.focus();
    }
  });
}

let menuAnchor;
function entryMenu(entry, x, y, desktopMode = false) {
  menuAnchor = document.activeElement;
  const items = [['열기', () => openEntry(entry), 'open']];
  const mine = scope === 'mine';
  if (mine) {
    items.push(['이름 바꾸기', () => renameEntry(entry), 'rename'],
      ['폴더로 이동…', () => openMove(moveTargets(entry)), 'move']);
  }
  if (!entry.isFolder) {
    if (desktopMode && mine) items.push(['공유', () => openFile(entry.id, true), 'share']);
    items.push(['다운로드', () => download(entry.id), 'download']);
    if (!desktopMode) {
      const image = entry.type === 'image';
      const formats = image ? imageConversions(entry.ext) : [];
      const copies = image ? formats.map((to) => [to, to.toUpperCase()]) : CONVERT[entry.type] || [];
      if (drive && (mine || entry.role === 'edit')) {
        items.push(['Google 드라이브에 저장', () => withDriveToken(drive, (token) => saveDrive(entry.id, token)), 'drive']);
      }
      if (!image && entry.ext !== 'pdf') items.push(['PDF로 다운로드', () => exportAs(entry.id, 'pdf'), 'pdf']);
      for (const to of formats) items.push([`${to.toUpperCase()}로 다운로드`, () => exportAs(entry.id, to), 'export']);
      if (mine) {
        for (const [to, label] of copies.filter(([to]) => to !== entry.ext)) {
          items.push([`${label} 사본 만들기`, async () => {
            toast('변환 중…');
            const file = await api(`/api/files/${entry.id}/convert`, { method: 'POST', body: { to } });
            toast(`${file.name} 생성됨`, 'ok');
            await load();
          }, `conv-${to}`]);
        }
      }
    }
  }
  if (mine) items.push(['삭제', () => deleteEntries(desktopMode ? desktopDeleteTargets(entry) : [entry]), 'delete']);
  showMenu(items, x, y, !desktopMode);
}

const desktop = createDesktop({
  select(entries, additive, toggle) {
    if (!additive) selection.clear();
    for (const entry of entries) {
      if (additive && toggle && selection.has(entry.id)) selection.delete(entry.id);
      else selection.set(entry.id, { file: entry, scope });
    }
    renderSelection();
  },
  open: openEntry,
  positioned(entry, pos) {
    const item = (entry.isFolder ? folders : files).find(({ id }) => id === entry.id);
    if (item) item.pos = pos;
  },
  remove(entry) {
    deleteEntries(desktopDeleteTargets(entry)).catch((error) => toast(error.message, 'err'));
  },
  menu(entry, x, y) {
    if (entry) return entryMenu(entry, x, y, true);
    menuAnchor = document.activeElement;
    showMenu([
      ['새 폴더', newFolder, 'new-folder'],
      ['새로 만들기 ▸', () => showMenu([...document.querySelectorAll('.new-card')].map((card) =>
        [card.querySelector('.t').textContent, () => card.click()]), x, y), 'new'],
      ['정렬하여 맞추기', () => desktop.arrange(), 'arrange'],
    ], x, y);
  },
});

$('#list').addEventListener('click', (event) => {
  const button = event.target.closest('[data-act]');
  if (!button) return;
  const row = button.closest('.row');
  const entry = row.classList.contains('folder-row')
    ? { ...folders.find(({ id }) => id === row.dataset.id), isFolder: true }
    : files.find(({ id }) => id === row.dataset.id);
  const action = button.dataset.act;
  if (action === 'open') {
    if (heldRow === row && event.detail) { heldRow = null; return; }
    openEntry(entry);
  } else if (action === 'download') download(entry.id).catch((error) => toast(error.message, 'err'));
  else {
    const rect = button.getBoundingClientRect();
    entryMenu(entry, rect.right, rect.bottom + 4);
  }
});

let draggedFile;
function clearDrop() {
  $('#list .folder-drop')?.classList.remove('folder-drop');
}
$('#list').addEventListener('dragstart', (event) => {
  draggedFile = event.target.closest('.row[draggable=true]')?.dataset.id;
  if (!draggedFile) return;
  event.dataTransfer.setData('text/plain', draggedFile);
  event.dataTransfer.effectAllowed = 'move';
});
$('#list').addEventListener('dragover', (event) => {
  clearDrop();
  const row = event.target.closest('.folder-row');
  if (!draggedFile || !row) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  row.classList.add('folder-drop');
});
$('#list').addEventListener('dragleave', (event) => {
  if (!event.target.closest('.folder-row')?.contains(event.relatedTarget)) clearDrop();
});
$('#list').addEventListener('dragend', () => { draggedFile = null; clearDrop(); });
$('#list').addEventListener('drop', async (event) => {
  const folder = event.target.closest('.folder-row')?.dataset.id;
  if (!folder || !draggedFile) return;
  event.preventDefault();
  const id = draggedFile;
  draggedFile = null;
  clearDrop();
  try {
    const { failure } = await moveItems(moveTargets({ id }), folder);
    if (failure) toast(failure.reason.message, 'err');
    await load();
  } catch (error) { toast(error.message, 'err'); }
});

$('#folder-trail').addEventListener('click', (event) => {
  const button = event.target.closest('[data-folder]');
  if (!button) return;
  enterFolder(button.dataset.folder || null);
  $('#folder-trail').lastElementChild.focus();
});
$('#new-folder').addEventListener('click', () => newFolder().catch((error) => toast(error.message, 'err')));
$('#selection-move').addEventListener('click', () => openMove(selectedFiles()));
$('#file-view').addEventListener('click', () => {
  desktopPreferred = !desktopPreferred;
  localStorage.setItem(viewKey, desktopPreferred ? 'desktop' : 'list');
  if (desktopPreferred) {
    filter = 'all';
    $('#q').value = '';
    syncFilter();
  }
  render();
});
wide.addEventListener('change', render);
let lastWidth = innerWidth;
window.addEventListener('resize', () => {
  if (!$('#desktop').hidden && lastWidth !== innerWidth) render();
  else desktop.size();
  lastWidth = innerWidth;
});

// ---- 범위/필터/검색
function setScope(s) {
  scope = s;
  document.querySelectorAll('[data-scope]').forEach((x) => x.classList.toggle('on', x.dataset.scope === s));
  files = []; folders = []; render(); load();
}
document.querySelectorAll('[data-scope]').forEach((b) => b.addEventListener('click', () => setScope(b.dataset.scope)));
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('on', x === b));
  filter = b.dataset.f; render();
}));
$('#q').addEventListener('input', render);

// ---- 계정 메뉴
function showMe() {
  $('#me-name').textContent = me.name;
  $('#me-avatar').textContent = [...me.name].slice(0, /^[가-힣]/.test(me.name) ? 2 : 1).join('').toUpperCase();
  $('#me-id').textContent = `@${me.username}`;
  $('#admin-link').hidden = !me.isAdmin;
}
$('#account-btn').addEventListener('click', () => { const m = $('#account-menu'); m.hidden = !m.hidden; });
$('#account-menu').addEventListener('click', async (e) => {
  const a = e.target.closest('[data-a]')?.dataset.a;
  if (!a) return;
  $('#account-menu').hidden = true;
  if (a === 'logout') return logout();
  if (a === 'password') { $('#pw-form').reset(); $('#pw-dialog').showModal(); }
  if (a === 'name') {
    const n = prompt('새 이름 (함께 편집할 때 보입니다)', me.name);
    if (n && n.trim() && n !== me.name) {
      try { me = await api('/api/auth/me', { method: 'PATCH', body: { name: n } }); setSession(getToken(), me); showMe(); toast('이름을 바꿨습니다', 'ok'); }
      catch (er) { toast(er.message, 'err'); }
    }
  }
});
$('#pw-dialog').addEventListener('close', async () => {
  if ($('#pw-dialog').returnValue !== 'ok') return;
  try {
    const { token } = await api('/api/auth/password', { method: 'POST', body: { old: $('#pw-old').value, new: $('#pw-new').value } });
    setSession(token, me);
    toast('비밀번호를 바꿨습니다. 다른 기기는 로그아웃됩니다', 'ok');
  } catch (er) { toast(er.message, 'err'); }
});

// 편집기 파일 미리 받기 (유휴 시간에) — 처음 여는 속도 개선
const HWP_FONTS = [
  '/rhwp/ext-fonts/gh/projectnoonnu/noonfonts_2104@1.0/HANBatang.woff.ttf',
  '/rhwp/ext-fonts/gh/projectnoonnu/noonfonts_four@1.0/HCRDotum.woff.ttf',
  '/rhwp/fonts/RHWPOldHangul-Regular.woff2.ttf',
  '/rhwp/fonts/NotoSansKR-Bold.woff2.ttf', '/rhwp/fonts/NotoSerifKR-Bold.woff2.ttf',
  '/rhwp/fonts/NotoSerifKR-Regular.woff2.ttf', '/rhwp/fonts/NotoSansKR-ExtraLight.woff2.ttf',
];
function prefetch(href, as) {
  if (document.querySelector(`link[href="${href}"]`)) return;
  const l = document.createElement('link'); l.rel = 'prefetch'; l.href = href; if (as) l.as = as;
  document.head.appendChild(l);
}
// 워드·엑셀·파워포인트(한셀·한쇼) 편집기 본체 — 경로에 버전이 들어 있어 api.js 에서 알아낸다
const OO_COMMON = ['sdkjs/common/AllFonts.js', 'sdkjs/common/libfont/engine/fonts.js', 'sdkjs/common/libfont/engine/fonts.wasm',
  'sdkjs/common/Charts/ChartStyles.js', 'sdkjs/common/Images/fonts_thumbnail_ea.png.bin', 'sdkjs/common/spell/spell/spell.js',
  'web-apps/apps/common/main/resources/alphabetletters/qwertyletters.json', 'plugins.json',
  'sdkjs/cell/css/main.css', 'sdkjs/slide/themes//themes.js',
  // 새 문서 기본 글꼴 (맑은 고딕 계열) + 파워포인트 기본 테마 글꼴
  ...['063', '064', '098', '096', '097', '104', '103', '004', '101', '016', '014'].map((n) => `fonts/${n}`)];
const OO_APPS = [['word', 'documenteditor'], ['cell', 'spreadsheeteditor'], ['slide', 'presentationeditor']];
async function warmOffice() {
  const js = await (await fetch('/office/web-apps/apps/api/documents/api.js')).text();
  const ver = js.match(/\d+\.\d+\.\d+-[0-9a-f]{16,}/)?.[0];
  if (!ver) return;
  const base = `/office/${ver}/`;
  for (const p of OO_COMMON) prefetch(base + p);
  for (const [sdk, app] of OO_APPS) {
    for (const p of [`sdkjs/${sdk}/sdk-all-min.js`, `sdkjs/${sdk}/sdk-all.js`, `web-apps/apps/${app}/main/app.js`,
      `web-apps/apps/${app}/main/resources/css/app.css`, `web-apps/apps/${app}/main/code.js`]) prefetch(base + p);
  }
}
async function warmEditors() {
  if (navigator.connection?.saveData) return;
  warmOffice().catch(() => {});
  try {
    const html = await (await fetch('/rhwp/index.html')).text();
    for (const m of html.matchAll(/(?:src|href)="(\/rhwp\/assets\/[^"]+)"/g)) prefetch(m[1]);
    prefetch('/rhwp/assets/rhwp_bg-CjDYAjgF.wasm');
    // 한글 문서가 거의 항상 쓰는 글꼴 (함초롬, Noto) — 한 번 받으면 1년 캐시
    for (const f of HWP_FONTS) prefetch(f);
  } catch {}
}

(async () => {
  me = await requireLogin();
  showMe();
  prepareDrive().then((config) => {
    drive = config;
    $('#drive-import').hidden = !drive;
  }).catch(() => {});
  load();
  window.addEventListener('pageshow', (e) => { if (e.persisted) load(); });
  (window.requestIdleCallback || ((f) => setTimeout(f, 1500)))(warmEditors);
})();
