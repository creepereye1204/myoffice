import { api, esc, toast } from '../../shared/common.js';
import { EMOTICON_SPEC, emoticonText } from '../image-editor/minipaint-ko.js';
import { makeCanvas, readPhotoshop, withPngDpi } from '../image-editor/image-formats.js';

const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const baseName = (file) => file.name.replace(/\.[^.]+$/, '').trim();
const contentUrl = (file) => `/api/files/${file.id}/content`;
const icons = {
  cancel: 'M6 6l12 12M18 6 6 18',
  save: 'M5 3h12l3 3v15H4V3zm3 0v6h8V3M8 21v-7h8v7',
  zip: 'M12 3v12m-5-5 5 5 5-5M5 16v5h14v-5',
  up: 'M12 19V5m-5 5 5-5 5 5',
  down: 'M12 5v14m-5-5 5 5 5-5',
};

function action(name, label, primary = false) {
  return `<button type="button" class="btn pdf-action${primary ? ' primary' : ''}" data-convert="${name}" aria-label="${label}" title="${label}">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[name]}" style="fill:none;stroke:currentColor;stroke-width:2"/></svg><span>${label}</span>
  </button>`;
}

function conversionDialog(title, fields, saveLabel = '내 파일에 저장', zip = true, onSaved) {
  const dialog = document.createElement('dialog');
  dialog.className = 'pdf-dialog convert-dialog';
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `
    <h3>${title}</h3>
    <form>
      <fieldset class="convert-options">${fields}</fieldset>
      <p class="convert-status" role="status" hidden></p>
      <div class="pdf-actions convert-footer">
        ${action('cancel', '취소')}
        <fieldset>
          ${zip ? action('zip', 'ZIP으로 다운로드') : ''}${saveLabel ? action('save', saveLabel, true) : ''}
        </fieldset>
      </div>
    </form>`;
  const form = dialog.querySelector('form');
  const fieldsets = dialog.querySelectorAll('fieldset');
  const status = dialog.querySelector('[role="status"]');
  const cancel = dialog.querySelector('[data-convert="cancel"]');
  let controller;
  let saved = 0;

  function say(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  function closeSaved(message, kind) {
    dialog.close();
    toast(message, kind);
    onSaved?.();
  }

  function stop() {
    if (controller) {
      controller.abort();
      say('취소하는 중…');
    } else dialog.close();
  }

  async function run(task, message, closeOnSuccess = true) {
    if (controller) return;
    controller = new AbortController();
    const { signal } = controller;
    saved = 0;
    fieldsets.forEach((fieldset) => { fieldset.disabled = true; });
    cancel.focus();
    say(message);
    try {
      await task({
        signal,
        saved: () => { saved++; },
        progress: async (completed, total, verb = '변환 중') => {
          signal.throwIfAborted();
          say(`${verb} ${completed}/${total}`);
          await new Promise((resolve) => setTimeout(resolve, 0));
          signal.throwIfAborted();
        },
      });
      if (saved) closeSaved(`${saved}개 파일을 저장했습니다`, 'ok');
      else if (closeOnSuccess) dialog.close();
      else say('');
    } catch (error) {
      if (signal.aborted) {
        if (saved) closeSaved(`취소했습니다. ${saved}개 파일을 저장했습니다`, 'ok');
        else dialog.close();
      } else {
        const message = error.status !== undefined || error.name === 'ConversionError'
          ? error.message : '변환을 완료하지 못했습니다';
        if (saved) closeSaved(`${saved}개 파일을 저장했습니다. ${message}`, 'err');
        else say(message);
      }
    } finally {
      controller = undefined;
      fieldsets.forEach((fieldset) => { fieldset.disabled = false; });
    }
  }

  form.addEventListener('submit', (event) => event.preventDefault());
  cancel.addEventListener('click', stop);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    stop();
  });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, form, say, run };
}

