import { test, expect } from '@playwright/test';
import { noErrors, watchErrors } from './helpers.js';

const pages = [
  ['/about', '서비스 소개', '서비스 소개'],
  ['/privacy', '개인정보처리방침', '개인정보처리방침'],
  ['/licenses', '오픈소스 고지', '오픈소스 및 고지'],
];

for (const [path, , heading] of pages) {
  test(`비로그인 공개 페이지 ${path}`, async ({ page }) => {
    const errors = watchErrors(page);
    const response = await page.goto(path);
    expect(response.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    expect(await page.evaluate(() => localStorage.getItem('rhwp.token'))).toBeNull();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    if (path === '/licenses') {
      await expect(page.getByText('본 제품은 한글과컴퓨터의 한글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.', { exact: true })).toBeVisible();
    }
    if (path === '/about') {
      await expect(page.getByRole('link', { name: '시작하기' })).toHaveAttribute('href', '/login');
    }
    // 쿠팡 배너는 서비스 소개에만, 바로 아래에 필수 고지 문구와 함께 표시한다.
    const ad = page.locator('.coupang');
    if (path === '/about') {
      await expect(ad).toHaveCount(1);
      await expect(ad.locator('iframe')).toHaveAttribute('src', /^https:\/\/ads-partners\.coupang\.com\/widgets\.html\?/);
      await expect(ad).toContainText('이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.');
    } else {
      await expect(ad).toHaveCount(0);
    }
    noErrors(errors);
  });
}

test('로그인 및 공개 페이지 하단 링크로 이동', async ({ page }) => {
  const errors = watchErrors(page);
  await page.route('**/api/auth/config', (route) => route.fulfill({ json: { signup: false } }));
  await page.goto('/login');
  for (const [path, label, heading] of pages) {
    await page.getByRole('contentinfo').getByRole('link', { name: label }).click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  }
  noErrors(errors);
});
