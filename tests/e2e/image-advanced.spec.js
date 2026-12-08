import { test, expect } from '@playwright/test';
import { api, create, newUser, noErrors, openEditor } from './helpers.js';

const canvasOf = (page) => page.frameLocator('#image-surface iframe').locator('#canvas_minipaint');

async function upload(user, name, bytes) {
  const body = new FormData();
  body.append('file', new Blob([bytes]), name);
  return api(user, '/api/files/upload', { method: 'POST', body });
}

function layersOf(canvas) {
  return canvas.evaluate((element) => element.ownerDocument.defaultView.Layers.get_layers()
    .filter(({ type }) => type)
    .map(({ name, x, y, opacity, visible }) => ({ name, x, y, opacity, visible })));
}

async function save(page, path) {
  const put = page.waitForResponse((response) =>
    new URL(response.url()).pathname === path && response.request().method() === 'PUT');
  await page.getByRole('button', { name: '저장', exact: true }).click();
  expect((await put).ok()).toBe(true);
}

test('reopen an edited two-frame GIF with delays and transparency', async ({ browser }) => {
  const user = await newUser(browser);
  const { page, ctx, errors } = user;
  try {
    // The first frame clears the canvas, and the second only covers the right pixel.
    const bytes = Buffer.from('R0lGODlhAgABAIEAAAAAAP8AAP8A/wAA/yH5BAkIAAAALAAAAAACAAEAAAICjAoAIfkEBQ8AAAAsAQAAAAEAAQAAAgJcAQA7', 'base64');
    const { id } = await upload(user, '애니메이션.gif', bytes);
    const path = `/api/files/${id}/content`;
    await openEditor(page, `id=${id}`);
    const canvas = canvasOf(page);
    const names = ['프레임 1 (80ms)', '프레임 2 (150ms)'];
    expect((await layersOf(canvas)).map(({ name }) => name)).toEqual(names);
    await save(page, path);
    await openEditor(page, `id=${id}`);
    expect((await layersOf(canvas)).map(({ name }) => name)).toEqual(names);

    const response = await api(user, path);
    const result = await page.evaluate(async (bytes) => {
      const { parseGIF, decompressFrames } = await import('/vendor/gif/gifuct.mjs');
      return decompressFrames(parseGIF(Uint8Array.from(bytes).buffer), true)
        .map(({ delay, patch }) => ({ delay, alpha: [patch[3], patch[7]] }));
    }, [...new Uint8Array(await response.arrayBuffer())]);
    expect(result).toEqual([{ delay: 80, alpha: [255, 255] }, { delay: 150, alpha: [0, 255] }]);
    noErrors(errors);
  } finally {
    await ctx.close();
  }
});

test('apply mosaic to a dragged rectangle in a new layer', async ({ browser }) => {
  const user = await newUser(browser);
  const { page, ctx, errors } = user;
  try {
    const { id } = await create(user, 'image');
    await openEditor(page, `id=${id}`);
    const canvas = canvasOf(page);
    const box = await canvas.boundingBox();
    expect(box.width).toBeGreaterThan(100);
    await canvas.evaluate(async (element) => {
      const win = element.ownerDocument.defaultView;
      await win.Layers.Base_gui.GUI_tools.activate_tool('brush');
    });
    await page.mouse.move(box.x + 20, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + 65, box.y + 45, { steps: 8 });
    await page.mouse.up();

    await page.getByRole('button', { name: '도구' }).click();
    await page.getByRole('button', { name: '모자이크/흐림 가리기' }).click();
    await page.getByRole('slider').fill('20');
    await page.getByRole('button', { name: '적용', exact: true }).click();
    const overlay = page.frameLocator('#image-surface iframe').locator('#rhwp-image-selection');
    await expect(overlay).toBeVisible();
    await page.mouse.move(box.x + 10, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 80, box.y + 70, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await layersOf(canvas)).map(({ name }) => name)).toContain('모자이크');
    noErrors(errors);
  } finally {
    await ctx.close();
  }
});

test('open and save a PSD with positioned and hidden layers', async ({ browser }) => {
  const user = await newUser(browser);
  const { page, ctx, errors } = user;
  try {
    await page.goto('/');
    const bytes = await page.evaluate(async () => {
      const { writePsd } = await import('/vendor/ag-psd/ag-psd.mjs');
      function paint(size, color) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, size, size);
        return canvas;
      }
      const canvas = paint(8, 'red');
      return [...new Uint8Array(writePsd({
        width: 8, height: 8, canvas,
        children: [
          { name: '바탕', canvas },
          { name: '숨긴 레이어', left: 2, top: 3, opacity: 128 / 255, hidden: true, canvas: paint(2, 'blue') },
        ],
      }))];
    });
    const { id } = await upload(user, '레이어.psd', Uint8Array.from(bytes));
    await openEditor(page, `id=${id}`);
    const canvas = canvasOf(page);
    const expected = [
      { name: '바탕', x: 0, y: 0, opacity: 100, visible: true },
      { name: '숨긴 레이어', x: 2, y: 3, opacity: (128 / 255) * 100, visible: false },
    ];
    expect(await layersOf(canvas)).toEqual(expected);
    await save(page, `/api/files/${id}/content`);
    await openEditor(page, `id=${id}`);
    expect(await layersOf(canvas)).toEqual(expected);
    noErrors(errors);
  } finally {
    await ctx.close();
  }
});
