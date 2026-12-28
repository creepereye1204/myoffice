언제 읽나 — 요청 경로, 편집기, 저장소 또는 실시간 공유를 바꿀 때 읽는다.

# 서비스 구조

| Compose 서비스 | 역할 |
|---|---|
| `web` | 고정 nginx 라우터 `rhwp-web`. 활성 색상과 대기 색상의 요청을 분기한다. |
| `web-blue`, `web-green` | 같은 nginx 이미지 정의로 색상별 빌드. 정적 파일, rhwp WASM과 압축 자산을 제공한다. |
| `api-blue`, `api-green` | 같은 FastAPI 이미지 정의로 색상별 빌드. 색상당 Uvicorn 워커 한 개, HTTP 8000과 Prometheus 9000. |
| `onlyoffice` | ONLYOFFICE Document Server Community 9.2. 오피스 편집과 공동 편집, 형식 변환을 맡는다. |
| `ollama` | `rhwp-ollama`에서 GPU로 의견을 검토한다. 모델은 외부 볼륨 `rhwp_ollama`에 저장한다. |
| `prometheus`, `cadvisor` | Prometheus가 API 지표와 cAdvisor의 컨테이너 지표를 수집한다. |
| `grafana` | `/grafana/`에서 지표와 로그를 표시한다. |
| `loki`, `promtail` | Promtail이 오류 로그를 읽어 Loki로 보낸다. |

공용 HAProxy는 `~/Docker/Proxy`에서 TLS를 종료한다. 기존 백엔드 주소는 라우터의 컨테이너 이름 및 Docker 네트워크 별칭으로 유지한다.

```text
www → HAProxy → rhwp-web:80 ─┬─ 정적 파일 → web-{활성}
                             ├─ /api/, /ws/, /dl/ → api-{활성}:8000
                             ├─ /office/ → onlyoffice
                             └─ /grafana/ → grafana
api → HAProxy → rhwp-api:8000 (라우터 별칭) → api-{활성}:8000
ONLYOFFICE → web:8080 → /internal/ → api-{활성}:8000
호스트 127.0.0.1:18090 → rhwp-web:8081 → web-{대기}, api-{대기}
호스트 127.0.0.1:18091 → rhwp-web:8082 → /internal/pipeline/ → api-{활성}:8000
Prometheus → api-blue:9000, api-green:9000 (job=api, color=blue/green)
api-blue, api-green → rhwp-ollama:11434 (Docker 내부)
```

웹 공개 리스너는 `/internal/`을 차단한다. 기존 API 호스트와 전환 전에 발급된 `http://api:8000` 콜백 링크는 기존 HMAC 서명 다운로드·콜백 경로만 계속 사용할 수 있다. 실시간 방 집계는 Docker 네트워크의 8080번에서만 라우팅된다.

한글 문서는 브라우저의 rhwp WASM 편집기에서 열고 API로 저장한다. docx, xlsx, pptx, hcell, hshow는 ONLYOFFICE에서 연다. 브라우저가 API에서 편집기 설정을 받고, ONLYOFFICE가 API에서 문서를 내려받는다. 저장 결과는 ONLYOFFICE의 콜백으로 API에 돌아온다.

실시간 방은 `/ws/files/{id}`다. 접속자와 포인터를 표시하고 한글 편집 잠금과 저장 알림을 전달한다. 사용자 위치 표시는 현재 마우스 포인터만 공유한다. 오피스 문서의 글자 단위 공동 편집은 ONLYOFFICE의 WebSocket이 처리한다.

## 첫 페이지 미리보기

이미지를 제외한 문서를 저장하면 파일별로 3초간 연속 저장을 모은 뒤 단일 작업자가 ONLYOFFICE로 첫 페이지를 PNG로 변환하고 WebP로 저장한다. 변환 중 버전이나 내용 식별자가 바뀌면 결과를 버린다. `GET /api/files/{fid}/preview`는 원본과 같은 접근 권한을 검사하고 현재 버전과 일치하는 `preview.webp`만 반환한다. 없거나 오래된 경우 404를 반환하고 생성을 예약한다. 편집기가 준비되면 미리보기를 닫는다.

## 이미지 편집

