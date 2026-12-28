import { api, esc, toast } from '../../shared/common.js';
import { EncryptedPDFError, PDFDocument, PDFName, degrees } from '/vendor/pdf-lib/pdf-lib.mjs';

const mime = 'application/pdf';
const contentPath = (id) => `/api/files/${id}/content`;
const damaged = 'PDF 파일이 손상되었거나 읽을 수 없습니다';
const encrypted = '암호가 걸린 PDF는 편집할 수 없습니다';

async function readPdf(file) {
  const response = await api(contentPath(file.id));
  const bytes = await response.arrayBuffer();
  try {
    const document = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false });
    if (!document.getPageCount()) throw new Error();
    return { document, bytes, version: response.headers.get('X-File-Version') };
  } catch (error) {
    throw new Error(error instanceof EncryptedPDFError || /\bis encrypted\b/i.test(error.message) ? encrypted : damaged, { cause: error });
  }
}

async function pdfBlob(document) {
  try { return new Blob([await document.save({ addDefaultPage: false })], { type: mime }); }
  catch { throw new Error(damaged); }
}

async function uploadPdf(document, name) {
  const form = new FormData();
  form.append('file', await pdfBlob(document), name);
  return api('/api/files/upload', { method: 'POST', body: form, includeShare: false });
}

const pageRotation = (page, angle) => (page.getRotation().angle + angle + 360) % 360;

async function copyPages(target, source, entries) {
  try {
    const pages = await target.copyPages(source, entries.map(({ index }) => index));
    pages.forEach((page, i) => {
      if (entries[i].angle) page.setRotation(degrees(pageRotation(page, entries[i].angle)));
      target.addPage(page);
    });
  } catch { throw new Error(damaged); }
}

async function editedPdf(bytes, source, pages) {
  if (pages.length !== source.getPageCount()) {
    const result = await PDFDocument.create();
    await copyPages(result, source, pages);
    return result;
  }
  try {
    const result = await PDFDocument.load(bytes, { updateMetadata: false });
    const existing = result.getPages();
    // 페이지를 다른 부모 노드에 붙이기 전에 상속 속성을 페이지 자체에 기록한다.
    for (const { node } of existing) {
      for (const attribute of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) {
        const key = PDFName.of(attribute);
        const value = node.getInheritableAttribute(key);
        if (value) node.set(key, value);
      }
    }
    for (let i = existing.length - 1; i >= 0; i--) result.removePage(i);
    for (const { index, angle } of pages) {
      const page = existing[index];
      if (angle) page.setRotation(degrees(pageRotation(page, angle)));
      result.addPage(page);
    }
    return result;
  } catch { throw new Error(damaged); }
}

function button(action, label, icon, extra = '') {
  return `<button type="button" class="btn pdf-action ${extra}" data-pdf="${action}" aria-label="${label}" title="${label}"><b aria-hidden="true">${icon}</b><span>${label}</span></button>`;
}

