import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const publicDir = fileURLToPath(new URL('../../frontend/public/', import.meta.url));
const canvasOf = (page) => page.frameLocator('#image-surface iframe').locator('#canvas_minipaint');

async function openFixture(page) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80"><rect x="5" y="5" width="10" height="10" fill="red"/></svg>';
  await page.addInitScript(() => localStorage.setItem('rhwp.token', 'fixture'));
  await page.route('http://localhost/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/auth/me') return route.fulfill({ json: { id: 1, username: 'fixture' } });
    if (pathname === '/api/files/fixture') {
      return route.fulfill({ json: { id: 'fixture', name: 'fixture.svg', type: 'image', ext: 'svg', role: 'edit' } });
    }
    if (pathname === '/api/files/fixture/content') {
      return route.fulfill({ contentType: 'image/svg+xml', body: svg });
    }
    if (pathname.startsWith('/api/')) return route.fulfill({ json: {} });
    return route.fulfill({ path: path.join(publicDir, pathname) });
  });
  await page.goto('http://localhost/edit.html?id=fixture');
}

async function openTools(page) {
  await page.getByRole('button', { name: '도구', exact: true }).click();
  await page.getByRole('button', { name: '카카오톡 이모티콘', exact: true }).click();
}

async function dimensions(page) {
  return canvasOf(page).evaluate((canvas) => {
    const win = canvas.ownerDocument.defaultView;
    return { ...win.Layers.get_dimensions(), transparent: win.AppConfig.TRANSPARENCY };
  });
}

for (const width of [1440, 900, 390]) {
  test(`transparent preset and undo at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openFixture(page);
    await openTools(page);
    const dialog = page.getByRole('dialog', { name: '카카오톡 이모티콘' });
    const box = await dialog.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    const preset = dialog.getByLabel('이모티콘 규격');
    await expect(preset.locator('option')).toHaveCount(5);
    await preset.selectOption('big:1');
    await dialog.getByRole('button', { name: '새 이모티콘 캔버스' }).click();
    await expect.poll(() => dimensions(page)).toEqual({ width: 300, height: 540, transparent: true });
    await canvasOf(page).evaluate((canvas) => canvas.ownerDocument.defaultView.State.undo_action());
    expect(await dimensions(page)).toMatchObject({ width: 100, height: 80 });
  });
}