새 이미지는 흰색 1280×720 PNG다. 이미지는 같은 출처의 miniPaint iframe에서 편집하며, API는 Pillow로 래스터 파일 형식을 확인하고 PNG·JPG·WEBP 변환을 제공한다. GIF·WEBP 변환 사본은 첫 프레임을 사용한다.

나가기 확인은 마지막 저장 이후 miniPaint 편집 기록이 바뀐 경우에만 표시한다. `vendor/minipaint/index.html`은 번들보다 먼저 `js/features/image-editor/minipaint-leave.js`를 불러와 miniPaint 자체의 나가기 확인 등록을 막는다. miniPaint를 업그레이드하면 이 스크립트 태그를 다시 넣는다. 루트의 `/minipaint-leave.js` 심볼릭 링크가 기존 경로를 유지한다.

PNG·JPG/JPEG·WEBP·GIF·PSD는 같은 형식으로 덮어쓰고 마지막 저장을 적용한다. BMP·SVG의 편집 결과는 로그인한 편집자가 작업 공간에 PNG 사본으로 저장한다. 보기 권한은 저장할 수 없다.

SVG 응답에는 `image/svg+xml`, CSP `sandbox`, `nosniff`를 적용한다. 다운로드 링크는 첨부 파일로 제공한다. 브라우저는 SVG를 이미지로 디코딩한 뒤 캔버스에 그리며, 서버 변환은 Pillow로 읽는 래스터 파일을 지원한다. 이미지 파일은 ONLYOFFICE와 실시간 편집 방을 사용하지 않는다.

### 레이어, 애니메이션, 영역 가리기

PSD 파일은 브라우저의 ag-psd로 읽고 쓴다. 레이어를 불러올 때 순서, 이름, 위치, 불투명도, 표시 상태를 보존하고 그룹을 펼친다. 저장할 때는 각 레이어의 픽셀과 합성 이미지를 기록한다. API는 파일 크기 제한과 PSD 서명 및 버전(1 또는 2)을 확인한다.

GIF는 gifuct-js로 프레임별 표시 영역과 처리 방식을 적용해 합성하고 각 프레임을 레이어로 불러온다. 편집자는 ‘도구’에서 miniPaint 애니메이션 도구를 열 수 있다. 저장할 때는 gif.js 워커가 레이어를 아래에서 위 순으로 인코딩하고 이름에 적힌 프레임 지연 시간(기본 100밀리초)을 적용한다. API는 Pillow로 GIF 프레임을 검증한다. 로그인한 편집자는 레이어가 두 개 이상인 이미지를 GIF 사본으로 저장하고 다운로드할 수 있다.

‘도구’의 모자이크/흐림 가리기는 선택 영역이나 캔버스에서 드래그한 영역에 효과를 적용한다. 결과는 실행 취소할 수 있는 새 레이어에 추가한다.

### 카카오톡 이모티콘

편집 권한이 있는 사용자는 ‘도구 → 카카오톡 이모티콘’에서 유형과 크기를 골라 투명 캔버스를 만들 수 있다. 기존 캔버스 크기와 레이어는 miniPaint 실행 취소로 복구할 수 있다. 일반·큰·미니 이모티콘과 키보드 아이콘의 크기, 구성과 용량은 `js/features/image-editor/minipaint-ko.js`에 정의한다.

‘규격 검사’는 선택한 유형의 픽셀 크기, 투명 배경, 브라우저에서 인코딩한 파일의 실제 용량을 확인한다. 움직이는 WebP를 선택하면 보이는 miniPaint 레이어를 아래에서 위 순서로 렌더링하고 프레임 수를 확인한다. 미니 유형은 브라우저 WebP 품질값 100을 요청한다. 다운로드는 프레임별 WebP를 RIFF 애니메이션으로 묶으며 공통 프레임 간격을 적용한다. 키보드 아이콘은 합성 이미지를 비율에 맞춰 78×78 투명 캔버스에 배치하며 PNG와 WebP에 72dpi 메타데이터를 기록한다. 검사와 다운로드는 브라우저에서 실행한다.

‘그리기와 레이어’의 손떨림 보정은 브러시의 포인터 좌표를 이전 표본과 섞는다. 브러시는 miniPaint의 둥근 캡과 연결을 사용한다. 선 다듬기는 선택한 레이어의 알파 가장자리를 보정한다. 스티커 외곽선은 선택한 레이어의 불투명 영역을 지정한 두께만큼 확장해 바로 아래에 추가한다.

