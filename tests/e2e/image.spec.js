import { test, expect } from '@playwright/test';
import { api, newUser } from './helpers.js';

test('create an image, draw and save', async ({ browser }) => {
  const user = await newUser(browser);
  const { page, ctx, errors } = user;
  try {
    await page.goto('/');
    for (const width of [1440, 900, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const layout = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('.new-card')];
        const controls = [...cards, ...document.querySelectorAll('.tabs, .tabs button')];
        return {
          rows: new Set(cards.map((card) => card.getBoundingClientRect().top)).size,
          pageWidth: document.documentElement.scrollWidth,
          clipped: controls.filter((control) => {
            const rect = control.getBoundingClientRect();
            return rect.left < 0 || rect.right > innerWidth || control.scrollWidth > control.clientWidth;
          }).length,
        };
      });
      expect(layout, `home at ${width}px`).toEqual({ rows: 2, pageWidth: width, clipped: 0 });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.new-card[data-type="image"]').click();
    await page.waitForURL(/\/edit\?id=/);
    const id = new URL(page.url()).searchParams.get('id');
    const path = `/api/files/${id}/content`;
    const frame = page.frameLocator('#image-surface iframe');
    const canvas = frame.locator('#canvas_minipaint');
    await expect(canvas).toBeVisible();
    await expect(page.locator('#loading')).toHaveCount(0);
    const before = Buffer.from(await (await api(user, path)).arrayBuffer());

    await canvas.evaluate(async (canvas) => {
      const win = canvas.ownerDocument.defaultView;
      const layers = win.Layers;
      const brush = win.document.createElement('canvas');
      brush.width = 16;
      brush.height = 16;
      const ctx = brush.getContext('2d');
      ctx.fillStyle = '#ff0000';
      ctx.fillRect(0, 0, 16, 16);
      const image = new win.Image();
      image.src = brush.toDataURL();
      await image.decode();
      await layers.insert({
        name: 'Red mark', type: 'image', data: image, x: 0, y: 0,
        width: 16, height: 16, width_original: 16, height_original: 16,
      }, false);
      layers.render();
    });
    const put = page.waitForResponse((response) =>
      new URL(response.url()).pathname === path && response.request().method() === 'PUT');
    await page.locator('#save').click();
    expect((await put).ok()).toBe(true);

    const response = await api(user, path);
    expect(response.headers.get('x-file-version')).toBe('2');
    const after = Buffer.from(await response.arrayBuffer());
    expect(after.equals(before)).toBe(false);
    const pixel = await page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return [...ctx.getImageData(0, 0, 1, 1).data];
    }, after.toString('base64'));
    expect(pixel).toEqual([255, 0, 0, 255]);
    expect(errors).toEqual([]);
  } finally {
    await ctx.close();
  }
});