function modal(id, title, html) {
  const dialog = document.createElement('dialog');
  dialog.id = id;
  dialog.className = 'pdf-dialog';
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `<h3>${title}</h3><fieldset>${html}</fieldset>`;
  dialog.addEventListener('cancel', (event) => {
    if (dialog.querySelector('fieldset').disabled) event.preventDefault();
  });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

async function busy(dialog, action) {
  const controls = dialog.querySelector('fieldset');
  controls.disabled = true;
  try { await action(); }
  catch (error) { toast(error.message, 'err', [], dialog); }
  finally { controls.disabled = false; }
}

export function openPdfMerge(files, onMerged) {
  const order = [...files];
  const dialog = modal('pdf-merge-dialog', 'PDF 합치기', `
    <ol class="pdf-order"></ol>
    <div class="pdf-actions">${button('close', '닫기', '×')}${button('merge', '합치기', '⊕', 'primary')}</div>`);
  const list = dialog.querySelector('ol');

  function render() {
    list.innerHTML = order.map((file, index) => `<li data-index="${index}">
      <span>${esc(file.name)}</span>
      ${button('up', '위로 이동', '↑')}${button('down', '아래로 이동', '↓')}
    </li>`).join('');
    list.firstElementChild.querySelector('[data-pdf="up"]').disabled = true;
    list.lastElementChild.querySelector('[data-pdf="down"]').disabled = true;
  }
  render();

  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.addEventListener('click', (event) => {
    const action = event.target.closest('[data-pdf]')?.dataset.pdf;
    if (action === 'close') dialog.close();
    if (action === 'up' || action === 'down') {
      const index = Number(event.target.closest('li').dataset.index);
      const next = index + (action === 'up' ? -1 : 1);
      [order[index], order[next]] = [order[next], order[index]];
      render();
      const row = list.children[next];
      (row.querySelector(`[data-pdf="${action}"]:enabled`) || row.querySelector('button:enabled')).focus();
    }
    if (action === 'merge') busy(dialog, async () => {
      const merged = await PDFDocument.create();
      for (const file of order) {
        const { document } = await readPdf(file);
        await copyPages(merged, document, document.getPageIndices().map((index) => ({ index })));
      }
      await uploadPdf(merged, '합친 문서.pdf');
      dialog.close();
      toast('PDF를 합쳤습니다', 'ok');
      onMerged();
    });
  });
}

function splitGroups(pages, mode, value) {
  const number = /^[1-9]\d*$/;
  if (mode === 'size') {
    const size = Number(value);
    if (number.test(value) && size < pages.length) {
      return Array.from({ length: Math.ceil(pages.length / size) }, (_, i) => pages.slice(i * size, (i + 1) * size));
    }
    throw new Error('한 파일에 넣을 페이지 수를 전체 페이지 수보다 작게 입력하세요');
  }
  const ranges = value.split(',');
  if (!value || ranges.some((range) => !/^\s*[1-9]\d*(?:\s*-\s*[1-9]\d*)?\s*$/.test(range))) {
    throw new Error('페이지 범위를 1-3,5처럼 입력하세요');
  }
  return ranges.map((range) => {
    const [first, last = first] = range.split('-').map(Number);
    if (last < first || last > pages.length) throw new Error('현재 페이지 순서에 있는 범위를 입력하세요');
    return pages.slice(first - 1, last);
  });
}

async function openPdfPreview(bytes) {
  const pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('/vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  const loading = pdfjs.getDocument({ data: bytes.slice(0), isEvalSupported: false });
  try { return await loading.promise; }
  catch (error) {
    await loading.destroy().catch(() => {});
    throw new Error(error.name === 'PasswordException' ? encrypted : damaged, { cause: error });
  }
}

async function savePdf(file, document, version) {
  await api(contentPath(file.id), {
    method: 'PUT',
    body: await pdfBlob(document),
    headers: version ? { 'X-Base-Version': version } : {},
  });
  location.reload();
}

export async function openPdfEditor(file) {
  const { bytes, version } = await readPdf(file);
  const preview = await openPdfPreview(bytes);
  const dialog = modal('pdf-edit-dialog', 'PDF 편집', `
    <div class="pdf-actions">
      <button type="button" class="btn" data-pdf="previous">이전 페이지</button>
      <span role="status">페이지 불러오는 중…</span>
      <button type="button" class="btn" data-pdf="next">다음 페이지</button>
    </div>
    <label class="pdf-edit-text">추가할 글자
      <input type="text" maxlength="120" aria-describedby="pdf-edit-help" autofocus>
    </label>
    <small id="pdf-edit-help">글자를 입력한 뒤 미리보기에서 넣을 위치를 선택하세요.</small>
    <div class="pdf-edit-preview"><canvas aria-label="PDF 미리보기"></canvas></div>
    <div class="pdf-actions">
      <button type="button" class="btn" data-pdf="center">가운데에 추가</button>
      <button type="button" class="btn" data-pdf="undo">이 페이지에서 실행 취소</button>
      <button type="button" class="btn" data-pdf="close">닫기</button>
      <button type="button" class="btn primary" data-pdf="save">저장</button>
    </div>`);
  const canvas = dialog.querySelector('canvas');
  const text = dialog.querySelector('input');
  const control = (action) => dialog.querySelector(`[data-pdf="${action}"]`);
  const additions = new Map();
  let pageNumber = 1;
  let viewport;
  let background;

  function update() {
    const labels = additions.get(pageNumber) || [];
    control('previous').disabled = !viewport || pageNumber === 1;
    control('next').disabled = !viewport || pageNumber === preview.numPages;
    control('center').disabled = !viewport || !text.value.trim();
    control('undo').disabled = labels.length === 0;
    control('save').disabled = additions.size === 0;
    if (!background) return;
    const context = canvas.getContext('2d');
    context.drawImage(background, 0, 0);
    for (const { image, x, y, width, height } of labels) {
      context.drawImage(image, x, y, width, height);
    }
  }

  async function showPage(number) {
    const page = await preview.getPage(number);
    const natural = page.getViewport({ scale: 1 });
    const nextViewport = natural.clone({ scale: Math.min(560 / natural.width, 680 / natural.height) });
    const nextBackground = document.createElement('canvas');
    nextBackground.width = Math.ceil(nextViewport.width);
    nextBackground.height = Math.ceil(nextViewport.height);
    await page.render({ canvasContext: nextBackground.getContext('2d'), viewport: nextViewport }).promise;
    pageNumber = number;
    viewport = nextViewport;
    background = nextBackground;
    canvas.width = background.width;
    canvas.height = background.height;
    dialog.querySelector('[role="status"]').textContent = `${number} / ${preview.numPages} 페이지`;
    update();
  }

  function addText(x, y, centered = false) {
    const value = text.value.trim();
    if (!viewport || !value || dialog.querySelector('fieldset').disabled) return;
    const image = document.createElement('canvas');
    const context = image.getContext('2d');
    const font = '48px system-ui, sans-serif';
    context.font = font;
    image.width = Math.ceil(context.measureText(value).width) + 8;
    image.height = 64;
    context.font = font;
    context.textBaseline = 'middle';
    context.fillText(value, 4, 32);
    const scale = Math.min(1 / 3, viewport.width / image.width, viewport.height / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    x = Math.max(0, Math.min(x - (centered ? width / 2 : 0), viewport.width - width));
    y = Math.max(0, Math.min(y - (centered ? height / 2 : 0), viewport.height - height));
    const [pdfX, pdfY] = viewport.convertToPdfPoint(x, y + height);
    const [rightX, rightY] = viewport.convertToPdfPoint(x + width, y + height);
    const [topX, topY] = viewport.convertToPdfPoint(x, y);
    const labels = additions.get(pageNumber) || [];
    labels.push({ image, x, y, width, height, pdfX, pdfY,
      pdfWidth: Math.hypot(rightX - pdfX, rightY - pdfY),
      pdfHeight: Math.hypot(topX - pdfX, topY - pdfY), rotation: viewport.rotation });
    additions.set(pageNumber, labels);
    text.value = '';
    update();
  }

  const discard = () => !additions.size || confirm('저장하지 않은 글자 추가를 취소할까요?');
  dialog.addEventListener('cancel', (event) => {
    if (!event.defaultPrevented && !discard()) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    preview.destroy().catch(() => {});
  });
  text.addEventListener('input', update);
  canvas.addEventListener('click', (event) => {
    const bounds = canvas.getBoundingClientRect();
    addText((event.clientX - bounds.left) * canvas.width / bounds.width,
      (event.clientY - bounds.top) * canvas.height / bounds.height);
  });
  control('center').onclick = () => addText(viewport.width / 2, viewport.height / 2, true);
  control('undo').onclick = () => {
    const labels = additions.get(pageNumber);
    labels.pop();
    if (!labels.length) additions.delete(pageNumber);
    update();
  };
  control('previous').onclick = () => busy(dialog, () => showPage(pageNumber - 1));
  control('next').onclick = () => busy(dialog, () => showPage(pageNumber + 1));
  control('close').onclick = () => { if (discard()) dialog.close(); };
  control('save').onclick = () => busy(dialog, async () => {
    const result = await PDFDocument.load(bytes, { updateMetadata: false });
    for (const [number, labels] of additions) {
      const page = result.getPage(number - 1);
      for (const { image, pdfX, pdfY, pdfWidth, pdfHeight, rotation } of labels) {
        // 브라우저 글꼴로 그려 한글도 별도의 PDF 글꼴 없이 저장한다.
        const stamp = await result.embedPng(image.toDataURL());
        page.drawImage(stamp, { x: pdfX, y: pdfY, width: pdfWidth, height: pdfHeight, rotate: degrees(rotation) });
      }
    }
    await savePdf(file, result, version);
  });
  update();
  try {
    dialog.querySelector('fieldset').disabled = true;
    await showPage(1);
    dialog.querySelector('fieldset').disabled = false;
    text.focus();
  } catch {
    dialog.close();
    throw new Error('PDF 미리보기를 표시할 수 없습니다');
  }
}

export async function openPdfOrganizer(file) {
  const { document: source, bytes, version } = await readPdf(file);
  const original = source.getPages();
  let pages = original.map((_, index) => ({ index, angle: 0 }));
  const preview = await openPdfPreview(bytes);

  const dialog = modal('pdf-organize-dialog', '페이지 정리', `
    <div class="pdf-actions">
      ${button('all', '전체 선택', '☑')}${button('left', '왼쪽 회전', '↶')}
      ${button('right', '오른쪽 회전', '↷')}${button('delete', '삭제', '⌫')}
    </div>
    <div class="pdf-grid" aria-label="페이지 미리보기"></div>
    <div class="pdf-actions">
      ${button('extract', '선택한 페이지를 새 PDF로', '⇱')}${button('split', '나누기', '✂')}
      ${button('close', '닫기', '×')}${button('save', '저장', '✓', 'primary')}
    </div>
    <form class="pdf-split" hidden>
      <label>나누는 방법 <select name="mode"><option value="size">묶음 크기</option><option value="ranges">페이지 범위</option></select></label>
      <label><span class="pdf-split-label">한 파일에 넣을 페이지 수</span><input name="value" inputmode="numeric"></label>
      <button type="submit" class="btn pdf-action" aria-label="PDF 나누기" title="PDF 나누기"><b aria-hidden="true">✂</b><span>PDF 나누기</span></button>
    </form>`);
  const grid = dialog.querySelector('.pdf-grid');
  const split = dialog.querySelector('.pdf-split');
  const selected = new Set();
  const cards = new Map();
  let anchor;
  let closed = false;
  let shownPreviewError = false;
  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      renderThumbnail(target);
    }
  }, { root: grid });

  async function renderThumbnail(canvas) {
    try {
      const page = await preview.getPage(Number(canvas.dataset.page) + 1);
      if (closed || !canvas.isConnected) return;
      const viewport = page.getViewport({ scale: 1, rotation: Number(canvas.dataset.angle) });
      const scaled = viewport.clone({ scale: Math.min(120 / viewport.width, 148 / viewport.height) });
      canvas.width = Math.ceil(scaled.width);
      canvas.height = Math.ceil(scaled.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: scaled }).promise;
    } catch {
      if (!closed && canvas.isConnected && !shownPreviewError) {
        shownPreviewError = true;
        toast('일부 페이지의 미리보기를 표시할 수 없습니다', 'err', [], dialog);
      }
    }
  }

  function render() {
    const active = dialog.querySelector(':focus');
    const scroll = grid.scrollTop;
    pages.forEach(({ index, angle }, position) => {
      let card = cards.get(index);
      if (!card) {
        card = document.createElement('div');
        card.className = 'pdf-card';
        card.dataset.index = index;
        card.innerHTML = `
          <button class="pdf-thumbnail" data-pdf="select" type="button"><span></span></button>
          <div class="pdf-actions">${button('previous', '왼쪽으로 이동', '←')}${button('next', '오른쪽으로 이동', '→')}</div>`;
        cards.set(index, card);
      }
      if (grid.children[position] !== card) grid.insertBefore(card, grid.children[position] || null);
      const thumbnail = card.querySelector('.pdf-thumbnail');
      const label = `${position + 1}페이지`;
      thumbnail.setAttribute('aria-label', label);
      thumbnail.title = label;
      thumbnail.setAttribute('aria-pressed', selected.has(index));
      thumbnail.querySelector('span').textContent = label;
      card.querySelector('[data-pdf="previous"]').disabled = position === 0;
      card.querySelector('[data-pdf="next"]').disabled = position === pages.length - 1;
      const rotation = pageRotation(original[index], angle);
      const previous = thumbnail.querySelector('canvas');
      if (previous?.dataset.angle !== String(rotation)) {
        if (previous) { observer.unobserve(previous); previous.remove(); }
        const canvas = document.createElement('canvas');
        canvas.dataset.page = index;
        canvas.dataset.angle = rotation;
        canvas.setAttribute('aria-hidden', 'true');
        thumbnail.prepend(canvas);
        observer.observe(canvas);
      }
    });
    grid.scrollTop = scroll;
    if (active?.isConnected && active !== document.activeElement) {
      (active.disabled ? active.closest('.pdf-card')?.querySelector('.pdf-thumbnail') : active)?.focus({ preventScroll: true });
    }
    for (const action of ['left', 'right', 'delete', 'extract']) {
      dialog.querySelector(`[data-pdf="${action}"]`).disabled = !selected.size;
    }
    dialog.querySelector('[data-pdf="all"]').setAttribute('aria-pressed', selected.size === pages.length);
  }
  render();

  dialog.addEventListener('close', () => {
    closed = true;
    observer.disconnect();
    preview.destroy().catch(() => {});
    dialog.remove();
  }, { once: true });

  const base = file.name.replace(/\.pdf$/i, '');
  async function uploadGroup(entries, suffix) {
    const result = await PDFDocument.create();
    await copyPages(result, source, entries);
    await uploadPdf(result, `${base} (${suffix}).pdf`);
  }

  split.elements.mode.addEventListener('change', () => {
    const ranges = split.elements.mode.value === 'ranges';
    split.querySelector('.pdf-split-label').textContent = ranges ? '페이지 범위 (예: 1-3,5)' : '한 파일에 넣을 페이지 수';
    split.elements.value.inputMode = ranges ? 'text' : 'numeric';
    split.elements.value.value = '';
  });
  let pendingSplit;
  split.addEventListener('submit', (event) => {
    event.preventDefault();
    busy(dialog, async () => {
      const groups = splitGroups(pages, split.elements.mode.value, split.elements.value.value.trim());
      const key = JSON.stringify(groups);
      if (pendingSplit?.key !== key) pendingSplit = { key, uploaded: 0 };
      try {
        while (pendingSplit.uploaded < groups.length) {
          const part = pendingSplit.uploaded;
          await uploadGroup(groups[part], `나누기 ${part + 1}`);
          pendingSplit.uploaded++;
        }
      } catch (error) {
        if (pendingSplit.uploaded) {
          throw new Error(`${pendingSplit.uploaded}개 파일을 저장했습니다. ${error.message}`, { cause: error });
        }
        throw error;
      }
      pendingSplit = null;
      split.hidden = true;
      toast(`PDF를 ${groups.length}개 파일로 나눴습니다`, 'ok', [], dialog);
    });
  });

  dialog.addEventListener('click', (event) => {
    const action = event.target.closest('[data-pdf]')?.dataset.pdf;
    const index = Number(event.target.closest('.pdf-card')?.dataset.index);
    if (action === 'close') dialog.close();
    if (action === 'select') {
      const position = pages.findIndex((entry) => entry.index === index);
      const start = pages.findIndex((entry) => entry.index === anchor);
      if (event.shiftKey && start !== -1) {
        for (const entry of pages.slice(Math.min(start, position), Math.max(start, position) + 1)) selected.add(entry.index);
      } else {
        if (selected.has(index)) selected.delete(index);
        else selected.add(index);
        anchor = index;
      }
    } else if (action === 'all') {
      if (selected.size === pages.length) selected.clear();
      else pages.forEach((entry) => selected.add(entry.index));
    } else if (action === 'left' || action === 'right') {
      for (const entry of pages) {
        if (selected.has(entry.index)) entry.angle = (entry.angle + (action === 'right' ? 90 : 270)) % 360;
      }
    } else if (action === 'delete') {
      if (selected.size === pages.length) return toast('페이지를 한 장 이상 남겨 주세요', 'err', [], dialog);
      for (const key of selected) {
        const card = cards.get(key);
        observer.unobserve(card.querySelector('canvas'));
        card.remove();
        cards.delete(key);
      }
      pages = pages.filter((entry) => !selected.has(entry.index));
      selected.clear();
    } else if (action === 'previous' || action === 'next') {
      const position = pages.findIndex((entry) => entry.index === index);
      const next = position + (action === 'previous' ? -1 : 1);
      [pages[position], pages[next]] = [pages[next], pages[position]];
    } else if (action === 'split') {
      split.hidden = !split.hidden;
      if (!split.hidden) split.elements.value.focus();
      return;
    } else if (action === 'extract') {
      busy(dialog, async () => {
        await uploadGroup(pages.filter((entry) => selected.has(entry.index)), '일부');
        toast('선택한 페이지를 새 PDF로 저장했습니다', 'ok', [], dialog);
      });
      return;
    } else if (action === 'save') {
      busy(dialog, async () => {
        const result = await editedPdf(bytes, source, pages);
        await savePdf(file, result, version);
      });
      return;
    } else return;
    render();
  });
}
