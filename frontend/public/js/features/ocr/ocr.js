import { api, getToken, toast } from '../../shared/common.js';
import { checkedCanvas, pageNumbers, rasterImage } from '../convert/convert.js';

const failure = '글자를 인식하지 못했습니다';
const icons = {
  start: 'M8 5v14l11-7z',
  close: 'M6 6l12 12M18 6 6 18',
  copy: 'M8 8h12v13H8zM4 16V3h12',
  save: 'M5 3h12l3 3v15H4V3zm3 0v6h8V3M8 21v-7h8v7',
  pdf: 'M6 3h8l4 4v14H6zm8 0v5h4M9 12h6m-6 4h6',
};

function button(action, label, primary = false) {
  return `<button type="button" class="btn pdf-action${primary ? ' primary' : ''}" data-ocr="${action}" aria-label="${label}" title="${label}">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[action]}" fill="none" stroke="currentColor" stroke-width="2"/></svg><span>${label}</span>
  </button>`;
}

async function recognize({ langs, pdf, inputs, signal, say }) {
  // The host owns the Tesseract worker even while createWorker is still loading models.
  const host = new Worker(new URL('./ocr-worker.js', import.meta.url), { type: 'module' });
  let prefix = '';
  function request(message) {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const stop = () => finish(reject, signal.reason);
      function finish(callback, value) {
        signal.removeEventListener('abort', stop);
        host.onmessage = host.onerror = null;
        callback(value);
      }
      signal.addEventListener('abort', stop, { once: true });
      host.onerror = (event) => {
        event.preventDefault();
        finish(reject, new Error(failure));
      };
      host.onmessage = ({ data }) => {
        if (data.error) finish(reject, new Error(failure));
        else if (data.ready || data.result) finish(resolve, data.result);
        else if (data.status === 'recognizing text') {
          say(`${prefix}인식 중 ${Math.round(data.progress * 100)}%`);
        } else if (data.status === 'loading language traineddata') {
          say(`언어 모델 불러오는 중 ${Math.round(data.progress * 100)}%`);
        }
      };
      host.postMessage(message);
    });
  }

  try {
    say('글자 인식 준비 중… 첫 실행 시 언어 모델을 내려받습니다 (최대 약 4.5MB).');
    await request({ langs, pdf });
    const text = [];
    let searchable;
    let pdfLib;
    if (pdf) {
      pdfLib = await import('/vendor/pdf-lib/pdf-lib.mjs');
      searchable = await pdfLib.PDFDocument.create();
    }
    for await (const input of inputs) {
      signal.throwIfAborted();
      prefix = input.progress ? `${input.progress} · ` : '';
      say(`${prefix}인식 중 0%`);
      const result = await request({ image: input.image, pdf });
      text.push(`${input.heading || ''}${result.text.trim()}`);
      if (searchable && result.pdf?.length) {
        const source = await pdfLib.PDFDocument.load(result.pdf);
        const [page] = await searchable.copyPages(source, [0]);
        searchable.addPage(page);
      } else searchable = undefined;
    }
    return { text: text.join('\n\n'), searchable };
  } finally {
    host.terminate();
  }
}