function conversionError(message) {
  const error = new Error(message);
  error.name = 'ConversionError';
  return error;
}

function connectDestinations({ dialog, form, run }, convert, zipName) {
  for (const button of dialog.querySelectorAll('[data-convert="save"], [data-convert="zip"]')) {
    button.addEventListener('click', () => {
      if (!form.reportValidity()) return;
      run(async (job) => {
        const zip = button.dataset.convert === 'zip';
        const outputs = await convert(job, zip);
        if (zip) await downloadZip(outputs, zipName, job);
        else await saveFiles(outputs, job);
      }, '변환 준비 중…');
    });
  }
}

async function saveFiles(outputs, job) {
  const { maxFileSize, maxFiles, files, used, quota } = await api('/api/workspaces/me', {
    signal: job.signal, includeShare: false,
  });
  if (outputs.some(({ blob }) => blob.size > maxFileSize)) {
    throw conversionError(`파일이 너무 큽니다 (최대 ${maxFileSize / 1048576}MB)`);
  }
  if (files + outputs.length > maxFiles) throw conversionError(`파일 개수 한도(${maxFiles}개)를 넘었습니다`);
  if (used + outputs.reduce((sum, { blob }) => sum + blob.size, 0) > quota) {
    throw conversionError('작업공간 저장 용량을 초과했습니다');
  }
  for (const [index, { name, blob }] of outputs.entries()) {
    await job.progress(index, outputs.length, '저장 중');
    const body = new FormData();
    body.append('file', blob, name);
    // 진행 중인 업로드는 응답을 받아 실제로 저장된 파일 수를 확인한다.
    await api('/api/files/upload', { method: 'POST', body, includeShare: false, timeout: 60000 });
    job.saved();
  }
  job.signal.throwIfAborted();
}

async function downloadZip(outputs, name, job) {
  const entries = [];
  for (const [index, { name, blob }] of outputs.entries()) {
    await job.progress(index, outputs.length, 'ZIP 만드는 중');
    entries.push([name, new Uint8Array(await blob.arrayBuffer())]);
  }
  await job.progress(entries.length, entries.length, 'ZIP 만드는 중');
  const worker = new Worker(new URL('./convert-zip-worker.js', import.meta.url), { type: 'module' });
  let abort;
  try {
    const bytes = await new Promise((resolve, reject) => {
      abort = () => reject(job.signal.reason);
      job.signal.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }) => data ? resolve(data) : reject(conversionError('ZIP 파일을 만들 수 없습니다'));
      worker.onerror = (event) => {
        event.preventDefault();
        reject(conversionError('ZIP 파일을 만들 수 없습니다'));
      };
      worker.postMessage(entries, entries.map(([, bytes]) => bytes.buffer));
    });
    job.signal.throwIfAborted();
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } finally {
    job.signal.removeEventListener('abort', abort);
    worker.terminate();
  }
}

function canvasBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob?.type === type) resolve(blob);
      else reject(conversionError('이 형식으로 이미지를 만들 수 없습니다'));
    }, type, quality);
  });
}

export function checkedCanvas(width, height) {
  if (width < 1 || height < 1 || width > 16384 || height > 16384 || width * height > 32 * 1024 * 1024) {
    throw conversionError('이미지가 너무 큽니다. 최대 크기나 해상도를 낮춰 주세요');
  }
  return makeCanvas(width, height);
}

