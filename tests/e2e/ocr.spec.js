import { test, expect } from '@playwright/test';
import { api, deleteAccount, newUser, openEditor } from './helpers.js';

async function upload(user, bytes, name, type) {
  const body = new FormData();
  body.append('file', new Blob([Uint8Array.from(bytes)], { type }), name);
  return api(user, '/api/files/upload', { method: 'POST', body });
}

async function editorOcr(page) {
  await page.getByRole('button', { name: '도구', exact: true }).click();
  await page.getByRole('button', { name: '글자 인식(OCR)', exact: true }).click();
  return page.getByRole('dialog', { name: '글자 인식(OCR)' });
}

async function cleanup(user) {
  try {
    const files = await api(user, '/api/files');
    await Promise.all(files.map(({ id }) => api(user, `/api/files/${id}`, { method: 'DELETE' })));
  } finally {
    try { await user.ctx.close(); }
    finally { await deleteAccount(user.user.id); }
  }
}

test('recognizes a canvas image in the editor and from the home selection', async ({ browser }) => {
  const user = await newUser(browser);
  const { page } = user;
  try {
    await page.goto('/');
    const { bytes, korean } = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 330;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = 'black';
      ctx.font = 'bold 96px sans-serif';
      ctx.fillText('HELLO 123', 60, 130);
      const sample = '안녕하세요';
      ctx.font = '96px monospace';
      const fallbackWidth = ctx.measureText(sample).width;
      const korean = ['Noto Sans CJK KR', 'NanumGothic', 'Malgun Gothic', 'Apple SD Gothic Neo'].some((font) => {
        ctx.font = `96px "${font}", monospace`;
        return ctx.measureText(sample).width !== fallbackWidth;
      });
      if (korean) ctx.fillText(sample, 60, 260);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve));
      return { bytes: [...new Uint8Array(await blob.arrayBuffer())], korean };
    });
    const file = await upload(user, bytes, 'OCR 이미지.png', 'image/png');
    await openEditor(page, `id=${file.id}`);
    const dialog = await editorOcr(page);
    await dialog.getByRole('button', { name: '인식 시작' }).click();
    const result = dialog.getByRole('textbox', { name: '인식 결과' });
    await expect(result).toHaveValue(/HELLO/, { timeout: 90_000 });
    if (korean) await expect(result).toHaveValue(/안\s*녕\s*하\s*세\s*요/);
    await dialog.getByRole('button', { name: '닫기', exact: true }).click();

    await page.goto('/');
    await page.getByRole('checkbox', { name: 'OCR 이미지.png 선택' }).check();
    await page.getByRole('button', { name: '글자 인식', exact: true }).click();
    await dialog.getByLabel('인식 언어').selectOption('eng');
    await dialog.getByRole('button', { name: '인식 시작' }).click();
    await dialog.getByRole('button', { name: '취소', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole('button', { name: '글자 인식', exact: true }).click();
    await dialog.getByRole('button', { name: '인식 시작' }).click();
    await expect(dialog.getByRole('textbox', { name: '인식 결과' })).toHaveValue(/--- OCR 이미지\.png ---\s+HELLO/, { timeout: 90_000 });
  } finally {
    await cleanup(user);
  }
});

test('recognizes a PDF page and saves searchable PDF and editable text', async ({ browser }) => {
  const user = await newUser(browser);
  const { page } = user;
  try {
    await page.goto('/');
    const bytes = await page.evaluate(async () => {
      const { PDFDocument, StandardFonts } = await import('/vendor/pdf-lib/pdf-lib.mjs');
      const pdf = await PDFDocument.create();
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      const sheet = pdf.addPage([500, 320]);
      sheet.drawText('OCR TEST 42', { font, size: 48, x: 40, y: 170 });
      return [...await pdf.save()];
    });
    const file = await upload(user, bytes, 'OCR 문서.pdf', 'application/pdf');
    await openEditor(page, `id=${file.id}`);
    const dialog = await editorOcr(page);
    await dialog.getByLabel('페이지 범위').fill('1');
    await dialog.getByRole('button', { name: '인식 시작' }).click();
    const output = dialog.getByRole('textbox', { name: '인식 결과' });
    await expect(output).toHaveValue(/--- 1쪽 ---\s+OCR TEST/, { timeout: 90_000 });

    async function save(label) {
      const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/files/upload' && r.request().method() === 'POST');
      await dialog.getByRole('button', { name: label, exact: true }).click();
      expect((await response).ok()).toBe(true);
    }

    await save('검색 가능한 PDF로 저장');
    await output.fill('OCR TEST 42\n편집한 결과');
    await save('텍스트 파일로 저장');
    const files = await api(user, '/api/files');
    const txt = files.find(({ name }) => name === 'OCR 문서 (OCR).txt');
    expect(txt).toBeDefined();
    expect(await (await api(user, `/api/files/${txt.id}/content`)).text()).toBe('OCR TEST 42\n편집한 결과');

    const searchable = files.find(({ name }) => name === 'OCR 문서 (OCR).pdf');
    expect(searchable).toBeDefined();
    const content = await api(user, `/api/files/${searchable.id}/content`);
    const text = await page.evaluate(async (bytes) => {
      const pdfjs = await import('/vendor/pdfjs/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs';
      const pdf = await pdfjs.getDocument({ data: Uint8Array.from(bytes), isEvalSupported: false }).promise;
      try {
        const sheet = await pdf.getPage(1);
        return (await sheet.getTextContent()).items.map(({ str }) => str).join(' ');
      } finally { await pdf.destroy(); }
    }, [...new Uint8Array(await content.arrayBuffer())]);
    expect(text).toMatch(/OCR\s+TEST/);
  } finally {
    await cleanup(user);
  }
});
