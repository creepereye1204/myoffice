import { test, expect } from '@playwright/test';
import { newUser, noErrors } from './helpers.js';

test('remove the background into a new transparent image layer', async ({ browser }) => {
  test.setTimeout(120_000);
  const { page, ctx, errors } = await newUser(browser);
  try {
    await page.goto('/');
    await page.locator('.new-card[data-type="image"]').click();
    await page.waitForURL(/\/edit\?id=/);
    await expect(page.locator('#loading')).toHaveCount(0);

    const frame = page.frameLocator('#image-surface iframe');
    const canvas = frame.locator('#canvas_minipaint');
    await expect(canvas).toBeVisible();
    const originalIds = await canvas.evaluate(async (canvas) => {
      const win = canvas.ownerDocument.defaultView;
      const layers = win.Layers;
      const { width, height } = layers.get_dimensions();
      const square = win.document.createElement('canvas');
      square.width = square.height = 240;
      const ctx = square.getContext('2d');
      ctx.fillStyle = '#f00';
      ctx.fillRect(0, 0, square.width, square.height);
      await layers.insert({
        name: 'Red square', type: 'image', data: square.toDataURL(),
        x: (width - square.width) / 2, y: (height - square.height) / 2,
        width: square.width, height: square.height,
        width_original: square.width, height_original: square.height,
      }, false);
      layers.render();
      return layers.get_layers().map(({ id }) => id);
    });

    await page.setViewportSize({ width: 390, height: 900 });
    const tools = page.getByRole('button', { name: '도구', exact: true });
    await expect(tools).toBeVisible();
    await expect(tools.locator('span')).toBeHidden();
    await tools.click();
    await page.getByRole('button', { name: '배경 제거', exact: true }).click();
    await expect(page.locator('#status')).toHaveText('배경을 제거했습니다', { timeout: 60_000 });

    const result = await canvas.evaluate((canvas) => {
      const layers = canvas.ownerDocument.defaultView.Layers;
      const all = layers.get_layers();
      const layer = all.find(({ name }) => name === '배경 제거');
      if (!layer) return null;
      const result = layers.convert_layer_to_canvas(layer.id, true);
      const ctx = result.getContext('2d');
      return {
        originalIds: all.filter(({ id }) => id !== layer.id).map(({ id }) => id),
        cornerAlpha: ctx.getImageData(0, 0, 1, 1).data[3],
        centerAlpha: ctx.getImageData(result.width >> 1, result.height >> 1, 1, 1).data[3],
      };
    });
    expect(result).not.toBeNull();
    expect(result.originalIds).toEqual(originalIds);
    expect(result.cornerAlpha).toBeLessThanOrEqual(32);
    expect(result.centerAlpha).toBeGreaterThan(128);
    noErrors(errors);
  } finally {
    await ctx.close();
  }
});
