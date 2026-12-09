import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

const publicDir = fileURLToPath(new URL('../../frontend/public/', import.meta.url));
const canvasOf = (page) => page.frameLocator('#image-surface iframe').locator('#canvas_minipaint');

async function openFixture(page, width = 100, height = 80) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="5" y="5" width="10" height="10" fill="red"/></svg>`;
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
    await expect(preset.locator('option')).toHaveCount(8);
    await preset.selectOption('big:2');
    await dialog.getByRole('button', { name: '새 이모티콘 캔버스' }).click();
    await expect.poll(() => dimensions(page)).toEqual({ width: 300, height: 540, transparent: true });
    await canvasOf(page).evaluate((canvas) => canvas.ownerDocument.defaultView.State.undo_action());
    expect(await dimensions(page)).toMatchObject({ width: 100, height: 80 });
  });
}

test('check the canvas dimensions and download a resized keyboard icon', async ({ page }) => {
  await openFixture(page);
  await openTools(page);
  const dialog = page.getByRole('dialog', { name: '카카오톡 이모티콘' });
  await dialog.getByRole('button', { name: '규격 검사' }).click();
  await expect(dialog.getByText('확인 필요 · 현재 100×80px · 필요 360×360px')).toBeVisible();
  await dialog.getByLabel('이모티콘 규격').selectOption('stillMini:0');
  await expect(dialog.getByText(/42개 · PNG/)).toBeVisible();
  await dialog.getByLabel('이모티콘 규격').selectOption('icon:0');
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '다운로드' }).click();
  const png = await readFile(await (await download).path());
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([78, 78]);
  const density = png.indexOf('pHYs');
  expect(density).toBeGreaterThan(0);
  expect(png.readUInt32BE(density + 4)).toBe(2835);
  expect(png.length).toBeLessThanOrEqual(16_000);
  await expect(dialog.getByText(/통과 · 파일 용량 .*16KB/)).toBeVisible();
});

test('validate mini WebP frame count and download two frames at the chosen delay', async ({ page }) => {
  await openFixture(page, 180, 180);
  await openTools(page);
  const dialog = page.getByRole('dialog', { name: '카카오톡 이모티콘' });
  await dialog.getByLabel('이모티콘 규격').selectOption('animatedMini:0');
  await expect(dialog.getByText(/35개 · WebP 3개 이상, 나머지 PNG/)).toBeVisible();
  await dialog.getByLabel('다운로드 형식').selectOption('animated');
  await dialog.getByRole('button', { name: '규격 검사' }).click();
  await expect(dialog.getByText('확인 필요 · WebP 1프레임 · 2~18프레임')).toBeVisible();
  await dialog.getByRole('button', { name: '닫기', exact: true }).click();

  await canvasOf(page).evaluate(async (canvas) => {
    const win = canvas.ownerDocument.defaultView;
    const layer = win.AppConfig.layer;
    await win.Layers.insert({
      type: 'image', data: layer.link.src, width: 180, height: 180, x: 12, y: 12,
    }, false);
  });
  await openTools(page);
  await dialog.getByLabel('프레임 간격 (ms)').fill('160');
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '다운로드' }).click();
  const webp = await readFile(await (await download).path());
  expect(webp.toString('ascii', 8, 12)).toBe('WEBP');
  expect(webp.readUInt32LE(4) + 8).toBe(webp.length);
  const durations = [];
  for (let offset = 12; offset < webp.length;) {
    const size = webp.readUInt32LE(offset + 4);
    if (webp.toString('ascii', offset, offset + 4) === 'ANMF') durations.push(webp.readUIntLE(offset + 20, 3));
    offset += 8 + size + (size % 2);
  }
  expect(durations).toEqual([160, 160]);
  await expect(dialog.getByText('통과 · WebP 2프레임 · 2~18프레임')).toBeVisible();
  await expect(dialog.getByText(/통과 · 파일 용량 .*500KB/)).toBeVisible();
});