안전 여백 가이드는 iframe의 화면 오버레이로 표시된다. 가운데 맞추기는 보이는 레이어를 합성한 투명 경계로 자르기 범위를 정하고, 지정한 최소 여백에 필요한 만큼 축소한다. 보이는 레이어가 하나면 합성 결과를 새 레이어로 넣는다. 여러 개면 애니메이션 프레임을 보존하기 위해 레이어마다 같은 자르기·배율·위치를 적용한 새 레이어를 넣는다. 원본 레이어는 숨긴다. 채팅방 미리보기는 어두운 배경과 밝은 배경에서 원본 픽셀 크기의 이미지를 표시한다. GIF 파일은 프레임을 재생한다.

홈에서 이미지 여러 개를 선택하면 지정한 이모티콘 규격에 비율을 유지해 맞춘 72dpi PNG를 번호순으로 내려받는다. 움직이는 원본은 첫 프레임을 사용하고 ZIP은 형식 변환과 같은 브라우저 워커에서 만든다.

### 배경 제거

편집자가 ‘배경 제거’를 누르면 전용 모듈 워커가 로컬 ONNX Runtime Web과 U²-Net u2netp 모델을 불러온다. 워커는 WASM 단일 스레드로 추론하고 모델 세션을 재사용한다. 현재 레이어를 합성한 이미지에 알파 마스크를 적용해 ‘배경 제거’ 레이어를 추가하고 기존 레이어는 숨긴다. 배경 제거에는 서버로 이미지를 전송하지 않는다. 처리한 JPG·JPEG는 투명도를 보존하기 위해 PNG 사본으로 저장한다.

## PDF 페이지 도구

PDF는 ONLYOFFICE에서 읽기 전용으로 연다. 소유자와 편집 권한이 있는 사용자는 ‘도구 → 페이지 정리’에서 회전·삭제·순서 변경·추출·나누기를 할 수 있다. PDF.js 워커는 화면에 들어온 페이지의 미리보기를 생성하고, pdf-lib는 브라우저에서 페이지를 편집한다. 편집 결과를 저장하면 API가 PDF 서명·권한·파일 버전·용량을 확인하고, 화면을 다시 불러와 새 버전을 연다.

홈에서 읽기 권한이 있는 PDF를 선택 순서대로 합칠 수 있다. 추출·나누기·합치기로 만든 파일은 로그인한 사용자의 작업공간에 일반 업로드로 저장되며 같은 용량 한도를 적용한다.

## 브라우저 형식 변환

홈의 선택 도구는 pdf-lib로 이미지를 순서대로 PDF에 넣고, 캔버스로 이미지의 형식과 최대 크기를 바꾼다. 애니메이션 이미지는 첫 프레임을, PSD는 합성 이미지를 사용한다. PDF 편집기의 ‘이미지로 내보내기’는 PDF.js로 선택한 페이지를 지정된 해상도(96·150·300 dpi)에서 PNG 또는 JPG로 렌더링한다.

작업 중 진행률을 표시하며 페이지나 이미지 사이에서 취소할 수 있다. 결과는 일반 업로드로 저장되어 파일 크기와 작업공간 한도를 적용받는다. PDF에서 내 파일에 저장할 수 있는 범위는 한 번에 최대 10페이지다. 여러 페이지와 일괄 변환 결과는 fflate 모듈 워커에서 ZIP으로 묶어 브라우저에서 다운로드한다.

## 작업 공간 폴더와 바탕화면

작업 공간의 `folders.json`에 폴더 ID, 이름, 상위 폴더, 생성 시간과 선택적인 배치 좌표를 기록한다. 기존 파일 디렉터리는 그대로 두고 `meta.json`의 `folder`와 `pos`로 위치를 연결한다. 상위 폴더 또는 파일의 폴더 값이 없거나 `null`이면 홈이다. 파일 개수와 용량 한도는 작업 공간 전체에 적용한다.

