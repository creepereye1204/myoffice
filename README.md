<div align="center">

<img src="frontend/public/favicon.svg" width="88" alt="알오피스 로고">

# 알오피스

**브라우저에서 한글(HWP)과 워드·엑셀·파워포인트를 열고, 고치고, 함께 편집하는 웹 오피스**

[![CI](https://github.com/creepereye1204/myoffice/actions/workflows/ci.yml/badge.svg)](https://github.com/creepereye1204/myoffice/actions/workflows/ci.yml)
![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.115-009688?logo=fastapi&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES%20Modules-F7DF1E?logo=javascript&logoColor=black)
![ONLYOFFICE](https://img.shields.io/badge/ONLYOFFICE-9.2-FF6F3D)
![WebAssembly](https://img.shields.io/badge/HWP-WebAssembly-654FF0?logo=webassembly&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)

<a href="https://www.myoffice.p-e.kr"><img src="https://img.shields.io/badge/%EC%84%9C%EB%B9%84%EC%8A%A4_%EB%B0%94%EB%A1%9C%EA%B0%80%EA%B8%B0-1d4ed8?style=for-the-badge&logo=googlechrome&logoColor=white" alt="서비스 바로가기"></a>
<a href="#아키텍처"><img src="https://img.shields.io/badge/%EC%95%84%ED%82%A4%ED%85%8D%EC%B2%98-334155?style=for-the-badge&logo=diagramsdotnet&logoColor=white" alt="아키텍처"></a>
<a href="docs/troubleshooting-log.md"><img src="https://img.shields.io/badge/%EC%9E%A5%EC%95%A0_%EB%8C%80%EC%9D%91_%EC%9D%B4%EB%A0%A5-dc2626?style=for-the-badge&logo=checkmarx&logoColor=white" alt="장애 대응 이력"></a>
<a href="docs/deploy-and-rollback.md"><img src="https://img.shields.io/badge/%EB%B0%B0%ED%8F%AC%EC%99%80_%EB%A1%A4%EB%B0%B1-059669?style=for-the-badge&logo=githubactions&logoColor=white" alt="배포와 롤백"></a>

</div>

---

## 미리 보기

<table>
<tr>
<td width="50%"><img src="docs/images/demo-hwp.gif" alt="한글 문서 편집"><p align="center"><b>한글(HWP) 편집</b><br>설치 없이 브라우저(WASM)에서 열고 저장</p></td>
<td width="50%"><img src="docs/images/demo-office.gif" alt="워드 문서 편집"><p align="center"><b>워드·엑셀·파워포인트</b><br>ONLYOFFICE 편집기, 30초 자동 저장</p></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/demo-realtime.gif" alt="실시간 공동 편집"><p align="center"><b>실시간 공동 편집</b><br>두 사람의 입력과 커서가 바로 보임</p></td>
<td width="50%"><img src="docs/images/demo-home.gif" alt="파일 관리"><p align="center"><b>파일 관리</b><br>폴더, 검색, 종류별 보기</p></td>
</tr>
</table>

## 주요 기능

| 분류 | 기능 |
|---|---|
| 📝 **문서** | 워드·엑셀·파워포인트, 한글·한셀·한쇼 새로 만들기와 편집. 한글은 [rhwp](https://github.com/edwardkim/rhwp) WASM 편집기, 오피스 문서는 ONLYOFFICE |
| 👥 **공동 편집** | 오피스 문서는 글자 단위 동시 편집. 한글은 한 명씩 편집하고 나머지는 저장 즉시 갱신(편집 요청 → 넘기기). 접속자와 커서·선택 영역 표시 |
| 🔗 **공유** | 아이디별 보기/편집 권한, 로그인 없이 여는 공유 링크 |
| 💾 **저장** | 자동 저장(오피스 30초, 한글은 입력이 멈추고 5초 뒤), 어디서든 Ctrl+S로 서버 저장, 버전 충돌 확인 |
| 🖼️ **이미지** | 브라우저 편집기, 카카오톡 이모티콘 규격 캔버스와 검사, GIF 프레임·PSD 레이어 편집, 배경 제거 |
| 📄 **PDF·OCR** | 페이지 회전·삭제·순서 변경·나누기·합치기, 이미지 → PDF, 한국어·영어 글자 인식과 검색 가능한 PDF |
| 🔄 **변환** | 문서 형식 간 사본 변환(한글 → 워드/PDF 포함), 이미지 형식·크기 일괄 변환 |
| 🛠️ **운영** | 관리자 콘솔(사용자·문서·의견·에러·서버 상태), 의견 접수와 AI 검토, 승인한 의견의 AI 자동 수정 PR |

## 엔지니어링 포인트

- **개발계·운영 분리와 무중단 배포:** 데이터와 비밀값을 운영과 나눈 개발계에서 전체 테스트를 통과한 커밋만 운영자 명령 하나로 블루/그린 전환한다. 이상이 생기면 자동으로 롤백한다([환경 분리와 배포 흐름](#환경-분리와-배포-흐름)).
- **로딩 속도:** WASM·글꼴을 Brotli로 미리 압축하고 같은 출처에서 제공한다. 한글 편집기 전송량을 27.9MB에서 7.2MB로 74% 줄였다.
- **관측:** Prometheus·Grafana·Loki로 요청 구간(DNS·TLS·TTFB), API p95, 컨테이너 자원, 브라우저·서버 오류를 수집하고 메일로 알린다.
- **보안:** scrypt 비밀번호, 해시로만 저장하는 세션 토큰, HMAC 서명 내부 주소와 JWT, 가입·로그인 시도 제한. 오류 로그에서는 문서 내용과 식별 정보를 지운다.
- **테스트:** API pytest 약 200개, Playwright E2E 70개. 실제 HWP·오피스 변환, 공동 편집 커서, 공유 권한까지 확인한다.
- **실제 운영 장애 대응:** HAProxy 전체 장애, SQLite 동시성 500, 거짓 롤백, 디스크 I/O 병목 등의 원인과 해결을 수치와 함께 [장애 대응 이력](docs/troubleshooting-log.md)에 정리했다.

## 환경 분리와 배포 흐름

코드는 **CI → 개발계 → 운영** 세 단계를 거친다. 앞 단계를 통과한 커밋만 다음 단계로 간다. 운영 반영은 운영자 명령 하나(`tools/release.sh`)로 한다.

```mermaid
flowchart LR
  P["git push<br/>(main)"] --> CI["GitHub CI<br/>lint · 비밀값 스캔<br/>격리 API 테스트"]
  CI -- 통과 --> DEV["개발계<br/>tools/dev.sh deploy<br/>전체 API + 브라우저 E2E"]
  DEV -- "검증 기록<br/>(커밋 단위)" --> REL["tools/release.sh<br/>CI·개발계 통과 확인"]
  REL --> IDLE["운영 대기 색상<br/>빌드 · API 테스트"]
  IDLE --> SW["블루/그린 전환<br/>무중단"]
  SW --> W["10분 감시<br/>API 상태 · 5xx 비율"]
  W -- 정상 --> TAG["배포 태그"]
  W -- 이상 --> RB["자동 롤백<br/>직전 색상"]
```

| | CI | 개발계 | 운영 |
|---|---|---|---|
| 실행 위치 | GitHub Actions | 배포 서버의 별도 컨테이너(`rhwp-dev`, `api-dev`, `web-dev`) | 블루/그린 두 벌(`api-blue/green`, `web-blue/green`) |
| 데이터 | 실행마다 비우는 임시 저장소 | 운영과 분리된 빈 데이터, 테스트 계정 | 실제 사용자 데이터 |
| 비밀값 | 실행마다 무작위 생성 | 개발계 전용 서명 키·관리자 비밀번호 | 운영 `.env` |
| 접근 | — | 내부망·VPN(tailscale)만 허용 | 공개 |
| 검증 | lint, gitleaks, API 테스트 약 190개 | ONLYOFFICE·AI 연동 포함 API 약 200개, Playwright E2E 70개 | 대기 색상 API 테스트, 전환 후 지표 감시 |

- **같은 커밋만 승격:** 개발계 검증 기록은 커밋 해시로 남는다. `tools/release.sh`는 운영에 올릴 커밋이 GitHub `main`과 같은지, CI가 통과했는지, 개발계 검증 기록과 같은 커밋인지 확인한다. 하나라도 다르면 멈춘다.
- **사용자 보호:** 실시간 공동 편집 방이 열려 있으면 비워질 때까지 전환을 미룬다.
- **언제든 되돌리기:** 직전 버전이 대기 색상에 그대로 남아 있어 `tools/release.sh rollback`으로 바로 돌아간다. 배포 태그로 이전 버전 어디로든 다시 배포할 수 있다.

## 기술 스택

| 영역 | 사용 기술 |
|---|---|
| 프론트엔드 | Vanilla JS(ES Modules), rhwp-studio(WASM), ONLYOFFICE Docs API, pdf-lib, pdf.js, Tesseract.js, ONNX Runtime Web |
| 백엔드 | Python 3.12, FastAPI, SQLite(WAL), WebSocket, Pillow |
| 문서 서버 | ONLYOFFICE Document Server 9.2 (공동 편집, x2t 변환) |
| 인프라 | Docker Compose, nginx(블루/그린 라우터), HAProxy(TLS), Ollama(로컬 LLM) |
| 관측 | Prometheus, Grafana, Loki, Promtail, cAdvisor |
| 품질 | GitHub Actions, ruff, ESLint, gitleaks, pytest, Playwright |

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

<details>
<summary><b>구성 요소와 주요 흐름</b></summary>

| 구성 요소 | 하는 일 |
|---|---|
| 브라우저 | 홈(`index.html`·`js/pages/home.js`)과 편집(`edit.html`·`js/pages/edit.js`) 화면. 한글은 **rhwp-studio**(wasm)가 브라우저 안에서 읽고 쓴다. 워드·엑셀·파워포인트(한셀·한쇼 포함)는 ONLYOFFICE 편집기 화면이 iframe 으로 뜬다. `js/shared/rum.js` 가 요청 구간별 시간을 API 로 보낸다. |
| HAProxy | 서버의 여러 프로젝트가 같이 쓰는 앞단. TLS 인증서, 도메인별 백엔드 연결. 도커 DNS 로 컨테이너 IP 를 따라가서 재배포 후 재시작이 필요 없다. |
| rhwp-web (nginx) | 운영 요청을 활성 색상으로 보내는 라우터. 같은 출처 프록시: `/office/` → ONLYOFFICE, `/api/` → API, `/grafana/` → Grafana(서버 자신만 허용, 외부는 403. tailscale에서는 tailscale 주소의 개발계 라우터(`:18100/grafana/`)). |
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

</details>

## 폴더 구조

```
api/app/                FastAPI (구조 설명: api/app/README.md)
  main.py               앱 생성, 미들웨어, 라우터 등록
  container.py          서비스 조립 지점
  core/                 설정, 보안 도구, 저장소, 지표 (도메인 공통)
  domains/<도메인>/     auth, files, sharing, office, drive, admin, feedback, pipeline, telemetry
                        각 도메인은 router.py, service.py, schemas.py
frontend/public/        정적 웹 (HTML 페이지는 루트)
  js/pages/             화면별 진입 코드
  js/features/<기능>/   이미지 편집기, PDF 도구, OCR, 변환, 배경 제거 등과 워커
  js/shared/            API 클라이언트, 오류·성능 수집
deploy/nginx/           블루/그린 라우터, 개발계 라우터
tests/                  api(pytest), e2e(Playwright), ci(격리 실행)
tools/                  배포(dev.sh, release.sh, bluegreen.sh), 보고서, AI 수정 러너
monitoring/             Prometheus, Grafana, Loki 설정
docs/                   구조, 배포, 모니터링, 장애 이력 문서
```

## 시작하기

```bash
cp .env.example .env   # 값 채우기 (openssl rand -hex 32)
mkdir -p data && chmod 777 data
tools/bluegreen.sh init
docker compose up -d prometheus grafana loki promtail cadvisor
```
- 미리보기는 호스트 루프백 `127.0.0.1:18090`에만 게시한다. 앞단 리버스 프록시는 `rhwp_default` 네트워크의 `rhwp-web:80`과 `rhwp-api:8000`에 연결한다. 기존 설치의 최초 전환은 [배포와 롤백](docs/deploy-and-rollback.md)을 따른다.
- 도메인은 코드에 넣지 않는다: 프론트는 `www.X` → `api.X`, ONLYOFFICE는 같은 출처 `/office/`. CORS만 compose의 `CORS_ORIGINS`로 설정.

<details>
<summary><b>구현 세부</b></summary>

- 인증: `POST /api/auth/login` → 세션 토큰을 `Authorization: Bearer` 로. DB는 `data/app.db`(SQLite, 비밀번호 scrypt, 토큰은 해시만 저장)
- 관리자: 첫 실행 때 `.env`의 `ADMIN_USERNAME`/`ADMIN_PASSWORD`로 생성.
- 파일: `data/ws/<계정 폴더>/<id>/`. 한도: 파일 50MB, 계정당 50MB/300개 (compose env).
- Office 파일: ONLYOFFICE가 `http://web:8080/internal/dl/...`(HMAC 서명)로 받고, 저장은 `/internal/callback/...`(서명 + JWT).
- HWP 파일: 브라우저의 rhwp 편집기가 `exportHwp/exportHwpx` → `PUT /api/files/{id}/content` (잠금 + 버전 확인).
- 변환/PDF: ONLYOFFICE ConversionService.
- 로딩 속도: 빌드 때 HWP 글꼴을 같은 출처로 내려받아 TTF로 풀고 brotli 미리 압축(woff2 풀기 시간 제거), wasm도 brotli, 홈 화면에서 유휴 시간에 HWP·ONLYOFFICE 편집기 미리 받기.
- 리버스 프록시(앞단): 실제 IP 전달(`X-Forwarded-For`, 가입·로그인 시도 제한용)과 긴 WebSocket 타임아웃이 필요.
- 비밀값: `.env` (JWT_SECRET, SIGN_SECRET, ADMIN_PASSWORD) — 커밋 금지.

</details>

## 문서

| 문서 | 내용 |
|---|---|
| [구조](docs/architecture.md) | 요청 경로, 편집기, 실시간 공유 |
| [배포와 롤백](docs/deploy-and-rollback.md) | 개발계 검증 → 운영 반영, 블루/그린, 롤백 |
| [테스트](docs/testing.md) | API·브라우저 테스트, CI |
| [모니터링과 오류](docs/monitoring-and-errors.md) | 지표, 로그, 알림 |
| [관리자와 의견](docs/admin-and-feedback.md) | 관리자 화면, 의견, AI 수정 파이프라인 |
| [장애 대응 이력](docs/troubleshooting-log.md) | 실제 운영 장애와 해결 |
| [결정 기록](docs/decisions.md) | 설계 결정 |

## 운영 상세

<details>
<summary><b>관리자</b></summary>

- `/admin`의 **개요**, **사용자**, **문서**, **의견**, **에러**, **서버 상태** 탭을 사용합니다. 탭은 URL 해시에 유지되며 개요와 서버 상태는 화면에 표시되는 동안 60초마다 갱신됩니다.
- 사용자 탭에서 계정과 가입 설정을 관리합니다. 최근 로그인은 기존 로그인 기록을 사용합니다. 문서 통계와 생성 추이는 현재 저장된 문서를 기준으로 계산하며, 데이터 디렉터리 용량에는 문서 본문 용량이 포함됩니다.
- 에러 탭은 기본으로 테스트 기록을 제외합니다. 서버 상태에서 ONLYOFFICE, 데이터 볼륨, 최근 1시간 API 지표와 Grafana를 확인할 수 있습니다.

</details>

<details>
<summary><b>모니터링</b></summary>

- Grafana는 tailscale 주소의 개발계 라우터(`:18100/grafana/`)로 연다. 공개 주소는 외부에서 403이다(`deploy/nginx/grafana-public.conf`). `admin`과 `.env`의 `GRAFANA_ADMIN_PASSWORD`로 처음 로그인한다. 실행 전에 비밀번호를 설정한다.
- 브라우저 패널은 리소스 종류별 DNS·TCP·TLS·응답 대기(TTFB)·다운로드 시간의 p50/p95, 전체 시간, 전송량과 캐시 적중률을 보여 준다. `page`에서 홈과 편집 화면을 선택할 수 있다.
- API 패널은 라우트별 응답 헤더까지 걸린 p95 시간, 초당 요청 수, 수신 및 응답 바이트를 보여 준다. ONLYOFFICE 패널에는 변환과 강제 저장 시간이 표시된다.
- 컨테이너 패널은 웹·API·ONLYOFFICE의 네트워크 송수신량과 컨테이너별 CPU·메모리 사용량을 보여 준다.
- Prometheus는 30일간 메트릭을 보관한다. API 메트릭 포트 `9000`은 도커 네트워크 내부에서만 사용한다.

</details>

<details>
<summary><b>테스트 실행</b></summary>

```bash
WEB_URL=https://www.<도메인> API_URL=https://api.<도메인> tests/run-api-tests.sh   # API (pytest, 도커 안에서)
WEB_URL=https://www.<도메인> API_URL=https://api.<도메인> tests/e2e/run.sh         # 브라우저 E2E (Playwright)
```
관리자 비밀번호는 `.env`에서 읽어 테스트 계정을 만들고, 끝나면 지운다. 관리자 대시보드 API는 API 의존성과 pytest를 설치한 환경에서 `python -m pytest tests/api/test_admin_dashboard.py`로 오프라인 검증할 수 있다.

</details>

<details>
<summary><b>에러 로그</b></summary>

- 브라우저는 운영 호스트에서 JavaScript 예외, 처리되지 않은 Promise 거부, API 5xx·네트워크 오류, 오류 토스트, 편집기 열기·저장 오류를 모읍니다. 같은 페이지에서 반복되는 오류는 한 번만 보내며 페이지당 최대 20건을 보냅니다. 빌드는 웹 문서의 수정 시각으로 표시합니다.
- API는 처리되지 않은 예외, 5xx 응답, ONLYOFFICE 콜백·변환 실패를 기록합니다. API 응답의 `X-Request-ID`로 브라우저와 서버 로그를 찾을 수 있습니다. 계정 ID는 API가 인증한 경우에만 로그에 남깁니다.
- 수집기는 오류 진단 필드만 전송합니다. 요청·응답 본문, 문서 내용, 제목, 파일 이름, 파일 ID, 공유 토큰, 이메일, URL 쿼리는 수집 대상에서 제외하며 오류 메시지와 스택에서도 식별 정보를 제거합니다.
- UTC 일자별 JSONL은 API 컨테이너의 `/data/logs/` (호스트의 `data/logs/`)에 저장됩니다. 파일 이름은 `client-errors-YYYY-MM-DD.jsonl`과 `server-errors-YYYY-MM-DD.jsonl`입니다. Grafana의 `/grafana/`에서 **알오피스 — 에러** 대시보드를 열면 Loki에 수집된 오류 추이와 최근 로그를 볼 수 있습니다. 로그 보존 기간은 30일입니다.
- 저장된 로그 요약은 저장소에서 `python3 tools/errors_report.py --days 7`로 확인합니다. 다른 디렉터리는 `--log-dir`로 지정합니다. 자동 테스트가 남긴 기록은 기본으로 빠지며, 함께 보려면 `--include-tests`를 붙입니다.

</details>

<details>
<summary><b>의견 보내기</b></summary>

내용 입력란에 이미지를 끌어 놓거나 붙여넣고, 파일 선택으로도 첨부할 수 있습니다. PNG, JPEG, WebP, GIF는 장당 5MB까지 최대 3장을 받습니다. 이미지는 긴 변 1920px 이하의 WebP로 저장되고 메타데이터가 제거됩니다. 움직이는 GIF는 첫 프레임을 사용합니다. 첨부는 관리자 의견 탭에서 볼 수 있으며 해당 의견을 삭제하면 함께 삭제됩니다.

홈 상단과 편집기 상단의 **의견 보내기**에서 버그, 제안, 기타 의견을 보낼 수 있습니다. 공유 링크로 편집기를 연 손님도 이용할 수 있습니다. 답장용 이메일과 최근 오류 요약 첨부는 선택입니다. 전송할 환경 정보는 대화상자 하단에 표시됩니다.

관리자는 `/admin`의 **의견**에서 접수 내역을 확인하고 상태를 바꿀 수 있습니다. 오류를 첨부한 의견의 세션 ID는 `data/logs/`의 `sessionId`와 대조할 수 있습니다. 서버에서는 `python3 tools/feedback_report.py --days 7 --status new`로 최근 새 의견을 조회할 수 있습니다.

</details>

<details>
<summary><b>의견 AI 수정 러너</b></summary>

관리자가 승인한 의견을 호스트 Codex CLI로 수정하고 PR 검토와 운영 배포 승인을 거친다. 설치, 시작 및 중지 방법은 [AI 수정 파이프라인](docs/admin-and-feedback.md#ai-수정-파이프라인)을 참고한다.

</details>

<details>
<summary><b>공개 페이지와 쿠팡 파트너스 배너</b></summary>

서비스 소개(`/about`), 개인정보처리방침(`/privacy`), 오픈소스 및 고지(`/licenses`)는 로그인 없이 볼 수 있습니다. 홈과 로그인 화면의 하단에서 세 페이지로 이동할 수 있습니다.

쿠팡 파트너스 승인 후 `frontend/public/js/shared/ads.js` 상단의 `COUPANG`에 발급받은 배너 ID, 추적 코드, 템플릿, 너비와 높이를 입력합니다. 기본값 `null`에서는 배너와 빈 영역이 표시되지 않습니다. 배너는 홈 파일 목록 아래와 서비스 소개 페이지 하단에만 표시하며, 각 배너 바로 아래에 필수 수수료 고지 문구를 표시합니다.

</details>

<details>
<summary><b>rhwp-studio 업데이트</b></summary>

`frontend/public/rhwp/`는 https://edwardkim.github.io/rhwp/ 빌드를 sw.js precache 목록 + wasm 2개로 미러한 것.
버전을 올리려면 같은 방식으로 다시 받고 `frontend/public/vendor/rhwp-editor/`(npm @rhwp/editor)도 같은 버전으로 맞춘다.

</details>

## 서드파티

- `frontend/public/rhwp/`, `frontend/public/vendor/rhwp-editor/` — [edwardkim/rhwp](https://github.com/edwardkim/rhwp) (MIT). 포함 글꼴은 각 글꼴 라이선스를 따른다.
- ONLYOFFICE Document Server — AGPL-3.0 (공식 도커 이미지를 그대로 사용).

이전 오프라인 앱은 Git 태그 `archive/app-ubuntu`, `archive/app-windows`, `archive/app-android`, `archive/local-mode`와 [GitHub 릴리스](https://github.com/creepereye1204/myoffice/releases)에 보관되어 있다.
