(() => {
  // 승인 후 배너 설정을 입력하세요.
  // 예: { id: 123456, trackingCode: 'AF0000000', template: 'carousel', width: 680, height: 140 }
  const COUPANG = { id: 1063723, trackingCode: 'AF8859339', template: 'carousel', width: 680, height: 140 };
  if (!COUPANG) return;

  const { id, trackingCode, template, width, height } = COUPANG;
  if (!Number.isSafeInteger(id) || !/^[1-9][0-9]*$/.test(String(id))
    || typeof template !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(template)
    || typeof trackingCode !== 'string' || !/^AF[0-9]{1,20}$/.test(trackingCode)
    || !Number.isSafeInteger(width) || width <= 0
    || !Number.isSafeInteger(height) || height <= 0) return;

  const url = new URL('https://ads-partners.coupang.com/widgets.html');
  // 쿠팡 g.js 가 만드는 주소와 같은 매개변수 (g.js 는 document.write 를 써서 지연 로드한 스크립트에서 쓸 수 없다).
  let depth = 0;
  try { for (let w = self; w !== top; w = w.parent) depth += 1; } catch { depth = -1; }
  url.search = new URLSearchParams({
    id, template, trackingCode, width, height, tsource: '', rUrl: '', tag: 'js',
    resolution: `${screen.width}x${screen.height}`, depth,
    serverBaseUrl: 'https://ads-partners.coupang.com/', logServerBaseUrl: 'https://logs-partners.coupang.com/log/',
  });

  for (const slot of document.querySelectorAll('template[data-coupang-slot]')) {
    const container = document.createElement('div');
    container.className = 'coupang';
    container.style.maxWidth = `${width}px`;

    const iframe = document.createElement('iframe');
    iframe.title = '쿠팡 파트너스 광고';
    iframe.loading = 'lazy';
    iframe.referrerPolicy = 'unsafe-url';
    // 좁은 화면에서 배너가 폭에 맞춰 줄어들면 높이도 같은 비율로 줄인다 (고정 높이면 아래가 비었다).
    iframe.style.aspectRatio = `${width} / ${height}`;
    iframe.src = url.href;

    const disclosure = document.createElement('p');
    disclosure.textContent = '이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.';
    container.append(iframe, disclosure);
    slot.replaceWith(container);
  }
})();
