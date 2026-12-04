언제 읽나 — 응답 지연, 브라우저 오류 또는 서버 오류를 조사할 때 읽는다.

# 모니터링과 오류

Prometheus는 API 내부 포트 9000에서 지표를 수집한다. `myoffice_http_request_*`는 응답 헤더까지 걸린 시간과 요청 크기를 기록한다. 응답 크기는 `myoffice_http_response_bytes`다. `myoffice_client_errors_total`, `myoffice_server_errors_total`, `myoffice_feedback_total`은 브라우저 오류, 서버 오류, 의견 접수 건수다.

[rum.js](../frontend/public/rum.js)는 브라우저의 리소스 시간과 전송량을 구간별로 모아 `POST /api/rum`으로 보낸다. RUM과 [analytics.js](../frontend/public/analytics.js)의 Google Analytics는 두 운영 호스트 `www.myoffice.p-e.kr`, `www.rhwp.p-e.kr`에서만 실행된다. Google Analytics에는 정리한 페이지 주소를 보낸다.

| Grafana 대시보드 | 데이터 |
|---|---|
| 알오피스 — 요청 구간 (`myoffice-requests`) | Prometheus의 브라우저 구간, API, 변환 지표 |
| 알오피스 — 에러 (`myoffice-errors`) | Loki 오류 로그. 테스트 기록도 집계한다. |

API는 `data/logs/{client,server}-errors-YYYY-MM-DD.jsonl`에 오류를 기록한다. 파일명 날짜는 UTC이며 보관 기간은 30일이다. 응답의 `X-Request-ID`를 JSONL의 `request_id`와 대조한다. [오류 수집 코드](../api/app/error_reporting.py)에서 URL, 토큰, 이메일 등의 정리 규칙을 확인한다. 문서 내용, 파일 이름, 공유 토큰, 이메일은 지표·로그·조사 기록에 남기지 않는다.

저장소 루트에서 실행한다. `--days`는 최근 일수, `--log-dir`은 JSONL 위치다. 테스트 오류는 기본 제외하며 필요할 때만 `--include-tests`를 붙인다.

```sh
python3 tools/errors_report.py --days 7 --log-dir data/logs
python3 tools/errors_report.py --days 1 --include-tests
```

관리자 화면의 **에러** 탭에서 오류 묶음을 보고 **서버 상태** 탭에서 API, ONLYOFFICE, 디스크, Prometheus의 상태를 확인한다. 오류 조사 절차는 [error-triage 스킬](../.claude/skills/error-triage/SKILL.md)에 있다.
