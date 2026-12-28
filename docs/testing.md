언제 읽나 — API 또는 브라우저 변경을 검증하거나 실패한 테스트를 다시 실행할 때 읽는다.

# 테스트

저장소 루트에서 실행한다.

```sh
tests/run-api-tests.sh
tests/e2e/run.sh
tests/e2e/run.sh office.spec.js --workers=1
```

## CI

GitHub Actions(`.github/workflows/ci.yml`)가 `main` 푸시와 모든 PR에서 실행한다. 저장소를 읽기만 하고 서버에 접속하거나 배포하지 않는다.

| 작업 | 내용 | 로컬 실행 |
|---|---|---|
| Lint | Python `ruff`(`ruff.toml`), 프론트엔드 `eslint`(`eslint.config.mjs`, 직접 작성한 `frontend/public/js/**/*.js`만) | `ruff check .` · `npm ci && npm run lint` |
| 비밀값 스캔 | 전체 이력을 gitleaks로 검사한다. 외부 라이브러리 폴더만 제외한다(`.gitleaks.toml`). | 워크플로의 `docker run` 줄 |
| API 테스트 | API 이미지를 빌드해 빈 데이터와 실행마다 새로 만든 비밀값으로 띄우고 pytest를 실행한다. ONLYOFFICE·Ollama가 필요한 테스트(`onlyoffice`, `ollama` 표시)는 건너뛴다. | `tests/ci/run-api-ci.sh` |
| 러너 단위 테스트 | AI 수정 러너 | `python -m unittest discover -s tests/ai-pipeline` |

`tests/ci/run-api-ci.sh`는 새 Docker 네트워크를 만들지 않는다. 배포 호스트의 Docker 네트워크 주소 풀이 가득 차 있어서, 테스트 컨테이너가 API 컨테이너의 네트워크를 같이 쓴다.

## 실서버 테스트

API 실행기는 pytest를 실서버에 연결한다. 실행기가 `.env`의 관리자 자격 증명을 환경 변수로 넘기고, `tests/api/conftest.py`가 환경 변수에서 읽는다. 관리자 대시보드의 일부 테스트는 로컬 ASGI 앱에서 실행한다.

E2E 실행기는 Playwright와 기본 브라우저 `/usr/bin/google-chrome`을 사용한다. 대상은 실서버다. ONLYOFFICE Community는 변환기가 하나라 병렬 변환이 밀릴 수 있다. 실패 원인을 판단하기 전에 다른 E2E 실행이 끝날 때까지 기다리고 실패한 스펙이나 케이스만 `--workers=1`로 다시 실행한다.

E2E 종료 정리는 `tests/e2e/.created-accounts`에 기록한 계정만 삭제한다. 운영에 실제 사용자가 있으므로 이름 패턴으로 삭제하지 않는다. 오류 도구는 `API_TEST_ERROR`와 `E2E_TEST_ERROR`를 기본 제외한다. 의견 도구는 `API_TEST_FEEDBACK`로 시작하는 기록을 제외한다.

## API

| 파일 | 범위 |
|---|---|
| `tests/api/test_accounts.py` | 가입·로그인·세션, 관리자 사용자 관리, 공유 권한, PDF 내보내기 |
| `tests/api/test_files.py` | 파일 생성·업로드·목록·저장, 버전, 변환, ONLYOFFICE 설정·서명·CORS |
| `tests/api/test_share_realtime.py` | 공유 링크 권한, WebSocket 인증·접속자·포인터·편집 잠금 |
| `tests/api/test_concurrency.py` | 동시 요청·로그인, 저장 중 다운로드 |
| `tests/api/test_rum.py` | 브라우저 측정 비콘과 입력 검증 |
| `tests/api/test_client_errors.py` | 오류 비콘, 잘못된 입력, 본문 크기와 호출 제한 |
| `tests/api/test_feedback.py` | 의견 입력 검증, 이미지·크기 제한, 권한과 호출 제한 |
| `tests/api/test_admin_dashboard.py` | 관리자 권한과 집계, Prometheus 장애, 의견 이미지 조회·삭제·검증 |

## 브라우저

| 파일 | 범위 |
|---|---|
| `tests/e2e/auth.spec.js` | 가입·로그인 복귀, 관리자 접근·계정 중지, 사용자 공유, PDF |
| `tests/e2e/home.spec.js` | 새 문서 메뉴, 업로드·검색·이름 변경·삭제, 변환, 모바일 |
| `tests/e2e/hwp.spec.js` | HWP/HWPX, 자동·수동 저장과 Ctrl+S, 공유 잠금·실시간 갱신 |
| `tests/e2e/office.spec.js` | ONLYOFFICE 열기·공동 편집·저장, 공유, 제목 갱신, Ctrl+S |
| `tests/e2e/cursors.spec.js` | 공유 문서에서 상대의 포인터와 이름 표시 |
| `tests/e2e/errors.spec.js` | 브라우저 오류 비콘 |
| `tests/e2e/feedback.spec.js` | 이미지가 첨부된 의견 제출 |
| `tests/e2e/kakao-emoticon.spec.js` | 로컬 정적 파일과 모의 API로 이모티콘 프리셋, 실행 취소, 규격 검사, 아이콘·WebP 다운로드, 외곽선, 가운데 맞추기, 안전 여백 가이드 검증 |
| `tests/e2e/admin.spec.js` | 모바일 관리자 탭과 URL 선택 상태 |

## README 사용 장면 GIF

`tools/record-demo.sh [장면...]`은 개발계(빈 데이터)에서 `tests/e2e/demo/scenes.demo.js`의 장면을 녹화한다. 결과는 `docs/images/demo-<장면>.gif`로 저장된다. 장면은 `home`, `hwp`, `office`, `realtime`이다. 이번 실행에서 만든 테스트 계정만 지우고, 녹화에서는 광고 배너를 숨긴다. 화면이 바뀌면 다시 녹화해서 커밋한다.
