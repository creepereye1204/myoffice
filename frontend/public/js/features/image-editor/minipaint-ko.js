// miniPaint 내장 한국어 번역(ko.json)이 다루지 않는 문구와 어색한 번역을 바로잡는다.
// 도구 이름(툴팁), 속성 막대, 색상 패널처럼 번역 표시가 없는 곳은 DOM 을 직접 고친다.
const KO = {
  // 도구
  'Play': '재생', 'Delay': '지연 시간', 'Stop Animation': '애니메이션 중지', 'Can not animate 1 layer.': '레이어가 두 개 이상 필요합니다.',
  'Animation': '애니메이션', 'Arrow': '화살표', 'Bezier curve': '베지어 곡선', 'Blur': '흐리게',
  'Brush': '브러시', 'Callout': '말풍선', 'Clone': '복제 도장', 'Cog': '톱니', 'Crop': '자르기',
  'Cylinder': '원기둥', 'Desaturate': '채도 낮추기', 'Ellipse': '타원', 'Erase': '지우개',
  'Gradient': '그라데이션', 'Heart': '하트', 'Hexagon': '육각형', 'Human': '사람', 'Line': '선',
  'Moon': '달', 'Parallelogram': '평행사변형', 'Pentagon': '오각형', 'Pick color': '색 고르기',
  'Pie': '부채꼴', 'Plus': '더하기', 'Polygon': '다각형', 'Rectangle': '사각형',
  'Right triangle': '직각삼각형', 'Romb': '마름모', 'Star': '별', 'Tear': '물방울',
  'Trapezoid': '사다리꼴', 'Triangle': '삼각형', 'Bulge/Pinch Tool': '볼록/오목 도구',
  'Magic Eraser Tool': '마법 지우개', 'Select object tool': '개체 선택', 'Shapes (H)': '도형 (H)',
  'Shapes': '도형', 'Color Picker': '색 고르기', 'Search': '검색', 'Search for Font': '글꼴 검색',
  'Search Images': '이미지 검색',
  // 속성 막대·패널
  'Auto select': '자동 선택', 'Bottom': '아래', 'Bottom to Top': '아래에서 위로', 'Box': '상자',
  'Brush #1': '브러시 1', 'Center': '가운데', 'Close': '닫기', 'Color Selection': '색 선택',
  'Contiguous': '연속 영역', 'Current Color Preview': '현재 색', 'Decrease': '줄이기', 'Dynamic': '동적',
  'Global': '전체', 'Increase': '늘리기', 'Left': '왼쪽', 'Left to Right': '왼쪽에서 오른쪽으로',
  'Main Menu': '주 메뉴', 'Metrics': '측정값', 'Middle': '가운데', 'None': '없음', 'Pressure': '필압',
  'Reset zoom level': '확대 비율 초기화', 'Right': '오른쪽', 'Right to Left': '오른쪽에서 왼쪽으로',
  'Shortcut Key:': '단축키:', 'Stroke:': '선:', 'Toggle Color Channels': '색 채널 보기',
  'Toggle Color Picker': '색 고르기 보기', 'Toggle Swatches': '견본 보기', 'Top': '위',
  'Top to Bottom': '위에서 아래로', 'Undo': '실행 취소', 'Toggle Menu': '메뉴 열기/닫기', 'Word': '단어', 'Word + Letter': '단어 + 글자', 'Del': 'Delete',
  'Saturation vs value selection. Use left/right arrow keys to control saturation. Use up/down arrow keys to control value.':
    '채도와 명도 선택. 왼쪽/오른쪽 화살표로 채도, 위/아래 화살표로 명도를 바꿉니다.',
  'Your browser does not support canvas or JavaScript is not enabled.': '이 브라우저는 캔버스를 지원하지 않거나 JavaScript 가 꺼져 있습니다.',
  // 내장 번역의 어색한 부분
  '마녀': 'HEX', '쥐:': '마우스:', '쥐': '마우스',
};
const ATTRS = ['title', 'aria-label', 'placeholder'];

function fix(root) {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.trim();
    const ko = text && KO[text];
    if (ko) node.nodeValue = node.nodeValue.replace(text, ko);
  }
  const elements = root.querySelectorAll ? [root, ...root.querySelectorAll('[title],[aria-label],[placeholder]')] : [];
  for (const el of elements) {
    for (const attr of ATTRS) {
      const value = el.getAttribute?.(attr);
      if (value && KO[value.trim()]) el.setAttribute(attr, KO[value.trim()]);
    }
  }
}

// 한국어 메뉴 이름은 좁은 화면에서 글자 단위로 줄바꿈되어 세로로 늘어선다.
// 줄바꿈을 막고, 넘치는 메뉴는 가로로 밀어 보게 한다.
const CSS = `
.main_menu > ul.menu_bar { overflow-x: auto; scrollbar-width: none; }
.main_menu > ul.menu_bar::-webkit-scrollbar { display: none; }
.main_menu > ul.menu_bar > li { flex: none; }
.main_menu > ul.menu_bar > li > a { white-space: nowrap; word-break: keep-all; }
@media screen and (max-width: 700px) { .main_menu > ul.menu_bar > li > a { padding: 0 7px; } }
`;