| 요청 | 동작 |
|---|---|
| `GET /api/folders`, `POST /api/folders` | 내 폴더 조회 및 생성. 생성 본문은 `{name, parent}`. |
| `PATCH /api/folders/{id}` | `name` 또는 `parent` 변경. |
| `DELETE /api/folders/{id}` | 빈 폴더 삭제. `?move_to_parent=1`은 직속 파일과 하위 폴더를 상위로 옮긴다. 이름이 충돌하면 삭제를 거절한다. |
| `PATCH /api/files/{id}/folder` | 소유자가 `{folder}`로 파일을 이동. |
| `PATCH /api/files/{id}/position`, `PATCH /api/folders/{id}/position` | 소유자가 정수 좌표 `{x, y}` 저장. 범위는 각 0~10000. |

폴더는 200개, 깊이 8단계까지 허용한다. 같은 상위 폴더에서 이름은 대소문자를 구분하지 않고 비교한다. 작업 공간 디렉터리 잠금으로 폴더 변경과 파일 배치 변경을 직렬화한다. JSON은 임시 파일을 쓴 뒤 교체하며, 파일 본문 저장은 파일 메타데이터 잠금 안에서 기존 배치를 보존한다. 공유받은 파일은 기존 공유 목록에서 열며 소유자의 폴더와 위치는 공개하지 않는다.

너비 900px 이상에서 바탕화면을 선택할 수 있다. 보기 방식은 브라우저에, 96px 간격의 배치는 서버에 저장한다. 검색이나 형식 필터를 사용하면 전체 폴더의 결과를 경로와 함께 목록으로 표시한다.

## 데이터

| 위치 | 내용 |
|---|---|
| `./data/app.db` | SQLite WAL 모드. 계정, 세션, 공유 권한, 의견 등을 저장한다. |
| `./data/ws/` | 작업 공간별 문서 본문과 메타데이터. |
| `./data/shares/` | 링크 공유 정보. |
| `./data/logs/` | 브라우저와 서버 오류 로그. |
| `./data/feedback/` | 의견 첨부 이미지. |

두 API는 동일한 로컬 데이터와 SQLite WAL을 사용한다. 스키마 변경은 두 버전에서 읽고 쓸 수 있는 추가 변경으로 유지한다. 실시간 방과 편집 잠금은 API 프로세스별 메모리에 있다.

의견 AI 검토는 SQLite의 상태 변경으로 작업을 가져오고 공유 데이터 디렉터리의 파일 잠금으로 두 색상에서 한 건씩 처리한다. Ollama는 호스트에 포트를 공개하지 않는다. 최초 배포 시 대기 색상 API 검증 전에 NVIDIA GPU와 `qwen2.5:7b-instruct`가 있는 기존 `rhwp_ollama` 볼륨을 확인하고 `docker compose up -d ollama`로 서비스를 시작한다.

