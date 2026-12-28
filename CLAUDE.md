# 알오피스 작업 안내

알오피스는 브라우저에서 한글과 오피스 문서를 편집하고 공유하는 서비스다. 한글은 rhwp WASM 편집기에서 열고, 워드·엑셀·파워포인트·한셀·한쇼는 ONLYOFFICE로 연다. FastAPI가 계정, 파일, 공유를 관리한다. 설치와 사용법은 [README.md](README.md)를 읽는다.

## 지켜야 할 규칙

- 비밀번호, 토큰, `.env` 값, 개인 이메일, 실제 사용자 이름을 문서나 작업 파일에 쓰지 않는다.
- `.env`, 인증서, `data/`, `portfolio/`, `.oo-sdk-ref/`를 커밋하지 않는다.
- 배포 전에 커밋한다. 운영 반영은 개발계 검증을 마친 `main` 커밋만 `tools/release.sh`로 한다. 일반 배포에서 공용 HAProxy를 재시작하지 않는다.
- 테스트 계정은 해당 실행에서 기록한 계정만 지운다. 이름 패턴으로 지우지 않는다.
- 관리자 권한은 API로 바꾼다. SQLite를 직접 수정하지 않는다. 데이터 복원 전에는 사용자 확인을 받는다.

## 작업별로 읽을 문서

| 작업 | 읽을 문서 / 스킬 |
|---|---|
| 요청 경로, 편집기, 실시간 공유 | [구조](docs/architecture.md) |
| 개발계 검증과 운영 반영(`tools/dev.sh`, `tools/release.sh`) | [배포와 롤백](docs/deploy-and-rollback.md#개발계--운영-반영-기본-절차) · [deploy](.claude/skills/deploy/SKILL.md) |
| 블루/그린 배포와 최초 전환 | [배포와 롤백](docs/deploy-and-rollback.md) · [deploy](.claude/skills/deploy/SKILL.md) |
| 코드 롤백 | [배포와 롤백](docs/deploy-and-rollback.md) · [rollback](.claude/skills/rollback/SKILL.md) |
| 공용 프록시 설정 변경 | [배포와 롤백](docs/deploy-and-rollback.md) · [haproxy-change](.claude/skills/haproxy-change/SKILL.md) |
| 데이터 백업·복원 | [데이터 백업](docs/data-backup.md) · [backup-data](.claude/skills/backup-data/SKILL.md) |
| API·브라우저 테스트 | [테스트](docs/testing.md) |
| 지표, 로그, 오류 조사 | [모니터링과 오류](docs/monitoring-and-errors.md) · [error-triage](.claude/skills/error-triage/SKILL.md) |
| 메일 알림 | [모니터링과 오류](docs/monitoring-and-errors.md#알림) |
| ONLYOFFICE 편집기와 SDK | [ONLYOFFICE 메모](docs/onlyoffice-notes.md) |
| 이전 결정과 설계 시안 | [결정 기록](docs/decisions.md) |
| 운영 장애 이력, 포트폴리오 자료 | [트러블슈팅 이력](docs/troubleshooting-log.md) |
| 의견 AI 수정, PR 검토, 운영 배포 승인 | [AI 수정 파이프라인](docs/admin-and-feedback.md#ai-수정-파이프라인) |
| 관리자 화면과 의견 | [관리자와 의견](docs/admin-and-feedback.md) |

## 디렉터리

| 위치 | 내용 |
|---|---|
| `frontend/` | 웹 화면과 정적 파일, 파일 제공용 nginx 설정 |
| `frontend/public/` | HTML 페이지와 파비콘, `assets/css/` 스타일시트 |
| `frontend/public/js/` | `pages/` 화면별 코드, `features/` 기능별 모듈과 워커, `shared/` 공통 코드 |
| `deploy/` | 고정 nginx 라우터와 배포 호스트의 색상 상태 |
| [`api/app/`](api/app/README.md) | FastAPI 진입점, 공통 모듈(`core/`), 기능별 패키지(`domains/`) |
| `onlyoffice/` | Document Server 이미지 정의 |
| `monitoring/` | Prometheus, Grafana, Loki, Promtail 설정 |
| `tests/`, `tools/` | 테스트와 운영 보고 도구 |
| `data/`, `design-proposals/` | 운영 데이터와 디자인 시안 |
