import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { unzipSync } from '../../frontend/public/vendor/fflate/fflate.mjs';
import { api, newUser, noErrors, openEditor } from './helpers.js';

const conversionTest = test.extend({
  workspace: async ({ browser }, use) => {
    const user = await newUser(browser);
    const names = new Set();
    try {
      await user.page.goto('/');
      await use({ ...user, names });
    } finally {
      try {
        const files = await api(user, '/api/files');
        await Promise.all(files.filter(({ name }) => names.has(name))
          .map(({ id }) => api(user, `/api/files/${id}`, { method: 'DELETE' })));
      } finally { await user.ctx.close(); }
    }
  },
});

async function upload(user, name, type, bytes) {
  const body = new FormData();
  body.append('file', new Blob([Uint8Array.from(bytes)], { type }), name);
  user.names.add(name);
  return api(user, '/api/files/upload', { method: 'POST', body });
}

async function selectPngs(user) {
  const { page } = user;
  for (const [index, name] of ['첫 이미지.png', '둘째 이미지.png'].entries()) {
    const bytes = await page.evaluate(async (index) => {
      const canvas = document.createElement('canvas');
      canvas.width = 32 + index * 16;
      canvas.height = 24;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = index ? '#2563eb' : '#ef4444';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      return [...new Uint8Array(await blob.arrayBuffer())];
    }, index);
    await upload(user, name, 'image/png', bytes);
  }
  await page.reload();
  await page.getByRole('checkbox', { name: '첫 이미지.png 선택' }).check();
  await page.getByRole('checkbox', { name: '둘째 이미지.png 선택' }).check();
}

conversionTest('이미지 두 장을 페이지 순서대로 PDF에 저장', async ({ workspace }) => {
  const { page, names } = workspace;
  await selectPngs(workspace);
  await page.getByRole('button', { name: '이미지 → PDF', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '이미지 → PDF' });
  await dialog.getByRole('button', { name: '위로 이동' }).last().click();
  names.add('둘째 이미지.pdf');
  await dialog.getByRole('button', { name: 'PDF 만들기' }).click();
  await expect(dialog).toHaveCount(0);
  const files = await api(workspace, '/api/files');
  const result = files.find(({ name }) => name === '둘째 이미지.pdf');
  expect(result).toBeTruthy();
  const response = await api(workspace, `/api/files/${result.id}/content`);
  const widths = await page.evaluate(async (bytes) => {
    const { PDFDocument } = await import('/vendor/pdf-lib/pdf-lib.mjs');
    const pdf = await PDFDocument.load(Uint8Array.from(bytes));
    return pdf.getPages().map((sheet) => sheet.getWidth());
  }, [...new Uint8Array(await response.arrayBuffer())]);
  expect(widths).toEqual([36, 24]);

  await page.getByRole('checkbox', { name: '둘째 이미지.pdf 선택' }).check();
  await page.getByRole('checkbox', { name: '첫 이미지.png 선택' }).check();
  await expect(page.getByRole('button', { name: '이미지 → PDF', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: '형식·크기 변환' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'PDF 합치기' })).toBeHidden();
  await expect(page.getByRole('button', { name: '선택 해제' })).toBeVisible();
  noErrors(workspace.errors);
});

conversionTest('PDF의 첫 두 페이지를 새 PNG 파일로 저장', async ({ workspace }) => {
  const { page, names } = workspace;
  const bytes = await page.evaluate(async () => {
    const { PDFDocument } = await import('/vendor/pdf-lib/pdf-lib.mjs');
    const pdf = await PDFDocument.create();
    for (let index = 0; index < 3; index++) {
      const sheet = pdf.addPage([144, 144]);
      sheet.drawRectangle({ x: 10 + index, y: 10, width: 50, height: 50 });
    }
    return [...await pdf.save()];
  });
  const pdf = await upload(workspace, '세 페이지.pdf', 'application/pdf', bytes);
  await openEditor(page, `id=${pdf.id}`);
  await page.getByRole('button', { name: '도구', exact: true }).click();
  await page.getByRole('button', { name: '이미지로 내보내기' }).click();
  const dialog = page.getByRole('dialog', { name: '이미지로 내보내기' });
  const range = dialog.getByLabel('페이지 범위');
  await expect(range).toBeEnabled();
  await range.fill('1-2');
  await expect(dialog.getByRole('button', { name: 'ZIP으로 다운로드' })).toBeVisible();
  const expected = ['세 페이지-1.png', '세 페이지-2.png'];
  expected.forEach((name) => names.add(name));
  await dialog.getByRole('button', { name: '내 파일에 저장' }).click();
  await expect(dialog).toHaveCount(0);
  const files = await api(workspace, '/api/files');
  expect(files.filter(({ ext }) => ext === 'png').map(({ name }) => name).sort()).toEqual(expected);
  noErrors(workspace.errors);
});

conversionTest('390px 화면에서 이미지 두 장을 JPG로 변환해 ZIP 다운로드', async ({ workspace }) => {
  const { page } = workspace;
  await page.setViewportSize({ width: 390, height: 844 });
  await selectPngs(workspace);
  await page.getByRole('button', { name: '형식·크기 변환' }).click();
  const dialog = page.getByRole('dialog', { name: '형식·크기 변환' });
  const box = await dialog.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await dialog.getByLabel('형식').selectOption('JPG');
  await dialog.getByLabel('최대 너비 (픽셀)').fill('16');
  await expect(dialog.getByRole('slider', { name: '품질' })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: 'ZIP으로 다운로드' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('변환한 이미지.zip');
  const entries = unzipSync(await readFile(await download.path()));
  expect(Object.keys(entries).sort()).toEqual(['둘째 이미지.jpg', '첫 이미지.jpg']);
  for (const bytes of Object.values(entries)) {
    expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const width = await page.evaluate(async (bytes) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/jpeg' }));
      const width = image.width;
      image.close();
      return width;
    }, [...bytes]);
    expect(width).toBe(16);
  }
  noErrors(workspace.errors);
});