export async function rasterImage(file, blob, type, quality, maxWidth, maxHeight, opaque = false, fitCanvas = false) {
  let image;
  let url;
  try {
    try {
      if (file.ext === 'psd') image = (await readPhotoshop(blob, false)).layers[0].canvas;
      else if (file.ext === 'svg') {
        url = URL.createObjectURL(blob);
        image = new Image();
        image.src = url;
        await image.decode();
      } else image = await createImageBitmap(blob);
    } catch { throw conversionError(`${file.name} 이미지를 읽을 수 없습니다`); }
    const width = image.naturalWidth ?? image.width;
    const height = image.naturalHeight ?? image.height;
    const scale = Math.min(fitCanvas ? Infinity : 1, maxWidth / width, maxHeight / height);
    const fittedWidth = Math.max(1, Math.floor(width * scale));
    const fittedHeight = Math.max(1, Math.floor(height * scale));
    const canvas = checkedCanvas(fitCanvas ? maxWidth : fittedWidth, fitCanvas ? maxHeight : fittedHeight);
    try {
      const ctx = canvas.getContext('2d');
      if (type === MIME.jpg || opaque) {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(image, Math.floor((canvas.width - fittedWidth) / 2),
        Math.floor((canvas.height - fittedHeight) / 2), fittedWidth, fittedHeight);
      return await canvasBlob(canvas, type, quality);
    } finally { canvas.width = 0; }
  } finally {
    image?.close?.();
    if (url) URL.revokeObjectURL(url);
  }
}

export function openImagesToPdf(files, onSaved) {
  const order = [...files];
  const ui = conversionDialog('이미지 → PDF', `
    <ol class="pdf-order convert-order" aria-label="이미지 순서"></ol>
    <label>페이지 크기 <select name="size">
      <option value="original">원본 크기</option><option value="portrait">A4 세로</option><option value="landscape">A4 가로</option>
    </select></label>`, 'PDF 만들기', false, onSaved);
  const list = ui.dialog.querySelector('ol');

  function render() {
    list.innerHTML = order.map((file) => `<li><div><span>${esc(file.name)}</span>
      ${action('up', '위로 이동')}${action('down', '아래로 이동')}
    </div></li>`).join('');
    list.firstElementChild.querySelector('[data-convert="up"]').disabled = true;
    list.lastElementChild.querySelector('[data-convert="down"]').disabled = true;
  }
  render();
  list.addEventListener('click', (event) => {
    const button = event.target.closest('[data-convert]');
    if (!button) return;
    const index = [...list.children].indexOf(button.closest('li'));
    const next = index + (button.dataset.convert === 'up' ? -1 : 1);
    [order[index], order[next]] = [order[next], order[index]];
    const selector = `[data-convert="${button.dataset.convert}"]:enabled`;
    render();
    const row = list.children[next];
    (row.querySelector(selector) || row.querySelector('button:enabled')).focus();
  });

  connectDestinations(ui, async (job) => {
    const { PDFDocument, PageSizes } = await import('/vendor/pdf-lib/pdf-lib.mjs');
    const pdf = await PDFDocument.create();
    const size = ui.form.elements.size.value;
    for (const [index, file] of order.entries()) {
      await job.progress(index, order.length);
      const response = await api(contentUrl(file), { signal: job.signal });
      const blob = await response.blob();
      const jpeg = file.ext === 'jpg' || file.ext === 'jpeg';
      const png = file.ext === 'png';
      const source = png || jpeg ? blob : await rasterImage(file, blob, MIME.png, undefined, Infinity, Infinity);
      job.signal.throwIfAborted();
      const image = jpeg ? await pdf.embedJpg(await source.arrayBuffer()) : await pdf.embedPng(await source.arrayBuffer());
      if (size === 'original') {
        const { width, height } = image.scale(72 / 96);
        pdf.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
      } else {
        const page = pdf.addPage(size === 'portrait' ? PageSizes.A4 : [...PageSizes.A4].reverse());
        const margin = 24;
        const { width, height } = image.scaleToFit(page.getWidth() - 2 * margin, page.getHeight() - 2 * margin);
        page.drawImage(image, { x: (page.getWidth() - width) / 2, y: (page.getHeight() - height) / 2, width, height });
      }
    }
    await job.progress(order.length, order.length);
    const bytes = await pdf.save({ objectsPerTick: 20 });
    return [{ name: fileName(baseName(order[0]) || '이미지 모음', 'pdf'), blob: new Blob([bytes], { type: 'application/pdf' }) }];
  });
}

function fileName(base, ext, suffix = '') {
  const stem = [...base].slice(0, 119 - ext.length - suffix.length).join('');
  return `${stem}${suffix}.${ext}`;
}

function uniqueName(base, ext, names) {
  let name = fileName(base, ext);
  let counter = 1;
  while (names.has(name.toLowerCase())) {
    name = fileName(base, ext, counter === 1 ? ' (변환)' : ` (변환 ${counter})`);
    counter++;
  }
  names.add(name.toLowerCase());
  return name;
}

export function openEmoticonSet(files) {
  const options = Object.entries(EMOTICON_SPEC.presets).flatMap(([key, spec]) => spec.fit ? [] :
    spec.sizes.map(([w, h], index) => `<option value="${key}:${index}">${esc(spec.label)} · ${w}×${h}</option>`));
  const ui = conversionDialog(emoticonText.setZip, `
    <label>${emoticonText.preset} <select name="preset">${options.join('')}</select></label>
    <p class="hint">${emoticonText.setZipHelp}</p>`, null);
  connectDestinations(ui, async (job) => {
    const [key, index] = ui.form.elements.preset.value.split(':');
    const [width, height] = EMOTICON_SPEC.presets[key].sizes[Number(index)];
    const digits = Math.max(2, String(files.length).length);
    const outputs = [];
    for (const [index, file] of files.entries()) {
      await job.progress(index, files.length);
      const response = await api(contentUrl(file), { signal: job.signal });
      const png = await rasterImage(file, await response.blob(), MIME.png, undefined, width, height, false, true);
      const blob = await withPngDpi(png, EMOTICON_SPEC.dpi);
      outputs.push({ name: `${String(index + 1).padStart(digits, '0')}.png`, blob });
    }
    return outputs;
  }, '이모티콘 세트.zip');
}

export function openImageBatch(files, onSaved) {
  const ui = conversionDialog('형식·크기 변환', `
    <label>형식 <select name="format"><option>PNG</option><option>JPG</option><option>WEBP</option></select></label>
    <div class="convert-fields">
      <label>최대 너비 (픽셀) <input type="number" name="width" min="1" step="1" placeholder="제한 없음"></label>
      <label>최대 높이 (픽셀) <input type="number" name="height" min="1" step="1" placeholder="제한 없음"></label>
    </div>
    <label id="convert-quality" hidden><span>품질 <output>90%</output></span>
      <input name="quality" aria-label="품질" type="range" min="1" max="100" value="90">
    </label>`, '내 파일에 저장', true, onSaved);
  const { format, width, height, quality } = ui.form.elements;
  format.addEventListener('change', () => { ui.dialog.querySelector('#convert-quality').hidden = format.value === 'PNG'; });
  quality.addEventListener('input', () => { ui.dialog.querySelector('output').value = `${quality.value}%`; });
  connectDestinations(ui, async (job, zip) => {
    const ext = format.value.toLowerCase();
    const existing = zip ? [] : await api('/api/files', { signal: job.signal, includeShare: false });
    const names = new Set(existing.map(({ name }) => name.toLowerCase()));
    const outputs = [];
    for (const [index, file] of files.entries()) {
      await job.progress(index, files.length);
      const response = await api(contentUrl(file), { signal: job.signal });
      const blob = await rasterImage(file, await response.blob(), MIME[ext], Number(quality.value) / 100,
        width.valueAsNumber || Infinity, height.valueAsNumber || Infinity);
      outputs.push({ name: uniqueName(baseName(file) || '이미지', ext, names), blob });
    }
    await job.progress(files.length, files.length);
    return outputs;
  }, '변환한 이미지.zip');
}

export function pageNumbers(value, total) {
  if (value.trim() === '전체' || !value.trim()) return Array.from({ length: total }, (_, index) => index + 1);
  const pages = new Set();
  for (const range of value.split(',')) {
    const match = range.match(/^\s*([1-9]\d*)(?:\s*-\s*([1-9]\d*))?\s*$/);
    if (!match) throw conversionError('페이지 범위를 전체 또는 1-3,5처럼 입력하세요');
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (first > last || last > total) throw conversionError(`1~${total}페이지 사이의 범위를 입력하세요`);
    for (let page = first; page <= last; page++) pages.add(page);
  }
  return [...pages];
}

export function openPdfImageExport(file) {
  const ui = conversionDialog('이미지로 내보내기', `
    <div class="convert-fields">
      <label>형식 <select name="format"><option>PNG</option><option>JPG</option></select></label>
      <label>해상도 <select name="dpi"><option value="96">96 dpi</option><option value="150">150 dpi</option><option value="300">300 dpi</option></select></label>
    </div>
    <label>페이지 범위 <input name="pages" placeholder="전체 또는 1-3,5" value="전체"></label>`);
  const { format, dpi, pages } = ui.form.elements;
  const save = ui.dialog.querySelector('[data-convert="save"]');
  const zip = ui.dialog.querySelector('[data-convert="zip"]');
  const base = baseName(file) || 'PDF 이미지';
  let loading;
  let pdf;

  function updateDestinations(showError = false) {
    let count = 0;
    let message = '';
    if (pdf) {
      try { count = pageNumbers(pages.value, pdf.numPages).length; }
      catch (error) { if (showError) message = error.message; }
    }
    save.disabled = !count;
    save.hidden = count > 10;
    zip.hidden = count < 2;
    if (count > 10) message = '11페이지 이상은 ZIP으로 다운로드할 수 있습니다';
    ui.say(message);
  }
  updateDestinations();
  pages.addEventListener('input', () => updateDestinations(true));
  ui.dialog.addEventListener('close', () => loading?.destroy().catch(() => {}), { once: true });
  ui.run(async ({ signal }) => {
    const pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('/vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
    const response = await api(contentUrl(file), { signal });
    const data = await response.arrayBuffer();
    signal.throwIfAborted();
    loading = pdfjs.getDocument({ data, isEvalSupported: false });
    const stop = () => loading.destroy().catch(() => {});
    signal.addEventListener('abort', stop, { once: true });
    try { pdf = await loading.promise; }
    catch (error) {
      throw conversionError(error.name === 'PasswordException' ? '암호가 걸린 PDF는 내보낼 수 없습니다' : 'PDF 파일을 읽을 수 없습니다');
    } finally { signal.removeEventListener('abort', stop); }
  }, 'PDF를 여는 중…', false).then(() => {
    if (pdf && ui.dialog.open) updateDestinations();
  });

  connectDestinations(ui, async (job, download) => {
    const numbers = pageNumbers(pages.value, pdf.numPages);
    if (!download && numbers.length > 10) throw conversionError('한 번에 최대 10페이지까지 내 파일에 저장할 수 있습니다');
    const ext = format.value.toLowerCase();
    const outputs = [];
    for (const [index, number] of numbers.entries()) {
      await job.progress(index, numbers.length);
      const page = await pdf.getPage(number);
      job.signal.throwIfAborted();
      const viewport = page.getViewport({ scale: Number(dpi.value) / 72 });
      const canvas = checkedCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const render = page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#fff' });
      const stop = () => render.cancel();
      job.signal.addEventListener('abort', stop, { once: true });
      try {
        await render.promise;
        const blob = await canvasBlob(canvas, MIME[ext], 0.92);
        outputs.push({ name: fileName(base, ext, `-${number}`), blob });
      } finally {
        job.signal.removeEventListener('abort', stop);
        canvas.width = 0;
        page.cleanup();
      }
    }
    await job.progress(numbers.length, numbers.length);
    return outputs;
  }, `${base}.zip`);
}
