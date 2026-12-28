import { test, chromium } from '@playwright/test';
import os from 'node:os'; import fs from 'node:fs'; import path from 'node:path';
import { makeAccount, uploadFixture } from '../helpers.js';
test('preview-timing', async () => {
  const acc = await makeAccount('측정');
  const f = await uploadFixture(acc, 'sample.hwp');
  for (let i = 0; i < 60; i++) { const r = await fetch(`${process.env.API_URL}/api/files/${f.id}/preview`, { headers: acc.H }); if (r.ok) break; await new Promise((r) => setTimeout(r, 1000)); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhwp-prof-'));
  const ctx = await chromium.launchPersistentContext(dir, { baseURL: process.env.WEB_URL, executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  await ctx.addInitScript(([t, me]) => { localStorage.setItem('rhwp.token', t); localStorage.setItem('rhwp.me', JSON.stringify(me)); }, [acc.token, acc.user]);
  const page = ctx.pages()[0];
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 50e6 / 8, uploadThroughput: 20e6 / 8 });
  for (const round of ['처음', '두번째']) {
    await page.goto(`/edit?id=${f.id}`);
    await page.locator('#doc-preview img').waitFor({ state: 'visible', timeout: 20_000 });
    const t = await page.evaluate(() => {
      const n0 = performance.getEntriesByType('navigation')[0]; const raw = { redirectEnd: n0.redirectEnd, workerStart: n0.workerStart, fetchStart: n0.fetchStart, dnsStart: n0.domainLookupStart, dnsEnd: n0.domainLookupEnd, connectStart: n0.connectStart, connectEnd: n0.connectEnd, type: n0.type };
      const nav = performance.getEntriesByType('navigation')[0];
      const p = performance.getEntriesByType('resource').find((e) => e.name.includes('/preview'));
      return { raw, htmlStart: Math.round(nav.requestStart), htmlEnd: Math.round(nav.responseEnd), domInteractive: Math.round(nav.domInteractive),
        previewStart: Math.round(p?.startTime), previewReqSent: Math.round(p?.requestStart), previewTTFB: Math.round(p?.responseStart), previewEnd: Math.round(p?.responseEnd), size: p?.transferSize, shown: Math.round(performance.now()) };
    });
    console.log('PT', round, JSON.stringify(t));
  }
  await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
});
