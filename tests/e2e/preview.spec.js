import { test, expect } from '@playwright/test';
import { API, newUser, uploadFixture, openEditor, noErrors } from './helpers.js';

test('한글 문서를 다시 열면 첫 페이지가 보이고 편집 준비 후 사라진다', async ({ browser }) => {
  test.setTimeout(180_000);
  const u = await newUser(browser);
  const { page } = u;
  const { id } = await uploadFixture(u, 'sample.hwp');
  await openEditor(page, `id=${id}`);
  await expect.poll(async () => {
    const r = await fetch(`${API}/api/files/${id}/preview`, { headers: u.H });
    await r.arrayBuffer();
    return r.status;
  }, { timeout: 60_000, intervals: [1000] }).toBe(200);

  // 캐시된 편집기가 먼저 준비되지 않도록 원본 응답만 잠시 보류한다.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(`**/api/files/${id}/content`, async route => {
    await gate;
    await route.continue();
  });
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#doc-preview img')).toBeVisible();
    await expect(page.locator('#loading')).toHaveCount(1);
  } finally {
    release();
  }
  await expect(page.locator('#loading')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.locator('#doc-preview')).toHaveCount(0);
  noErrors(u.errors);
});
