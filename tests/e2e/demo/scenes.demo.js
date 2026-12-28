// README 장면 녹화. 각 장면은 사용자마다 별도 영상(out/<장면>/<이름>.webm)으로 남고 tools/record-demo.sh가 GIF로 바꾼다.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { makeAccount, api, uploadFixture, openEditor, hwpType, ooType } from '../helpers.js';

const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), 'out');
const SIZE = { width: 1280, height: 760 };

/** 녹화 컨텍스트로 로그인한 사용자 */
async function recordedUser(browser, scene, label, name, size = SIZE) {
  const acc = await makeAccount(name);
  const ctx = await browser.newContext({ viewport: size, recordVideo: { dir: path.join(OUT, scene, `${label}-raw`), size } });
  await ctx.addInitScript(([token, me]) => {
    if (!sessionStorage.getItem('demo-init')) {
      localStorage.setItem('rhwp.token', token);
      localStorage.setItem('rhwp.me', JSON.stringify(me));
      sessionStorage.setItem('demo-init', '1');
    }
  }, [acc.token, acc.user]);
  // 녹화에는 광고 배너를 넣지 않는다
  await ctx.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = '.coupang, template[data-coupang-slot] + * { display: none !important; }';
    document.head.append(style);
  }));
  await ctx.route(/coupang/, (route) => route.abort());
  return { ...acc, ctx, page: await ctx.newPage(), scene, label };
}

/** 컨텍스트를 닫아 영상을 확정하고 out/<장면>/<이름>.webm 으로 옮긴다 */
async function finish(u) {
  const video = u.page.video();
  await u.ctx.close();
  fs.renameSync(await video.path(), path.join(OUT, u.scene, `${u.label}.webm`));
  fs.rmSync(path.join(OUT, u.scene, `${u.label}-raw`), { recursive: true, force: true });
}

/** 영상 시작 지점 표시: 로딩이 끝난 뒤부터 잘라 쓰기 위해 경과 시간을 기록한다 */
function mark(u, t0) {
  fs.writeFileSync(path.join(OUT, u.scene, `${u.label}.start`), String((Date.now() - t0) / 1000));
}

async function seedFiles(u) {
  const folder = await api(u, '/api/folders', { method: 'POST', json: { name: '2027 사업계획' } });
  for (const [type, name] of [['hwp', '회의록'], ['docx', '제안서'], ['xlsx', '예산표'], ['pptx', '발표자료']]) {
    await api(u, '/api/files/new', { method: 'POST', json: { type, name } });
  }
  const hwp = await uploadFixture(u, 'sample.hwp');
  return { folder, hwp };
}

test('home', async ({ browser }) => {
  const u = await recordedUser(browser, 'home', 'owner', '김알오');
  const t0 = Date.now();
  await seedFiles(u);
  await u.page.goto('/');
  await expect(u.page.locator('#list li, #desktop-icons > *').first()).toBeVisible();
  await u.page.waitForTimeout(800);
  mark(u, t0);
  await u.page.waitForTimeout(1500);
  await u.page.locator('#q').click();
  await u.page.keyboard.type('제안', { delay: 160 });
  await u.page.waitForTimeout(1500);
  await u.page.locator('#q').fill('');
  await u.page.waitForTimeout(800);
  await u.page.mouse.move(640, 500);
  await u.page.mouse.wheel(0, 320);
  await u.page.waitForTimeout(2200);
  await finish(u);
});

test('hwp', async ({ browser }) => {
  const u = await recordedUser(browser, 'hwp', 'owner', '김알오');
  const t0 = Date.now();
  const f = await uploadFixture(u, 'sample.hwp');
  await openEditor(u.page, `id=${f.id}`);
  await u.page.waitForTimeout(2500);
  mark(u, t0);
  await u.page.waitForTimeout(800);
  await hwpType(u.page, '');
  await u.page.keyboard.press('Control+Home');
  await u.page.keyboard.type('브라우저에서 바로 한글 문서를 고칩니다.', { delay: 60 });
  await u.page.keyboard.press('Enter');
  await u.page.waitForTimeout(700);
  await u.page.keyboard.press('Control+s');
  await expect(u.page.locator('.toast.ok')).toContainText('저장했습니다');
  await u.page.waitForTimeout(2000);
  await finish(u);
});

test('office', async ({ browser }) => {
  const u = await recordedUser(browser, 'office', 'owner', '김알오');
  const t0 = Date.now();
  const f = await api(u, '/api/files/new', { method: 'POST', json: { type: 'docx', name: '제안서' } });
  await openEditor(u.page, `id=${f.id}`);
  await u.page.frameLocator('iframe[name="frameEditor"]').locator('#editor_sdk').waitFor();
  await u.page.waitForTimeout(3000);
  mark(u, t0);
  await ooType(u.page, '워드·엑셀·파워포인트 문서를 웹에서 편집합니다.');
  await u.page.waitForTimeout(700);
  await u.page.keyboard.press('Control+s');
  await expect(u.page.locator('.toast.ok')).toContainText('저장했습니다');
  await u.page.waitForTimeout(2000);
  await finish(u);
});

test('realtime', async ({ browser }) => {
  const half = { width: 800, height: 700 };
  const owner = await recordedUser(browser, 'realtime', 'owner', '김알오', half);
  const guest = await recordedUser(browser, 'realtime', 'guest', '이공유', half);
  const t0 = Date.now();
  const f = await api(owner, '/api/files/new', { method: 'POST', json: { type: 'docx', name: '회의 메모' } });
  const { token } = await api(owner, `/api/files/${f.id}/share`, { method: 'POST', json: { mode: 'edit' } });
  await Promise.all([openEditor(owner.page, `id=${f.id}`), openEditor(guest.page, `s=${token}`)]);
  for (const u of [owner, guest]) await u.page.frameLocator('iframe[name="frameEditor"]').locator('#editor_sdk').waitFor();
  await expect(owner.page.locator('#people .avatar')).toHaveCount(2);
  await owner.page.waitForTimeout(3000);
  mark(owner, t0); mark(guest, t0);
  await ooType(owner.page, '김알오: 일정은 다음 주 월요일로 정했습니다.');
  await owner.page.keyboard.press('Enter');
  await guest.page.waitForTimeout(1200);
  await ooType(guest.page, '이공유: 확인했습니다. 자료는 제가 정리할게요.');
  await guest.page.waitForTimeout(3000);
  await finish(owner); await finish(guest);
});