export function koreanize(doc) {
  doc.documentElement.lang = 'ko';
  const style = doc.createElement('style');
  style.textContent = CSS;
  doc.head.append(style);
  fix(doc.body);
  let pending = false;
  new doc.defaultView.MutationObserver(() => {
    if (pending) return;
    pending = true;
    doc.defaultView.requestAnimationFrame(() => { pending = false; fix(doc.body); });
  }).observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

// 제출 전에 카카오 이모티콘 스튜디오 제안 화면에서 최신 규격을 확인한다.
// https://sixonebiz.com/blog/emoticon-making-guide
// https://ctee.kr/blog/kakao-emoticon-guide
export const EMOTICON_SPEC = {
  dpi: 72,
  colorMode: 'RGB',
  transparent: true,
  textOutline: '#ffffff',
  presets: {
    still: { label: '멈춰있는 이모티콘', sizes: [[360, 360]], count: 32, maxBytes: 150_000 },
    animated: {
      label: '움직이는 이모티콘', sizes: [[360, 360]], count: 24,
      maxBytes: 650_000, maxFrames: 24, animatedMinimum: 3,
    },
    big: {
      label: '큰 이모티콘', sizes: [[540, 540], [540, 300], [300, 540]], count: 16,
      maxBytes: 1_000_000, maxFrames: 24, animatedMinimum: 3,
    },
    stillMini: { label: '멈춰있는 미니 이모티콘', sizes: [[180, 180]], count: 42, maxBytes: 100_000 },
    animatedMini: {
      label: '움직이는 미니 이모티콘', sizes: [[180, 180]], count: 35,
      maxBytes: 500_000, maxFrames: 18, animatedMinimum: 3, webpQuality: 100,
    },
    icon: { label: '키보드 아이콘 (일반·큰 이모티콘)', sizes: [[78, 78]], count: 1, maxBytes: 16_000, fit: true },
  },
  format: { still: 'PNG', animated: 'WebP' },
};

export const emoticonText = {
  title: '카카오톡 이모티콘',
  preset: '이모티콘 규격',
  newCanvas: '새 이모티콘 캔버스',
  created: '투명 이모티콘 캔버스를 만들었습니다',
  failed: '이모티콘 도구를 실행하지 못했습니다',
  setZip: '이모티콘 세트 ZIP',
  setZipHelp: '선택한 순서대로 정지 PNG를 만듭니다. 움직이는 원본은 첫 프레임을 사용합니다.',
  draw: '그리기와 레이어',
  stabilize: '손떨림 보정',
  strength: '보정 강도',
  refine: '선 다듬기',
  outline: '스티커 외곽선',
  outlineWidth: '외곽선 두께 (px)',
  outlineColor: '외곽선 색상',
  arrange: '여백과 미리보기',
  guide: '안전 여백 가이드',
  guideOn: '안전 여백 가이드 켜기',
  guideOff: '안전 여백 가이드 끄기',
  padding: '최소 여백 (px)',
  center: '가운데 맞추기',
  preview: '채팅방 미리보기',
  dark: '어두운 배경',
  chatSample: '좋은 하루 보내!',
  previewImage: '이모티콘 미리보기',
  selectLayer: '표시 중인 레이어를 선택하세요',
  empty: '편집할 이미지가 비어 있습니다',
  paddingTooLarge: '캔버스에 들어갈 수 있도록 여백을 줄이세요',
  export: '다운로드',
  check: '규격 검사',
  format: '다운로드 형식',
  frameDelay: '프레임 간격 (ms)',
  frameHelp: '보이는 레이어를 아래에서 위 순서로 재생합니다.',
  gifExport: 'GIF로 내보내기 (일반용)',
  working: '파일 만드는 중…',
  passed: '통과',
  warning: '확인 필요',
  transparent: '투명 배경 픽셀 있음',
  opaque: '완전히 투명한 픽셀이 있는지 확인하세요. 애니메이션은 모든 프레임을 검사합니다.',
  size: (w, h, fitted) => `${w}×${h}px${fitted ? '로 비율을 유지해 맞춤' : ''}`,
  wrongSize: (size, w, h) => `현재 ${size.width}×${size.height}px · 필요 ${w}×${h}px`,
  frames: (count, max) => `WebP ${count}프레임 · 2~${max}프레임`,
  bytes: (size, limit) => `파일 용량 ${(size / 1000).toFixed(2)}KB / ${limit / 1000}KB`,
  set: (spec, { format, dpi, colorMode, transparent }) =>
    `${spec.count}개 · ${spec.animatedMinimum ? `${format.animated} ${spec.animatedMinimum}개 이상, 나머지 ` : ''}${format.still} · ${colorMode} · ${dpi}dpi${transparent ? ' · 투명 배경' : ''}`,
  outlineHint: (color) => color === '#ffffff' ? '다크 모드에서는 글자에 흰색 외곽선을 권장합니다.' : '',
  verify: '제출 전에 카카오 이모티콘 스튜디오 제안 화면에서 규격을 확인하세요.',

};
