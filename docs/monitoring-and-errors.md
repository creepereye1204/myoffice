언제 읽나 — 응답 지연, 브라우저 오류 또는 서버 오류를 조사할 때 읽는다.

# 모니터링과 오류

Prometheus는 API 내부 포트 9000에서 지표를 수집한다. `myoffice_http_request_*`는 응답 헤더까지 걸린 시간과 요청 크기를 기록한다. 응답 크기는 `myoffice_http_response_bytes`다. `myoffice_client_errors_total`, `myoffice_server_errors_total`, `myoffice_feedback_total`은 브라우저 오류, 서버 오류, 의견 접수 건수다.

[rum.js](../frontend/public/js/shared/rum.js)는 브라우저의 리소스 시간과 전송량을 구간별로 모아 `POST /api/rum`으로 보낸다. RUM과 [analytics.js](../frontend/public/js/shared/analytics.js)의 Google Analytics는 두 운영 호스트 `www.myoffice.p-e.kr`, `www.rhwp.p-e.kr`에서만 실행된다. Google Analytics에는 정리한 페이지 주소를 보낸다.

| Grafana 대시보드 | 데이터 |
|---|---|
| 알오피스 — 요청 구간 (`myoffice-requests`) | Prometheus의 브라우저 구간, API, 변환 지표 |
| 알오피스 — 에러 (`myoffice-errors`) | Loki 오류 로그. 테스트 기록도 보인다(대시보드 쿼리는 아직 제외하지 않음). |

API는 `data/logs/{client,server}-errors-YYYY-MM-DD.jsonl`에 오류를 기록한다. 파일명 날짜는 UTC이며 보관 기간은 30일이다. 응답의 `X-Request-ID`를 JSONL의 `request_id`와 대조한다. [오류 수집 코드](../api/app/domains/telemetry/service.py)에서 URL, 토큰, 이메일 등의 정리 규칙을 확인한다. 문서 내용, 파일 이름, 공유 토큰, 이메일은 지표·로그·조사 기록에 남기지 않는다.

저장소 루트에서 실행한다. `--days`는 최근 일수, `--log-dir`은 JSONL 위치다. 테스트 오류는 기본 제외하며 필요할 때만 `--include-tests`를 붙인다.

```sh
python3 tools/errors_report.py --days 7 --log-dir data/logs
python3 tools/errors_report.py --days 1 --include-tests
```

관리자 화면의 **에러** 탭에서 오류 묶음을 보고 **서버 상태** 탭에서 API, ONLYOFFICE, 디스크, Prometheus의 상태를 확인한다. 오류 조사 절차는 [error-triage 스킬](../.claude/skills/error-triage/SKILL.md)에 있다.

## 자동 감지

호스트 러너는 10분마다 내부 API에서 최근 24시간 오류를 확인한다. 관리자 에러 탭과 동일한 메시지·스택 위치 집계를 사용하며 원본과 요청 경로도 구분한다. `_TEST_ERROR` 표시가 있는 레코드, HTTP 4xx, 브라우저 네트워크 오류 및 요청 취소·시간 초과를 제외한다.

- 서버 오류는 서버 로그에 스택이 기록되고 같은 오류가 2회 이상 발생하면 버그 의견으로 등록한다.
- 브라우저 오류는 같은 오류가 3회 이상, 서로 다른 세션 2개 이상에서 발생하고 로그에 인증된 계정의 기록이 한 건 이상 있을 때 등록한다.

