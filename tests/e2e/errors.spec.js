import { test, expect } from '@playwright/test';
import { newUser } from './helpers.js';

test('홈: 브라우저 오류 비콘 수집', async ({ browser, baseURL }) => {
  test.skip(!['www.myoffice.p-e.kr', 'www.rhwp.p-e.kr'].includes(new URL(baseURL).hostname),
    '오류 수집은 운영 호스트에서 활성화됩니다');
  const { page } = await newUser(browser);
  await page.goto('/');
  await page.waitForFunction(() => typeof window.reportClientError === 'function');
  const ignored = await page.evaluate(() => {
    const before = window.getRecentClientErrors().errors;
    window.dispatchEvent(new ErrorEvent('error', { message: 'Script error.' }));
    window.dispatchEvent(new ErrorEvent('error', {
      message: 'E2E_THIRD_PARTY_ERROR',
      filename: 'https://ads-partners.coupang.com/widget.js',
    }));
    return { before, after: window.getRecentClientErrors().errors };
  });
  expect(ignored.after).toEqual(ignored.before);
  const response = page.waitForResponse((res) => {
    const request = res.request();
    return new URL(res.url()).pathname === '/api/client-errors'
      && request.method() === 'POST' && request.postData()?.includes('E2E_TEST_ERROR');
  });
  await page.evaluate(() => {
    setTimeout(() => { throw new Error('E2E_TEST_ERROR ' + Date.now()); });
  });
  expect((await response).status()).toBe(204);
});
