// 시나리오 측정: 외부망(왕복 40ms, 50Mbps) 사용자가 문서를 처음/두 번째 연다. 자원별 시작·끝(ms)과 편집 가능 시각을 출력한다.
import { test, expect, chromium } from '@playwright/test';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { makeAccount, api, uploadFixture } from '../helpers.js';

async function resources(page) {
  const out = [];
  for (const frame of page.frames()) {
    try {
      out.push(...await frame.evaluate(() => performance.getEntriesByType('resource').concat(performance.getEntriesByType('navigation'))
        .map((e) => ({ n: e.name.replace(location.origin, ''), s: performance.timeOrigin + e.startTime, e: performance.timeOrigin + e.responseEnd, b: e.transferSize, d: e.decodedBodySize }))));
    } catch {}
  }
  return out;
}
test('scenario', async () => {
  const acc = await makeAccount('측정');
  const files = { hwp: await uploadFixture(acc, 'sample.hwp'), docx: await api(acc, '/api/files/new', { method: 'POST', json: { type: 'docx', name: '측정' } }) };
  for (const kind of ['hwp', 'docx']) {
    // 실제 사용자처럼 디스크 캐시가 있는 프로필로 연다
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rhwp-prof-'));
    const ctx = await chromium.launchPersistentContext(dir, { baseURL: process.env.WEB_URL, viewport: { width: 1280, height: 760 },
      executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
    await ctx.addInitScript(([t, me]) => { localStorage.setItem('rhwp.token', t); localStorage.setItem('rhwp.me', JSON.stringify(me)); }, [acc.token, acc.user]);
    for (const round of ['처음', '두번째']) {
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 40, downloadThroughput: 50e6 / 8, uploadThroughput: 20e6 / 8 });
      const t0 = Date.now();
      await page.goto(`/edit?id=${files[kind].id}`);
      await expect(page.locator('#loading')).toHaveCount(0, { timeout: 120_000 });
      const ready = Date.now() - t0;
      const res = (await resources(page)).map((r) => ({ ...r, s: Math.round(r.s - t0), e: Math.round(r.e - t0) }));
      console.log(`\nRESULT ${kind} ${round} ready=${ready} n=${res.length} transfer=${res.reduce((a, r) => a + (r.b || 0), 0)}`);
      for (const r of res) console.log(`R\t${kind}\t${round}\t${r.s}\t${r.e}\t${r.b}\t${r.d}\t${r.n.slice(0, 120)}`);
      await page.close();
    }
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