의견 수정 작업의 상태와 관리자 승인은 공유 SQLite의 `fix_jobs`에 기록한다. 호스트 러너만 루프백 경로와 Bearer 토큰을 사용해 작업을 가져온다. 활성 API를 통과하며 공개 웹·API와 미리보기에서 이 경로는 404를 반환한다. 검증된 PR의 병합과 일반 배포는 최종 관리자 승인 이후에 진행한다. [관리자와 의견](admin-and-feedback.md#ai-수정-파이프라인)

근거는 [README.md 아키텍처](../README.md#아키텍처), [Compose](../docker-compose.yml), [nginx 설정](../frontend/nginx.conf), [API](../api/app/main.py), [실시간 방](../api/app/domains/sharing/service.py), [계정 저장소](../api/app/domains/auth/service.py)에서 확인한다.

## Google 로그인

Google 로그인은 인가 코드 흐름에 PKCE(S256), state, nonce를 사용한다. 시작, 콜백, 일회용 코드 교환은 API에서 처리하며, 호스트 전용 보안 쿠키로 시작한 브라우저를 확인한다. state는 10분, 로그인 교환 코드는 60초 동안 색상별 워커 메모리에 보관한다. 도중에 색상이 전환되거나 워커가 재시작되면 다시 로그인한다. 웹은 일회용 코드를 교환한 뒤 기존 로그인과 같은 세션을 저장한다.

SQLite 마이그레이션이 `users.google_sub` 열과 고유 인덱스를 추가한다. Google 계정은 이 ID로 찾으며, 기존 비밀번호 계정과 이메일로 연결하지 않는다. 이메일 주소는 새 아이디 생성에만 쓰고 보관하지 않는다. Google 계정의 비밀번호 로그인과 서비스 내 비밀번호 변경·재설정은 지원하지 않는다. 신규 Google 계정에도 가입 허용 설정을 적용한다.

### 글자 인식(OCR)

같은 출처의 Tesseract.js 워커가 한국어·영어 LSTM 모델을 불러와 IndexedDB에 캐시한다. 이미지 편집기의 합성 결과 또는 선택 영역, 홈에서 고른 이미지, PDF.js로 약 200dpi로 렌더링한 PDF 페이지를 순서대로 브라우저에서 인식한다. 취소하거나 작업을 마치면 워커를 종료한다. 결과를 저장할 때만 편집한 텍스트 또는 pdf-lib로 합친 검색 가능한 PDF를 파일 업로드 API에 보낸다.

### 설정

1. Google Cloud Console의 OAuth 동의 화면에서 사용자 유형을 **External**로 설정하고 `openid`, `email`, `profile` 범위를 추가한다. 테스트 상태라면 로그인할 Google 계정을 테스트 사용자로 등록한다.
2. OAuth 클라이언트 유형을 **웹 애플리케이션**으로 선택한다. 승인된 JavaScript 원본에 `https://www.myoffice.p-e.kr`, 승인된 리디렉션 URI에 `https://api.myoffice.p-e.kr/api/auth/google/callback`을 등록한다.
3. 운영 Compose의 `.env`에 `GOOGLE_CLIENT_ID`와 `GOOGLE_CLIENT_SECRET`을 설정한다. 두 값이 모두 있을 때만 기능이 켜진다. 기본 주소를 바꾸는 경우 `GOOGLE_REDIRECT_URI`와 `WEB_PUBLIC_URL`을 설정하고 Google 클라이언트 등록과 API CORS 허용 원본도 맞춘다. 후보 컨테이너는 별도 API 환경 파일을 사용하므로 운영 Google 키를 받지 않는다. 루프백 미리보기에서는 Google 로그인을 표시하지 않는다.
4. 외부 프록시의 접근·오류 로그에서 Google 콜백 쿼리를 기록하지 않도록 설정한다. 저장소의 nginx와 uvicorn 접근 로그는 해당 콜백을 제외하며 nginx의 콜백 경로 오류 로그도 비활성화한다.

[Google OpenID Connect 설정 안내](https://developers.google.com/identity/openid-connect/openid-connect)

## Google 드라이브

공개 호스트에서 `GOOGLE_CLIENT_ID`, `GOOGLE_PICKER_API_KEY`, `GOOGLE_APP_ID`(Cloud 프로젝트 번호)가 모두 설정되면 `/api/auth/config`가 브라우저 설정을 반환한다. Google Cloud에서 Drive API와 Picker API를 사용 설정하고 웹 원본과 Picker 키의 허용 사이트를 등록한다. 브라우저는 사용자가 가져오기나 저장을 누를 때 Google Identity Services로 `drive.file` 단기 액세스 토큰을 요청한다. API에는 JSON 본문으로 전달하며 액세스 토큰과 갱신 토큰을 저장하지 않는다.

Picker에서 선택한 바이너리 문서는 업로드와 같은 형식 검사 및 작업 공간 제한을 적용하고, 파일의 `meta.json`에 선택적인 `drive_file_id`를 기록한다. 기존 파일의 연결은 첫 Drive 저장 시 추가된다. Google Docs, Sheets, Slides는 각각 DOCX, XLSX, PPTX로 내보내어 가져오며 Drive에 저장하면 새 파일을 만든다.

소유자와 편집 권한 사용자는 Drive에 저장할 수 있다. 연결한 파일을 갱신하며 Google이 403 또는 404를 반환하면 새 파일을 만들고 연결을 바꾼다. 편집 화면에서는 편집 가능한 ONLYOFFICE 문서의 기존 `/api/files/{fid}/save` 강제 저장 플로우로 저장소 반영을 확인한 뒤 Drive로 보낸다. 한글 편집 화면도 변경 내용을 먼저 저장한다. 홈에서 저장하면 서버에 저장된 파일을 보낸다.

[Google Picker 웹 설정 안내](https://developers.google.com/workspace/drive/picker/guides/web-picker)
