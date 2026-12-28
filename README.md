# 알오피스 (rhwp office)

웹 워드·엑셀·파워포인트 + 한글(HWP/HWPX) 편집 사이트.

이전 오프라인 앱은 Git 태그 `archive/app-ubuntu`, `archive/app-windows`, `archive/app-android`, `archive/local-mode`와 [GitHub 릴리스](https://github.com/creepereye1204/myoffice/releases)에 보관되어 있다.

- `www.<도메인>` — 프론트 (`rhwp-web`, nginx)
  - `/rhwp/` rhwp-studio (HWP 편집기, edwardkim/rhwp v0.9.1 빌드 미러, MIT)
  - `/office/` ONLYOFFICE Document Server 프록시
  - `/api/` API 같은 출처 프록시
- `api.<도메인>` — 라우터의 `rhwp-api:8000` 별칭을 통해 활성 FastAPI로 연결
- `rhwp-onlyoffice` — ONLYOFFICE 9.2 + 나눔/Noto CJK 글꼴, JWT 사용
- `rhwp-ollama` — 로컬 GPU에서 의견 AI 검토 실행

## 기능
- 새로 만들기: 워드·엑셀·파워포인트 (MS Office), 한글·한셀·한쇼 (한컴오피스 — 한셀/한쇼는 xlsx/pptx로 만들어 한셀·한쇼에서 바로 열림)
- 파일 관리: 작업 공간 폴더와 경로 탐색, 검색, 여러 파일 이동. 900px 이상에서는 배치가 저장되는 바탕화면 보기를 선택할 수 있으며, 작은 화면에서는 목록을 사용합니다.
- 계정: 회원가입/로그인, 관리자 콘솔(`/admin`)
- 공유: 특정 사용자(아이디)에게 보기/편집 권한, 또는 링크(로그인 없이 보기/편집)
- 실시간 공동 편집
  - Office 문서: ONLYOFFICE 자체 WebSocket으로 글자 단위 동시 편집
  - 한글: 한 명씩 편집(잠금) + 나머지는 저장될 때마다 실시간 갱신, "편집 요청 → 넘기기"
  - 편집자 연결이 잠깐 끊겨도 10초간 잠금 유지, 창을 닫으면 바로 넘김
  - 접속자 표시·이름 변경 알림은 API의 WebSocket(`/ws/files/{id}`)
- 저장
  - 자동 저장: Office는 30초마다 강제 저장, 한글은 수정 멈추고 5초 뒤
  - Ctrl+S: 어디서 눌러도 브라우저 저장 창 대신 서버 저장, 실제 저장이 확인된 뒤에만 "저장했습니다"
- 이미지 (PNG, JPG/JPEG, WEBP, GIF, BMP, SVG, PSD): 브라우저 편집, 카카오톡 이모티콘 일반·큰·미니 투명 캔버스, 손떨림 보정·외곽선·여백 편집, 채팅방 미리보기, 규격 검사, PNG·움직이는 WebP·키보드 아이콘·세트 ZIP 다운로드, GIF 프레임 및 PSD 레이어 편집, 지원 형식의 PNG·JPG·WEBP 사본 변환
- PDF: 브라우저에서 페이지 회전·삭제·순서 변경·추출·나누기 및 여러 PDF 합치기, 문서를 PDF로 다운로드하거나 다른 형식의 사본 만들기
- 글자 인식(OCR): 브라우저에서 이미지·PDF의 한국어와 영어를 인식해 텍스트 또는 검색 가능한 PDF로 저장
- 브라우저 형식 변환: 여러 이미지를 하나의 PDF로 저장, PDF 페이지를 PNG·JPG로 내보내기, 이미지 형식·크기 일괄 변환 및 ZIP 다운로드

## 아키텍처

```mermaid
flowchart LR
  B["브라우저<br/>홈·편집 화면<br/>rhwp-studio(한글, wasm)<br/>ONLYOFFICE 편집기 화면"]
  H["HAProxy (공용 앞단)<br/>TLS 종료 · 도메인별 연결<br/>도커 DNS 로 컨테이너 IP 추적"]
  subgraph rhwp_default["도커 네트워크 rhwp_default"]
    W["rhwp-web (nginx 라우터)<br/>rhwp-api:8000 별칭"]
    S["web-blue / web-green<br/>정적 파일 · 글꼴/wasm brotli"]
    A["api-blue / api-green (FastAPI)<br/>계정·파일·공유·잠금<br/>실시간 방 WebSocket<br/>측정 :9000"]
    O["rhwp-onlyoffice<br/>Document Server 9.2<br/>공동 편집 · 변환(x2t)"]
    D[("data/<br/>app.db (SQLite)<br/>ws/계정/파일")]
    P["rhwp-prometheus"]
    G["rhwp-grafana"]
    C["rhwp-cadvisor"]
  end
  B -- "https www.<도메인>" --> H
  B -- "https api.<도메인><br/>REST · /ws/files/{id}" --> H
  H -- "www :80 / api :8000" --> W
  W -- "정적 요청 → 활성 색상" --> S
  W -- "/office/ (편집기·공동 편집 WebSocket)" --> O
  W -- "/api/" --> A
  W -- "/grafana/" --> G
  O -- "web:8080 /internal/ (서명 다운로드·저장 콜백)" --> W
  W -- "/internal/ → 활성 색상" --> A
  A -- "변환·강제 저장 명령" --> O
  A --- D
  P -- "수집" --> A
  P -- "수집" --> C
  G --> P
```

| 구성 요소 | 하는 일 |
|---|---|
| 브라우저 | 홈(`index.html`·`js/pages/home.js`)과 편집(`edit.html`·`js/pages/edit.js`) 화면. 한글은 **rhwp-studio**(wasm)가 브라우저 안에서 읽고 쓴다. 워드·엑셀·파워포인트(한셀·한쇼 포함)는 ONLYOFFICE 편집기 화면이 iframe 으로 뜬다. `js/shared/rum.js` 가 요청 구간별 시간을 API 로 보낸다. |
| HAProxy | 서버의 여러 프로젝트가 같이 쓰는 앞단. TLS 인증서, 도메인별 백엔드 연결. 도커 DNS 로 컨테이너 IP 를 따라가서 재배포 후 재시작이 필요 없다. |
| rhwp-web (nginx) | 운영 요청을 활성 색상으로 보내는 라우터. 같은 출처 프록시: `/office/` → ONLYOFFICE, `/api/` → API, `/grafana/` → Grafana(서버 자신만 허용, 외부는 403. tailscale에서는 `http://100.101.194.77:18100/grafana/`). |
| web-blue / web-green | 화면, rhwp-studio, 글꼴과 WASM 정적 파일. 미리 압축한 Brotli 자산과 캐시 정책을 제공한다. |
| [api-blue / api-green (FastAPI)](api/app/README.md) | 계정·세션, 파일 저장·버전, 공유(사용자 지정·링크), 한글 편집 잠금, 실시간 방(`/ws/files/{id}`: 접속자, 잠금, 저장 알림, 마우스·드래그·선택 표시), ONLYOFFICE 설정 발급과 저장 콜백, 변환·PDF. 측정값은 내부 포트 9000 에서만. |
| rhwp-onlyoffice | ONLYOFFICE Document Server Community 9.2. 워드·엑셀·파워포인트 편집 화면, 글자 단위 공동 편집, 30초 강제 저장, 형식 변환(x2t). |
| rhwp-ollama | 로컬 `qwen2.5:7b-instruct`로 의견 검토. |
| data/ | `app.db`(계정·세션·공유) + `ws/<계정>/<파일 id>/`(파일 본문, `meta.json`). 컨테이너 밖 서버 디스크라 재배포해도 남는다. |
| 모니터링 | Prometheus(API·cAdvisor 수집, 30일 보관) → Grafana 대시보드 "알오피스 — 요청 구간". |

**주요 흐름**
1. **한글 문서 열기·저장:** 브라우저가 `GET /api/files/{id}/content` 로 받아 rhwp-studio 에서 연다 → 수정 후 5초 쉬면(또는 Ctrl+S) 브라우저가 `exportHwp/exportHwpx` → `PUT /api/files/{id}/content` (편집 잠금·버전 확인). 같은 문서를 보는 다른 사람은 실시간 방의 "저장됨" 알림을 받고 새 내용으로 다시 연다.
2. **워드·엑셀·파워포인트 열기·저장:** 브라우저가 `GET /api/files/{id}/onlyoffice` 로 편집기 설정(JWT 서명)을 받아 ONLYOFFICE 편집기를 띄운다 → ONLYOFFICE 가 API 의 `/internal/dl`(HMAC 서명 주소)로 파일을 받는다 → 편집 내용은 ONLYOFFICE 끼리 WebSocket 으로 공동 편집 → 30초마다 또는 Ctrl+S 때 ONLYOFFICE 가 `/internal/callback` 으로 결과 파일을 보내면 API 가 저장하고 실시간 방에 알린다.
3. **공유:** 사용자 지정(아이디별 보기/편집) 또는 링크(`/edit?s=<토큰>`, 로그인 없이). API 가 요청마다 권한을 확인한다.
4. **변환·PDF:** API 가 ONLYOFFICE ConversionService 에 변환을 맡긴다 (한글 → 워드/PDF 포함).

## 구조
- 인증: `POST /api/auth/login` → 세션 토큰을 `Authorization: Bearer` 로. DB는 `data/app.db`(SQLite, 비밀번호 scrypt, 토큰은 해시만 저장)
- 관리자: 첫 실행 때 `.env`의 `ADMIN_USERNAME`/`ADMIN_PASSWORD`로 생성.
- 파일: `data/ws/<계정 폴더>/<id>/`. 한도: 파일 50MB, 계정당 50MB/300개 (compose env).
- Office 파일: ONLYOFFICE가 `http://web:8080/internal/dl/...`(HMAC 서명)로 받고, 저장은 `/internal/callback/...`(서명 + JWT).
- HWP 파일: 브라우저의 rhwp 편집기가 `exportHwp/exportHwpx` → `PUT /api/files/{id}/content` (잠금 + 버전 확인).
- 변환/PDF: ONLYOFFICE ConversionService.
- 로딩 속도: 빌드 때 HWP 글꼴을 같은 출처로 내려받아 TTF로 풀고 brotli 미리 압축(woff2 풀기 시간 제거), wasm도 brotli, 홈 화면에서 유휴 시간에 HWP·ONLYOFFICE 편집기 미리 받기.
- 리버스 프록시(앞단): 실제 IP 전달(`X-Forwarded-For`, 가입·로그인 시도 제한용)과 긴 WebSocket 타임아웃이 필요.
- 비밀값: `.env` (JWT_SECRET, SIGN_SECRET, ADMIN_PASSWORD) — 커밋 금지.

## 실행
```bash
cp .env.example .env   # 값 채우기 (openssl rand -hex 32)
mkdir -p data && chmod 777 data
tools/bluegreen.sh init
docker compose up -d prometheus grafana loki promtail cadvisor
```
- 미리보기는 호스트 루프백 `127.0.0.1:18090`에만 게시한다. 앞단 리버스 프록시는 `rhwp_default` 네트워크의 `rhwp-web:80`과 `rhwp-api:8000`에 연결한다. 기존 설치의 최초 전환은 [배포와 롤백](docs/deploy-and-rollback.md)을 따른다.
- 도메인은 코드에 넣지 않는다: 프론트는 `www.X` → `api.X`, ONLYOFFICE는 같은 출처 `/office/`. CORS만 compose의 `CORS_ORIGINS`로 설정.

## 관리자

- `/admin`의 **개요**, **사용자**, **문서**, **의견**, **에러**, **서버 상태** 탭을 사용합니다. 탭은 URL 해시에 유지되며 개요와 서버 상태는 화면에 표시되는 동안 60초마다 갱신됩니다.
- 사용자 탭에서 계정과 가입 설정을 관리합니다. 최근 로그인은 기존 로그인 기록을 사용합니다. 문서 통계와 생성 추이는 현재 저장된 문서를 기준으로 계산하며, 데이터 디렉터리 용량에는 문서 본문 용량이 포함됩니다.
- 에러 탭은 기본으로 테스트 기록을 제외합니다. 서버 상태에서 ONLYOFFICE, 데이터 볼륨, 최근 1시간 API 지표와 Grafana를 확인할 수 있습니다.

## 모니터링
- Grafana는 tailscale에서 `http://100.101.194.77:18100/grafana/`로 연다. 공개 주소는 외부에서 403이다(`deploy/nginx/grafana-public.conf`). `admin`과 `.env`의 `GRAFANA_ADMIN_PASSWORD`로 처음 로그인한다. 실행 전에 비밀번호를 설정한다.
- 브라우저 패널은 리소스 종류별 DNS·TCP·TLS·응답 대기(TTFB)·다운로드 시간의 p50/p95, 전체 시간, 전송량과 캐시 적중률을 보여 준다. `page`에서 홈과 편집 화면을 선택할 수 있다.
- API 패널은 라우트별 응답 헤더까지 걸린 p95 시간, 초당 요청 수, 수신 및 응답 바이트를 보여 준다. ONLYOFFICE 패널에는 변환과 강제 저장 시간이 표시된다.
- 컨테이너 패널은 웹·API·ONLYOFFICE의 네트워크 송수신량과 컨테이너별 CPU·메모리 사용량을 보여 준다.
- Prometheus는 30일간 메트릭을 보관한다. API 메트릭 포트 `9000`은 도커 네트워크 내부에서만 사용한다.

## 테스트
```bash
WEB_URL=https://www.<도메인> API_URL=https://api.<도메인> tests/run-api-tests.sh   # API (pytest, 도커 안에서)
WEB_URL=https://www.<도메인> API_URL=https://api.<도메인> tests/e2e/run.sh         # 브라우저 E2E (Playwright)
```
관리자 비밀번호는 `.env`에서 읽어 테스트 계정을 만들고, 끝나면 지운다. 관리자 대시보드 API는 API 의존성과 pytest를 설치한 환경에서 `python -m pytest tests/api/test_admin_dashboard.py`로 오프라인 검증할 수 있다.

## rhwp-studio 업데이트
`frontend/public/rhwp/`는 https://edwardkim.github.io/rhwp/ 빌드를 sw.js precache 목록 + wasm 2개로 미러한 것.
버전을 올리려면 같은 방식으로 다시 받고 `frontend/public/vendor/rhwp-editor/`(npm @rhwp/editor)도 같은 버전으로 맞춘다.

## 서드파티
- `frontend/public/rhwp/`, `frontend/public/vendor/rhwp-editor/` — [edwardkim/rhwp](https://github.com/edwardkim/rhwp) (MIT). 포함 글꼴은 각 글꼴 라이선스를 따른다.
- ONLYOFFICE Document Server — AGPL-3.0 (공식 도커 이미지를 그대로 사용).

## 에러 로그

- 브라우저는 운영 호스트에서 JavaScript 예외, 처리되지 않은 Promise 거부, API 5xx·네트워크 오류, 오류 토스트, 편집기 열기·저장 오류를 모읍니다. 같은 페이지에서 반복되는 오류는 한 번만 보내며 페이지당 최대 20건을 보냅니다. 빌드는 웹 문서의 수정 시각으로 표시합니다.
- API는 처리되지 않은 예외, 5xx 응답, ONLYOFFICE 콜백·변환 실패를 기록합니다. API 응답의 `X-Request-ID`로 브라우저와 서버 로그를 찾을 수 있습니다. 계정 ID는 API가 인증한 경우에만 로그에 남깁니다.
- 수집기는 오류 진단 필드만 전송합니다. 요청·응답 본문, 문서 내용, 제목, 파일 이름, 파일 ID, 공유 토큰, 이메일, URL 쿼리는 수집 대상에서 제외하며 오류 메시지와 스택에서도 식별 정보를 제거합니다.
- UTC 일자별 JSONL은 API 컨테이너의 `/data/logs/` (호스트의 `data/logs/`)에 저장됩니다. 파일 이름은 `client-errors-YYYY-MM-DD.jsonl`과 `server-errors-YYYY-MM-DD.jsonl`입니다. Grafana의 `/grafana/`에서 **알오피스 — 에러** 대시보드를 열면 Loki에 수집된 오류 추이와 최근 로그를 볼 수 있습니다. 로그 보존 기간은 30일입니다.
- 저장된 로그 요약은 저장소에서 `python3 tools/errors_report.py --days 7`로 확인합니다. 다른 디렉터리는 `--log-dir`로 지정합니다. 자동 테스트가 남긴 기록은 기본으로 빠지며, 함께 보려면 `--include-tests`를 붙입니다.

## 의견 보내기

내용 입력란에 이미지를 끌어 놓거나 붙여넣고, 파일 선택으로도 첨부할 수 있습니다. PNG, JPEG, WebP, GIF는 장당 5MB까지 최대 3장을 받습니다. 이미지는 긴 변 1920px 이하의 WebP로 저장되고 메타데이터가 제거됩니다. 움직이는 GIF는 첫 프레임을 사용합니다. 첨부는 관리자 의견 탭에서 볼 수 있으며 해당 의견을 삭제하면 함께 삭제됩니다.

홈 상단과 편집기 상단의 **의견 보내기**에서 버그, 제안, 기타 의견을 보낼 수 있습니다. 공유 링크로 편집기를 연 손님도 이용할 수 있습니다. 답장용 이메일과 최근 오류 요약 첨부는 선택입니다. 전송할 환경 정보는 대화상자 하단에 표시됩니다.

관리자는 `/admin`의 **의견**에서 접수 내역을 확인하고 상태를 바꿀 수 있습니다. 오류를 첨부한 의견의 세션 ID는 `data/logs/`의 `sessionId`와 대조할 수 있습니다. 서버에서는 `python3 tools/feedback_report.py --days 7 --status new`로 최근 새 의견을 조회할 수 있습니다.

## 의견 AI 수정 러너

관리자가 승인한 의견을 호스트 Codex CLI로 수정하고 PR 검토와 운영 배포 승인을 거친다. 설치, 시작 및 중지 방법은 [AI 수정 파이프라인](docs/admin-and-feedback.md#ai-수정-파이프라인)을 참고한다.

## 공개 페이지와 쿠팡 파트너스 배너

서비스 소개(`/about`), 개인정보처리방침(`/privacy`), 오픈소스 및 고지(`/licenses`)는 로그인 없이 볼 수 있습니다. 홈과 로그인 화면의 하단에서 세 페이지로 이동할 수 있습니다.

쿠팡 파트너스 승인 후 `frontend/public/js/shared/ads.js` 상단의 `COUPANG`에 발급받은 배너 ID, 추적 코드, 템플릿, 너비와 높이를 입력합니다. 기본값 `null`에서는 배너와 빈 영역이 표시되지 않습니다. 배너는 홈 파일 목록 아래와 서비스 소개 페이지 하단에만 표시하며, 각 배너 바로 아래에 필수 수수료 고지 문구를 표시합니다.