자동 감지 의견에는 정리한 오류 메시지, 위치, 횟수, 세션 수와 최대 1,500자의 스택을 기록한다. 같은 서명이 최근 7일 안에 관측됐으면 새 의견과 메일을 만들지 않는다. 서버 오류는 설정과 한도에 따라 수정 후보 작업을 자동 등록한다. 브라우저 오류의 수정과 모든 운영 배포에는 관리자 승인이 필요하다. [자동 복구](admin-and-feedback.md#자동-복구)

## 알림

Grafana는 tailscale에서 `http://100.101.194.77:18100/grafana/`로 연다(개발계 라우터가 운영 Grafana로 넘긴다). 공개 주소 `https://www.myoffice.p-e.kr/grafana/`는 서버 자신에서만 열리고 외부는 403이다. 이 호스트에서는 공용 HAProxy가 외부 접속자를 Docker 게이트웨이 주소(사설 IP)로 받기 때문에, 사설 대역을 허용하면 외부 전체가 열린다(2026-12-28 확인). 알림 메일의 대시보드 링크는 공개 주소라 외부에서 누르면 403이 나온다.

Grafana는 `알오피스` 폴더의 규칙을 1분마다 평가하고 Gmail SMTP로 관리자에게 메일을 보낸다. 기본 정책은 알림을 규칙별로 묶어 첫 메일을 30초 뒤에 보낸다. 같은 그룹의 변경 사항은 5분 간격으로 보내고, 계속 발생 중인 알림은 4시간마다 다시 보낸다.

| 규칙 | 메일 발송 조건 |
|---|---|
| API 다운 | API 지표 수집 실패가 2분간 지속되거나, API 대상 데이터가 없거나 Prometheus 조회가 실패함 |
| 5xx 비율 | 최근 5분 기준 초당 요청이 0.1건을 넘고 5xx 비율이 5%를 넘는 상태가 5분간 지속됨 |
| API 응답 지연 | 최근 5분의 응답 시간 p95가 3초를 넘는 상태가 10분간 지속됨. `/export`, `/convert` 경로 제외 |
| 브라우저/서버 오류 급증 | 최근 10분 합계가 20건을 초과함. 자동 테스트 오류(_TEST_ERROR)는 카운터에서 빠짐 |
| ONLYOFFICE 다운 | cAdvisor에서 `rhwp-onlyoffice` 지표가 3분간 수집되지 않음 |
| 컨테이너 재시작/정지 | Compose에 정의된 나머지 `rhwp-*` 컨테이너 중 하나의 cAdvisor 지표가 3분간 수집되지 않음 |

API 다운 규칙 외에는 데이터 없음과 조회 오류를 정상으로 처리한다. 컨테이너 규칙은 3분 미만의 재시작과 실행 중인 컨테이너 내부의 응답 장애를 감지하지 못한다. Grafana가 중단되면 메일을 보낼 수 없으며, Prometheus가 중단되면 컨테이너 규칙을 평가할 수 없다. 디스크 지표 수집이 비활성화되어 있어 디스크 여유는 관리자 화면의 **서버 상태** 탭에서 확인한다.

규칙과 `admin-email` 연락처 및 기본 정책은 [알림 프로비저닝](../monitoring/grafana/provisioning/alerting)에 있고 SMTP 설정은 [Docker Compose](../docker-compose.yml)에 있다. 배포 환경의 `.env`에 발신 Gmail 계정(`ALERT_SMTP_USER`), Gmail 앱 비밀번호(`ALERT_SMTP_PASSWORD`), 관리자 수신 주소 한 개(`ALERT_EMAIL_TO`)를 설정한다. 수신자를 바꿀 때는 `ALERT_EMAIL_TO`를 수정하고 저장소 루트에서 `docker compose up -d grafana`를 실행한다. Gmail SMTP 연결은 STARTTLS를 사용한다.

### 테스트 메일

설정을 반영한 뒤 저장소 루트에서 실행한다. 스크립트는 컨테이너 환경의 Grafana 관리자 계정으로 연락처 테스트 API를 호출하고 HTTP 상태 코드만 출력한다. `200`이면 수신함에서 테스트 메일을 확인한다. 컨테이너 시작 후 Grafana 관리자 비밀번호를 변경했다면 컨테이너 환경의 비밀번호도 현재 로그인 비밀번호와 일치해야 한다.

```sh
tools/send_test_alert.sh
```

### 일시 중지

Grafana에서 **Alerting → Silences → New silence**를 열고 시작 시각과 종료 시각을 정한다. 알림의 `grafana_folder=알오피스`와 `alertname`에 표시된 규칙 이름을 일치 조건으로 지정한다. 폴더 전체를 일시 중지하려면 폴더 조건만 지정한다. 규칙 평가는 계속되며 일치하는 알림의 발송만 중지된다.

> 주의: `.env`의 `ALERT_EMAIL_TO`가 비어 있으면 Grafana가 알림 설정(`monitoring/grafana/provisioning/alerting/notifications.yml`)을 읽다 실패해 재시작을 반복한다. 값을 지우거나 새 서버에 옮길 때는 세 값(`ALERT_SMTP_USER`, `ALERT_SMTP_PASSWORD`, `ALERT_EMAIL_TO`)을 먼저 채운다.
