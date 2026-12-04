언제 읽나 — 요청 경로, 편집기, 저장소 또는 실시간 공유를 바꿀 때 읽는다.

# 서비스 구조

| Compose 서비스 | 역할 |
|---|---|
| `web` | nginx. 정적 화면과 rhwp WASM을 제공한다. `/api/`, `/ws/`, `/dl/`, `/office/`, `/grafana/`를 프록시한다. |
| `api` | FastAPI. Uvicorn 워커 한 개로 실행한다. HTTP는 내부 포트 8000, Prometheus 지표는 내부 포트 9000에서 제공한다. |
| `onlyoffice` | ONLYOFFICE Document Server Community 9.2. 오피스 편집과 공동 편집, 형식 변환을 맡는다. |
| `prometheus`, `cadvisor` | Prometheus가 API 지표와 cAdvisor의 컨테이너 지표를 수집한다. |
| `grafana` | `/grafana/`에서 지표와 로그를 표시한다. |
| `loki`, `promtail` | Promtail이 오류 로그를 읽어 Loki로 보낸다. |

공용 HAProxy는 `~/Docker/Proxy`에 있다. TLS를 종료하고 운영 웹 호스트를 `rhwp-web:80`으로, API 호스트를 `rhwp-api:8000`으로 보낸다. 웹 호스트에서도 nginx를 통해 API와 실시간 방에 연결할 수 있다. HAProxy는 Docker DNS로 백엔드 주소를 갱신한다.

한글 문서는 브라우저의 rhwp WASM 편집기에서 열고 API로 저장한다. docx, xlsx, pptx, hcell, hshow는 ONLYOFFICE에서 연다. 브라우저가 API에서 편집기 설정을 받고, ONLYOFFICE가 API에서 문서를 내려받는다. 저장 결과는 ONLYOFFICE의 콜백으로 API에 돌아온다.

실시간 방은 `/ws/files/{id}`다. 접속자와 포인터를 표시하고 한글 편집 잠금과 저장 알림을 전달한다. 사용자 위치 표시는 현재 마우스 포인터만 공유한다. 오피스 문서의 글자 단위 공동 편집은 ONLYOFFICE의 WebSocket이 처리한다.

## 데이터

| 위치 | 내용 |
|---|---|
| `./data/app.db` | SQLite WAL 모드. 계정, 세션, 공유 권한, 의견 등을 저장한다. |
| `./data/ws/` | 작업 공간별 문서 본문과 메타데이터. |
| `./data/shares/` | 링크 공유 정보. |
| `./data/logs/` | 브라우저와 서버 오류 로그. |
| `./data/feedback/` | 의견 첨부 이미지. |

현재 단일 API 인스턴스와 로컬 디스크 구조에서는 SQLite로 충분하다. 관계형 데이터와 트랜잭션을 그대로 사용한다. 별도 NoSQL 서비스를 둘 필요가 없다.

근거는 [README.md 아키텍처](../README.md#아키텍처), [Compose](../docker-compose.yml), [nginx 설정](../frontend/nginx.conf), [API](../api/app/main.py), [실시간 방](../api/app/rooms.py), [계정 저장소](../api/app/accounts.py)에서 확인한다.
