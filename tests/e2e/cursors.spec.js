import { test, expect } from '@playwright/test';
import { newUser, newGuest, create, api, openEditor, hwpType, ooType, noErrors } from './helpers.js';

for (const kind of ['hwp', 'docx', 'xlsx', 'pptx']) {
  test(`공유 포인터: ${kind} 보기 전용 손님에게 소유자 이름 표시`, async ({ browser }) => {
    const owner = await newUser(browser, '김주인');
    const guest = await newGuest(browser, '이손님');
    const f = await create(owner, kind);
    const { token } = await api(owner, `/api/files/${f.id}/share`, { method: 'POST', json: { mode: 'view' } });

    await openEditor(owner.page, `id=${f.id}`);
    if (kind === 'hwp') {
      await hwpType(owner.page, 'PAGE1');
      await owner.page.keyboard.press('Control+Enter');
      await owner.page.keyboard.type('PAGE2');
      await owner.page.keyboard.press('Control+Enter');
      await owner.page.keyboard.type('PAGE3');
      await owner.page.keyboard.press('Control+s');
      await expect(owner.page.locator('.toast.ok')).toContainText('저장했습니다');
    }
    if (kind === 'docx') {
      await ooType(owner.page, 'PAGE1');
      await owner.page.keyboard.press('Control+Enter');
      await owner.page.keyboard.type('PAGE2');
      await owner.page.keyboard.press('Control+s');
      await expect(owner.page.locator('.toast.ok')).toContainText('저장했습니다');
    }
    await openEditor(guest.page, `s=${token}`);
    await expect(guest.page.locator('#people .avatar')).toHaveCount(2);

    let surface = owner.page.frameLocator('#hwp iframe').locator('#scroll-container');
    if (kind !== 'hwp') {
      const editorFrame = () => owner.page.frames().find((frame) => frame.name() === 'frameEditor');
      await expect.poll(() => Boolean(editorFrame())).toBe(true);
      surface = editorFrame().locator(kind === 'docx' ? '#id_viewer' : '#editor_sdk');
    }
    await expect(surface).toBeVisible();
    const guestSurface = guest.page.frameLocator('#hwp iframe').locator('#scroll-container');
    if (kind === 'hwp') {
      for (const scroll of [surface, guestSurface]) {
        await scroll.evaluate((el) => { el.scrollTop = 0; });
      }
    }
    if (kind === 'docx') {
      const guestViewer = guest.page.frameLocator('iframe[name="frameEditor"]').locator('#id_viewer');
      await surface.evaluate(() => {
        const sdk = window.Asc?.editor || window.editor;
        sdk.zoom(100);
        sdk.goToPage(0);
      });
      await guestViewer.evaluate(() => {
        const sdk = window.Asc?.editor || window.editor;
        sdk.zoom(75);
        sdk.goToPage(1);
      });
    }
    const box = await surface.boundingBox();
    const cursor = guest.page.locator(`.remote-cursor[data-uid="${owner.uid}"]`);
    await owner.page.bringToFront();

    // 프레임 연결을 기다리면서 문서 중앙에서 포인터를 조금씩 움직인다.
    let step = 0;
    await expect.poll(async () => {
      await owner.page.mouse.move(box.x + box.width / 2 + step++, box.y + box.height / 2);
      return kind === 'docx' ? (await cursor.count()) === 1 : cursor.isVisible();
    }, { timeout: 5000 }).toBe(true);
    if (kind === 'docx') {
      await expect(cursor).toBeHidden();
      await guest.page.frameLocator('iframe[name="frameEditor"]').locator('#id_viewer').evaluate(() => {
        (window.Asc?.editor || window.editor).goToPage(0);
      });
      const marker = cursor.locator('svg');
      await expect(marker).toBeVisible();
      const initial = await marker.boundingBox();
      await owner.page.mouse.move(box.x + box.width / 2 + step - 1 + 80, box.y + box.height / 2 + 80);
      await expect.poll(async () => {
        const moved = await marker.boundingBox();
        return moved ? Math.max(Math.abs(moved.x - initial.x - 60), Math.abs(moved.y - initial.y - 60)) : Infinity;
      }).toBeLessThan(3);
    }
    await expect(cursor).toHaveText(owner.name);
    const avatar = guest.page.locator(`#people .avatar[data-uid="${owner.uid}"]`);
    const color = await avatar.evaluate((el) => getComputedStyle(el).backgroundColor);
    await expect(cursor).toHaveCSS('color', color);
    await expect(owner.page.locator('.remote-cursor')).toHaveCount(0);
    if (kind === 'hwp') {
      // 기존 수신 만료 시간(10초)이 지나도 문서 위에 멈춘 포인터와 이름표가 유지된다.
      await guest.page.waitForTimeout(10_500);
      await expect(cursor.locator('svg')).toBeVisible({ timeout: 1000 });
      await expect(cursor.locator('span')).toHaveText(owner.name);

      const samePage = cursor.locator('svg');
      const firstPage = 'canvas[data-rhwp-surface-cache-lookup-key*="|page:0|"]';
      const ownerPaper = await surface.locator(firstPage).boundingBox();
      const guestPaper = await guestSurface.locator(firstPage).boundingBox();
      const expectedX = guestPaper.x + (box.x + box.width / 2 + step - 1 - ownerPaper.x) * guestPaper.width / ownerPaper.width;
      const expectedY = guestPaper.y + (box.y + box.height / 2 - ownerPaper.y) * guestPaper.height / ownerPaper.height;
      const marker = await samePage.boundingBox();
      expect(Math.abs(marker.x + 2 - expectedX)).toBeLessThan(3);
      expect(Math.abs(marker.y + 1 - expectedY)).toBeLessThan(3);

      // 수신자가 다른 쪽으로 이동하면 숨기고, 돌아오면 같은 쪽의 원래 위치에 표시한다.
      await guestSurface.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await expect(cursor).toHaveCount(1);
      await expect(cursor).toBeHidden();
      await guestSurface.evaluate((el) => { el.scrollTop = 0; });
      await expect(samePage).toBeVisible();
    }
    await owner.page.locator('#title').hover();
    await expect(cursor).toHaveCount(0, { timeout: 5000 });
    noErrors(owner.errors);
    noErrors(guest.errors);
  });
}