async function* pdfInputs(file, range, signal, say) {
  say('PDF를 여는 중…');
  const pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('/vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  const response = await api(`/api/files/${file.id}/content`, { signal });
  const data = await response.arrayBuffer();
  signal.throwIfAborted();
  const loading = pdfjs.getDocument({ data, isEvalSupported: false });
  let destroying;
  const destroy = () => destroying ??= loading.destroy().catch(() => {});
  signal.addEventListener('abort', destroy, { once: true });
  try {
    const pdf = await loading.promise;
    const pages = pageNumbers(range, pdf.numPages);
    for (const [index, number] of pages.entries()) {
      const progress = `페이지 ${index + 1}/${pages.length}`;
      say(`${progress} · 이미지 준비 중…`);
      const page = await pdf.getPage(number);
      signal.throwIfAborted();
      const viewport = page.getViewport({ scale: 200 / 72 });
      const canvas = checkedCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const render = page.render({ canvasContext: canvas.getContext('2d'), viewport, background: '#fff' });
      const stop = () => render.cancel();
      signal.addEventListener('abort', stop, { once: true });
      let image;
      try {
        await render.promise;
        image = await new Promise((resolve) => canvas.toBlob(resolve));
        if (!image) throw new Error(failure);
      } finally {
        signal.removeEventListener('abort', stop);
        canvas.width = 0;
        page.cleanup();
      }
      yield { image, heading: `--- ${number}쪽 ---\n`, progress };
    }
  } finally {
    signal.removeEventListener('abort', destroy);
    await destroy();
  }
}

export function openOcr({ file, image, files, onSaved }) {
  if (document.querySelector('#ocr-dialog')) return;
  const pdf = Boolean(file?.type === 'pdf');
  const sourceName = file?.name || (files?.length === 1 ? files[0].name : '');
  const base = sourceName.replace(/\.[^.]+$/, '') || '글자 인식';
  const dialog = document.createElement('dialog');
  dialog.id = 'ocr-dialog';
  dialog.className = 'pdf-dialog';
  dialog.setAttribute('aria-labelledby', 'ocr-title');
  dialog.innerHTML = `
    <h3 id="ocr-title">글자 인식(OCR)</h3>
    <form>
      <fieldset>
        <label>인식 언어 <select name="language"><option value="kor">한국어+영어</option><option value="eng">영어만</option></select></label>
        ${pdf ? '<label>페이지 범위 <input name="pages" value="전체" placeholder="전체 또는 1-3"></label>' : ''}
      </fieldset>
      <textarea aria-label="인식 결과" spellcheck="false" hidden></textarea>
      <p role="status" hidden></p>
      <div class="pdf-actions">
        ${button('start', '인식 시작', true)}
        ${button('copy', '복사')}
        ${button('save', '텍스트 파일로 저장')}
        ${button('pdf', '검색 가능한 PDF로 저장')}
        ${button('close', '닫기')}
      </div>
    </form>`;
  const form = dialog.querySelector('form');
  const options = form.querySelector('fieldset');
  const output = form.querySelector('textarea');
  const status = form.querySelector('[role="status"]');
  const controls = Object.fromEntries([...form.querySelectorAll('[data-ocr]')].map((el) => [el.dataset.ocr, el]));
  controls.copy.hidden = controls.save.hidden = controls.pdf.hidden = true;
  let controller;
  let searchable;
  let saving = false;

  function say(message = '') {
    status.hidden = !message;
    status.textContent = message;
  }

  function closeLabel(label) {
    controls.close.setAttribute('aria-label', label);
    controls.close.title = controls.close.querySelector('span').textContent = label;
  }

  async function* inputs(signal) {
    if (pdf) yield* pdfInputs(file, form.elements.pages.value, signal, say);
    else if (image) yield { image: await image() };
    else {
      for (const [index, source] of files.entries()) {
        const progress = `파일 ${index + 1}/${files.length}`;
        say(`${progress} · 이미지 준비 중…`);
        const response = await api(`/api/files/${source.id}/content`, { signal });
        const image = await rasterImage(source, await response.blob(), 'image/png', undefined, Infinity, Infinity, true);
        yield { image, heading: `--- ${source.name} ---\n`, progress };
      }
    }
  }

  async function start() {
    if (controller || !output.hidden) return;
    controller = new AbortController();
    const { signal } = controller;
    const langs = form.elements.language.value === 'kor' ? ['kor', 'eng'] : ['eng'];
    options.disabled = controls.start.disabled = true;
    closeLabel('취소');
    controls.close.focus();
    try {
      const result = await recognize({ langs, pdf, inputs: inputs(signal), signal, say });
      signal.throwIfAborted();
      searchable = result.searchable;
      output.value = result.text;
      output.hidden = controls.copy.hidden = false;
      options.hidden = controls.start.hidden = true;
      controls.save.hidden = !getToken();
      controls.pdf.hidden = !searchable || !getToken();
      say(result.text ? '' : '인식한 글자가 없습니다');
      output.focus();
    } catch (error) {
      if (!signal.aborted) say(error.status !== undefined || error.name === 'ConversionError' ? error.message : failure);
    } finally {
      controller = undefined;
      options.disabled = controls.start.disabled = false;
      closeLabel('닫기');
    }
  }

  async function save(asPdf) {
    if (saving) return;
    saving = controls.save.disabled = controls.pdf.disabled = true;
    try {
      const blob = asPdf
        ? new Blob([await searchable.save()], { type: 'application/pdf' })
        : new Blob([output.value], { type: 'text/plain;charset=utf-8' });
      const body = new FormData();
      body.append('file', blob, `${base} (OCR).${asPdf ? 'pdf' : 'txt'}`);
      await api('/api/files/upload', { method: 'POST', body, includeShare: false, timeout: 60000 });
      toast('내 파일에 저장했습니다', 'ok', [], dialog);
      onSaved?.();
    } catch (error) {
      say(error.status !== undefined ? error.message : '파일을 저장하지 못했습니다');
    } finally {
      saving = controls.save.disabled = controls.pdf.disabled = false;
    }
  }

  form.addEventListener('submit', (event) => { event.preventDefault(); start(); });
  controls.start.type = 'submit';
  function close() {
    controller?.abort();
    dialog.close();
  }
  controls.close.addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  controls.copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(output.value);
      say('복사했습니다');
    } catch {
      output.select();
      say('자동으로 복사할 수 없습니다. 선택한 글자를 복사하세요.');
    }
  });
  controls.save.addEventListener('click', () => save(false));
  controls.pdf.addEventListener('click', () => save(true));
  dialog.addEventListener('close', () => {
    controller?.abort();
    dialog.remove();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
}
