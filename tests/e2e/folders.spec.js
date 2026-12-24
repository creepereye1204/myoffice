import { test, expect } from '@playwright/test';
import { api, create, deleteAccount, newUser } from './helpers.js';

test('폴더 만들기, 파일 이동, 경로 탐색, 이름 바꾸기와 삭제 확인', async ({ browser }) => {
  const user = await newUser(browser);
  const { page } = user;
  try {
    const file = await create(user, 'image');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    const row = page.locator(`.row[data-id="${file.id}"]`);
    await expect(row).toBeVisible();

    page.once('dialog', (dialog) => dialog.accept('자료'));
    await page.getByRole('button', { name: '새 폴더' }).click();
    const folder = page.locator('.folder-row', { hasText: '자료' });
    await expect(folder).toContainText('0개 항목');

    await row.getByRole('button', { name: '더보기' }).click();
    await page.getByRole('button', { name: '폴더로 이동…' }).click();
    await page.getByRole('radio', { name: '자료' }).check();
    await page.getByRole('button', { name: '이동', exact: true }).click();
    await expect(row).toHaveCount(0);
    await expect(folder).toContainText('1개 항목');
    await folder.locator('.open').click();
    await expect(row).toBeVisible();
    await page.locator('#folder-trail').getByRole('button', { name: '홈' }).click();
    await expect(row).toHaveCount(0);
    await page.getByRole('searchbox', { name: '파일 검색' }).fill(file.name);
    await expect(row).toContainText('홈 › 자료');
    await page.getByRole('searchbox', { name: '파일 검색' }).clear();

    await folder.getByRole('button', { name: '더보기' }).click();
    page.once('dialog', (dialog) => dialog.accept('보관'));
    await page.getByRole('button', { name: '이름 바꾸기' }).click();
    const renamed = page.locator('.folder-row', { hasText: '보관' });
    await renamed.getByRole('button', { name: '더보기' }).click();
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '삭제', exact: true }).click();
    await expect(page.locator('.toast.err')).toContainText('폴더가 비어 있지 않습니다');
    await expect(renamed).toBeVisible();
  } finally {
    await user.ctx.close();
    await deleteAccount(user.user.id);
  }
});

for (const method of ['드래그', '더보기']) {
  test(`선택한 파일만 함께 폴더로 이동 - ${method}`, async ({ browser }) => {
    const user = await newUser(browser);
    const { page } = user;
    try {
      const row = (file) => page.locator(`.row[data-id="${file.id}"]`);
      const first = row(await create(user, 'image'));
      const second = row(await create(user, 'image'));
      const other = row(await create(user, 'image'));
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/');
      page.once('dialog', (dialog) => dialog.accept('자료'));
      await page.getByRole('button', { name: '새 폴더' }).click();
      const folder = page.locator('.folder-row', { hasText: '자료' });
      await expect(folder).toContainText('0개 항목');
      await first.getByRole('checkbox').check();
      await second.getByRole('checkbox').check();
      if (method === '드래그') {
        await first.dragTo(folder);
      } else {
        await first.getByRole('button', { name: '더보기' }).click();
        await page.getByRole('button', { name: '폴더로 이동…' }).click();
        await page.getByRole('radio', { name: '자료' }).check();
        await page.getByRole('button', { name: '이동', exact: true }).click();
      }
      await expect(folder).toContainText('2개 항목');
      await expect(other).toBeVisible();
      await folder.locator('.open').click();
      await expect(other).toHaveCount(0);
      await expect(first).toBeVisible();
      await expect(second).toBeVisible();
    } finally {
      await user.ctx.close();
      await deleteAccount(user.user.id);
    }
  });
}

test('바탕화면 아이콘 배치 저장과 작은 화면 목록 전환', async ({ browser }) => {
  const user = await newUser(browser);
  const { page } = user;
  try {
    const file = await create(user, 'image');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    const toggle = page.getByRole('button', { name: '보기 방식' });
    await toggle.click();
    const icon = page.locator(`.desktop-icon[data-id="${file.id}"]`);
    await expect(icon).toBeVisible();
    const before = await icon.boundingBox();
    await page.mouse.move(before.x + 25, before.y + 25);
    await page.mouse.down();
    await page.mouse.move(before.x + 217, before.y + 121, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await api(user, '/api/files'))[0].pos).toEqual({ x: 192, y: 96 });
    await page.reload();
    await expect(icon).toHaveCSS('left', '192px');
    await expect(icon).toHaveCSS('top', '96px');

    for (const width of [1440, 900, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (width >= 900) await expect(toggle).toBeVisible();
    }
    await expect(toggle).toBeHidden();
    await expect(page.locator(`.row[data-id="${file.id}"]`)).toBeVisible();
    await expect(page.locator('#desktop')).toBeHidden();
  } finally {
    await user.ctx.close();
    await deleteAccount(user.user.id);
  }
});

test('바탕화면에서 드래그로 선택한 폴더와 파일만 우클릭으로 삭제', async ({ browser }) => {
  const user = await newUser(browser);
  const { page } = user;
  try {
    await create(user, 'image');
    await create(user, 'image');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    page.once('dialog', (dialog) => dialog.accept('자료'));
    await page.getByRole('button', { name: '새 폴더' }).click();
    await expect(page.locator('.folder-row')).toContainText('자료');
    await page.getByRole('button', { name: '보기 방식' }).click();
    const icons = page.locator('.desktop-icon');
    await expect(icons).toHaveCount(3);
    const keep = await icons.nth(2).getAttribute('data-id');
    const { x, y } = await page.locator('#desktop-icons').boundingBox();
    await page.mouse.move(x + 170, y + 130);
    await page.mouse.down();
    await page.mouse.move(x + 20, y + 20, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator('#pdf-selection-count')).toHaveText('2개 선택');
    await icons.first().click({ button: 'right' });
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('.menu [data-m="delete"]').click();
    await expect(icons).toHaveCount(1);
    await expect(icons).toHaveAttribute('data-id', keep);
  } finally {
    await user.ctx.close();
    await deleteAccount(user.user.id);
  }
});
