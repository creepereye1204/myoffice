import { test, expect } from '@playwright/test';
import { api, newUser, noErrors, openEditor } from './helpers.js';

async function makePdf(page, widths) {
  return page.evaluate(async (widths) => {
    const { PDFDocument } = await import('/vendor/pdf-lib/pdf-lib.mjs');
    const doc = await PDFDocument.create();
    for (const width of widths) {
      const sheet = doc.addPage([width, 300]);
      sheet.drawRectangle({ x: 10, y: 10, width: 50, height: 50 });
    }
    return [...await doc.save()];
  }, widths);
}

async function uploadPdf(user, name, widths) {
  const bytes = await makePdf(user.page, widths);
  const body = new FormData();
  body.append('file', new Blob([Uint8Array.from(bytes)], { type: 'application/pdf' }), name);
  return api(user, '/api/files/upload', { method: 'POST', body });
}

async function readPages(user, id) {
  const response = await api(user, `/api/files/${id}/content`);
  return user.page.evaluate(async (bytes) => {
    const { PDFDocument } = await import('/vendor/pdf-lib/pdf-lib.mjs');
    const doc = await PDFDocument.load(Uint8Array.from(bytes));
    return doc.getPages().map((page) => [page.getWidth(), page.getRotation().angle]);
  }, [...new Uint8Array(await response.arrayBuffer())]);
}

async function captureUpload(page, action) {
  const upload = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/files/upload' && response.request().method() === 'POST');
  await action();
  const response = await upload;
  expect(response.ok()).toBe(true);
  return response.json();
}

test('merge, organize, and extract PDF pages in the browser', async ({ browser }) => {
  const user = await newUser(browser);
  const { page, ctx, errors } = user;
  try {
    await page.goto('/');
    const first = await uploadPdf(user, '첫 문서.pdf', [200, 210, 220]);
    const second = await uploadPdf(user, '둘째 문서.pdf', [300, 310]);
    await page.reload();
    await page.getByRole('checkbox', { name: '둘째 문서.pdf 선택' }).check();
    await page.getByRole('checkbox', { name: '첫 문서.pdf 선택' }).check();
    await page.getByRole('button', { name: 'PDF 합치기', exact: true }).click();
    const merge = page.getByRole('dialog', { name: 'PDF 합치기' });
    await expect(merge.locator('li').first()).toContainText('둘째 문서.pdf');
    await merge.getByRole('button', { name: '위로 이동' }).last().click();
    const combined = await captureUpload(page, () => merge.getByRole('button', { name: '합치기', exact: true }).click());
    expect(combined.name).toBe('합친 문서.pdf');
    expect(await readPages(user, combined.id)).toEqual([[200, 0], [210, 0], [220, 0], [300, 0], [310, 0]]);

    await openEditor(page, `id=${first.id}`);
    const organize = page.getByRole('dialog', { name: '페이지 정리' });
    async function openOrganizer() {
      await page.getByRole('button', { name: '도구', exact: true }).click();
      await page.getByRole('button', { name: '페이지 정리', exact: true }).click();
      await expect(organize.locator('canvas[width]').first()).toBeVisible();
    }
    await openOrganizer();
    await organize.getByRole('button', { name: '2페이지', exact: true }).click();
    await organize.getByRole('button', { name: '삭제', exact: true }).click();
    await organize.getByRole('button', { name: '1페이지', exact: true }).click();
    await organize.getByRole('button', { name: '오른쪽 회전' }).click();
    const put = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/files/${first.id}/content` && response.request().method() === 'PUT');
    const reload = page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame() });
    await organize.getByRole('button', { name: '저장', exact: true }).click();
    expect((await put).ok()).toBe(true);
    await reload;
    await expect(page.locator('#loading')).toHaveCount(0, { timeout: 120_000 });
    expect(await readPages(user, first.id)).toEqual([[200, 90], [220, 0]]);

    await openOrganizer();
    await organize.getByRole('button', { name: '1페이지', exact: true }).click();
    const extracted = await captureUpload(page, () => organize.getByRole('button', { name: '선택한 페이지를 새 PDF로' }).click());
    expect(extracted.name).toBe('첫 문서 (일부).pdf');
    expect(await readPages(user, extracted.id)).toEqual([[200, 90]]);
    await organize.getByRole('button', { name: '닫기', exact: true }).click();

    await page.getByRole('button', { name: '도구', exact: true }).click();
    await page.getByRole('button', { name: 'PDF 편집', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'PDF 편집' });
    await edit.getByLabel('추가할 글자').fill('검토 완료');
    await edit.locator('canvas').click({ position: { x: 70, y: 60 } });
    await edit.getByRole('button', { name: '다음 페이지' }).click();
    await edit.getByLabel('추가할 글자').fill('취소할 글자');
    await edit.getByRole('button', { name: '가운데에 추가' }).click();
    await edit.getByRole('button', { name: '이 페이지에서 실행 취소' }).click();
    const save = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/files/${first.id}/content` && response.request().method() === 'PUT');
    const saved = page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame() });
    await edit.getByRole('button', { name: '저장', exact: true }).click();
    expect((await save).ok()).toBe(true);
    await saved;
    const response = await api(user, `/api/files/${first.id}/content`);
    const stamps = await page.evaluate(async (bytes) => {
      const { PDFDocument, PDFName } = await import('/vendor/pdf-lib/pdf-lib.mjs');
      const doc = await PDFDocument.load(Uint8Array.from(bytes));
      return doc.getPages().map((page) => page.node.Resources()?.lookup(PDFName.of('XObject'))?.keys().length || 0);
    }, [...new Uint8Array(await response.arrayBuffer())]);
    expect(stamps).toEqual([1, 0]);
    noErrors(errors);
  } finally {
    try {
      const files = await api(user, '/api/files');
      await Promise.all(files.map(({ id }) => api(user, `/api/files/${id}`, { method: 'DELETE' })));
    } finally {
      await ctx.close();
    }
  }
});
