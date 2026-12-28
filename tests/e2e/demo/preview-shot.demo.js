// 미리보기 화면 확인: 3개 폭에서 미리보기가 떠 있는 순간과 편집기 준비 후를 찍는다.
import { test, expect, chromium } from '@playwright/test';
import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path';
import { makeAccount, api, uploadFixture } from '../helpers.js';
const SHOT = process.env.SHOT_DIR;
test('preview-shot', async () => {
  const acc = await makeAccount('측정');
  const files = { hwp: await uploadFixture(acc, 'sample.hwp'), docx: await api(acc, '/api/files/new', { method: 'POST', json: { type: 'docx', name: '측정' } }) };
  for (const f of Object.values(files)) {
    for (let i = 0; i < 60; i++) { const r = await fetch(`${process.env.API_URL}/api/files/${f.id}/preview`, { headers: acc.H }); if (r.ok) break; await new Promise((r) => setTimeout(r, 1000)); }
  }
  for (const [kind, f] of Object.entries(files)) {
    for (const width of [1440, 900, 390]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhwp-prof-'));
      const ctx = await chromium.launchPersistentContext(dir, { baseURL: process.env.WEB_URL, viewport: { width, height: width === 390 ? 844 : 860 },
        executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
      await ctx.addInitScript(([t, me]) => { localStorage.setItem('rhwp.token', t); localStorage.setItem('rhwp.me', JSON.stringify(me)); }, [acc.token, acc.user]);
      const page = ctx.pages()[0] || await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 50e6 / 8, uploadThroughput: 20e6 / 8 });
      const t0 = Date.now();
      await page.goto(`/edit?id=${f.id}`);
      await page.locator('#doc-preview img').waitFor({ state: 'visible', timeout: 20_000 });
      await page.waitForFunction(() => document.querySelector('#doc-preview img')?.complete);
      const shown = Date.now() - t0;
      await page.screenshot({ path: `${SHOT}/${kind}-${width}-preview.png` });
      await expect(page.locator('#loading')).toHaveCount(0, { timeout: 120_000 });
      const ready = Date.now() - t0;
      await page.waitForTimeout(800);
      await page.screenshot({ path: `${SHOT}/${kind}-${width}-ready.png` });
      console.log(`SHOT ${kind} ${width} preview=${shown}ms ready=${ready}ms gone=${await page.locator('#doc-preview').count() === 0}`);
      await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
