// README용 사용 장면 녹화 설정. 개발계(빈 데이터·테스트 계정)에서만 실행한다: tools/record-demo.sh
import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.demo\.js$/,
  timeout: 300_000,
  expect: { timeout: 60_000 },
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: './out',
  globalTeardown: '../teardown.js',
  use: {
    baseURL: process.env.WEB_URL,
    viewport: { width: 1280, height: 760 },
    locale: 'ko-KR',
    launchOptions: { executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] },
  },
});
