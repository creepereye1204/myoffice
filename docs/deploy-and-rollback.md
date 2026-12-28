언제 읽나 — 운영 배포, 코드 롤백 또는 공용 HAProxy 설정 변경을 할 때 읽는다.

# 배포와 롤백

## 개발계 → 운영 반영 (기본 절차)

변경은 GitHub CI → 개발계 → 운영 순서로 올린다. 운영 반영은 운영자 명령 하나로 한다.

```sh
git push origin main            # GitHub CI: Lint·비밀값 스캔·격리 API 테스트
tools/dev.sh deploy             # 개발계에 HEAD를 빌드하고 API 테스트와 브라우저 E2E를 실행한다 (약 15분)
tools/release.sh                # 운영 반영: 조건 확인 → 블루/그린 빌드 → 전환 → 10분 감시 → 배포 태그
tools/release.sh rollback       # 문제가 있으면 직전 운영 버전으로 즉시 되돌린다
```

- **개발계**: `rhwp-dev`(라우터)·`rhwp-web-dev`·`rhwp-api-dev`. 데이터와 비밀값은 저장소 밖 `~/Docker/rhwp-dev/`에 두고 운영과 공유하지 않는다. ONLYOFFICE와 Ollama만 운영 것을 같이 써서 ONLYOFFICE 서명 키(`JWT_SECRET`)만 운영과 같다. `tools/dev.sh status`로 실행 중인 커밋과 마지막 검증 기록을 본다.
- **주소**: `https://dev.myoffice.p-e.kr`(공용 HAProxy → 개발계 라우터 82번, 내부망·tailscale IP만 허용), tailscale에서 `http://100.101.194.77:18100`, 서버 안 테스트는 `http://127.0.0.1:18101`. 현재 공용 HAProxy가 외부 접속자를 Docker 게이트웨이 주소로 받아서, 서브도메인은 사실상 서버 자신에서만 열린다. 실제 IP가 전달되도록 호스트 Docker 설정을 고치면 내부망에서도 열린다. 이 호스트의 Docker 포트 게시는 접속자 IP를 보존하지 않아서(모두 Docker 게이트웨이 주소로 보인다) nginx로 내부망을 거를 수 없다. 그래서 tailscale 주소에만 게시한다. 연구실 내부망에서도 열려면 서브도메인(공용 HAProxy가 실제 IP를 넘긴다)이나 호스트 방화벽 규칙이 필요하다.
- **운영 반영 조건** (`tools/release.sh`가 확인한다): 깨끗한 `main`, GitHub의 `main`과 같은 커밋, 그 커밋의 GitHub CI 통과, 같은 커밋의 개발계 검증 기록(`deploy/.dev-verified`). 개발계에서 E2E를 마쳤으므로 운영 미리보기에서는 API 테스트만 다시 돌린다(`RELEASE_E2E=1`이면 E2E도 돌린다). 긴급할 때만 `RELEASE_SKIP_CI=1`로 CI 확인을 건너뛴다.
- **롤백**: 감시 중 활성 API가 내려가거나 5xx 비율이 5%를 넘거나 공개 상태 확인이 반복 실패하면 자동으로 롤백한다. 반영 후에도 직전 버전이 대기 색상에 남아 있어 `tools/release.sh rollback`으로 바로 되돌린다. 더 오래된 버전은 배포 태그(`deploy-*`)에서 되돌림 커밋을 만들어 같은 절차로 올린다.

## 블루/그린 배포

`rhwp-web` 라우터가 활성 색상의 웹·API로 운영 요청을 보내고, 호스트 루프백 `127.0.0.1:18090`으로 들어온 요청은 대기 색상으로 보낸다. `deploy/active-color.conf`와 `deploy/idle-color.conf`는 배포 호스트에 생성된다. 공용 HAProxy는 기존 주소와 Docker DNS 설정을 사용한다.

### 단일 웹·API에서 최초 전환

1. [데이터 백업](data-backup.md)을 수행하고 전환 직전 단일 배포의 커밋 또는 태그를 기록한다. 편집자에게 저장을 안내하고 편집 연결이 적은 시간을 선택한다.
2. 블루/그린 코드가 커밋된 깨끗한 작업 트리에서 다음 명령을 실행한다. 기존 ONLYOFFICE는 유지한다.

   ```sh
   tools/bluegreen.sh init
   docker compose restart prometheus promtail
   docker compose up -d --force-recreate grafana
   tools/bluegreen.sh status
   tests/run-api-tests.sh
   ```

3. `init`은 파란색 웹과 API의 상태를 확인하고, 기존 `rhwp-api`를 중지한 뒤 `rhwp-web`을 라우터로 재생성한다. 이때 웹과 API에 짧은 중단이 있고 HAProxy의 DNS 및 상태 확인 주기에 따라 회복이 늦어질 수 있다. `www`, `api`, ONLYOFFICE 문서 열기·저장을 확인한다. 초록색은 첫 대기 배포에서 시작한다.

새 설치에서 모니터링 컨테이너가 아직 없으면 `docker compose up -d prometheus promtail grafana cadvisor loki`로 시작한다.

### 일반 배포

```sh
tools/bluegreen.sh status
tools/bluegreen.sh deploy
curl -fsS http://127.0.0.1:18090/api/health
tools/bluegreen.sh switch --wait-idle
tools/bluegreen.sh watch 10
```

- `deploy`는 깨끗한 `main` 작업 트리의 HEAD를 대기 색상에 빌드한다. 미리보기의 초기 화면과 API를 검사하고 `BASE_URL=http://127.0.0.1:18090 tests/run-api-tests.sh`와 브라우저 E2E(`WEB_URL=API_URL=http://127.0.0.1:18090 tests/e2e/run.sh`, 약 7분)를 실행한다. 미리보기 라우터는 WebSocket Origin 을 운영 출처로, ONLYOFFICE 전달 프로토콜을 http 로 바꿔 루프백에서도 공동 편집이 동작한다. 긴급 배포에서만 `BLUEGREEN_E2E=0`으로 E2E를 건너뛴다. 실패하면 대기 색상을 보존하고 종료한다. 미리보기에서 브라우저 검증을 더 할 경우 테스트 전용 계정과 문서를 사용한다. 데이터와 ONLYOFFICE는 두 색상이 공유하며, ONLYOFFICE의 다운로드와 콜백은 활성 API를 통과한다.
- `switch`는 검증을 통과한 대기 색상을 활성화한다. `nginx -t`와 재적재를 거쳐 공개 웹·API의 색상과 `/api/health`의 `build`를 확인한다. 확인에 실패하면 이전 색상으로 복구를 시도한다. 전환 직전 버전은 계속 실행된다.
- `watch`는 기본 10분간 활성 API의 Prometheus `up`과 최근 1분 5xx 비율을 확인한다. 활성 API가 내려가거나 비율이 5%를 넘거나 공개 API 상태 확인이 거듭 실패하면 자동 롤백하고 실패 코드로 종료한다. Prometheus를 조회할 수 없으면 실패 처리한다. 감시와 관련 검증을 마친 후 [deploy 스킬](../.claude/skills/deploy/SKILL.md)의 방식으로 태그를 기록한다.
- 라우터나 모니터링 구성 변경은 일반 색상 빌드와 별도로 반영한다. 라우터 컨테이너 정의 또는 주 설정 파일을 바꿀 때는 짧은 중단을 계획하고 `docker compose up -d --no-deps --force-recreate web`을 사용한다. 모니터링 설정 변경은 변경된 서비스만 반영한다.

### 후보 소스 미리보기

`tools/bluegreen.sh deploy --source <디렉터리>`는 깨끗한 Git 작업 트리의 HEAD를 대기 색상에 빌드한다. 해당 작업 트리의 `frontend/`와 `api/`를 Compose 빌드 컨텍스트로 사용한다. Compose 프로젝트, 데이터 볼륨, 미리보기 상태 검사와 API 테스트 실행은 운영 저장소 기준이다.

후보 배포를 시작하면 이전 롤백 기록이 제거된다. 미리보기 검증 기록에는 `source=candidate`가 저장되며 `switch`는 현재 `main` HEAD와 일치하는 `source=main` 기록 및 컨테이너만 허용한다. 후보 검증 이후 운영에 반영하려면 PR을 병합하고 일반 `deploy`를 실행한다. 호스트 러너는 블루/그린 잠금이 풀릴 때까지 기다리며 일반 배포·전환·감시를 마칠 때까지 그 잠금을 유지한다.

### 실시간 편집과 공유 데이터

라우터 재적재 후 이전 nginx 워커는 최대 5초 동안 기존 연결을 처리한다. 이후 남은 연결이 종료되며, 편집 화면의 `connectRoom`은 1초부터 재접속을 시도하고 새 API의 접속자·잠금 상태를 받는다. 진행 중이던 HTTP 업로드·저장도 종료될 수 있다. 방과 잠금은 색상 간 이동하지 않는다. ONLYOFFICE 문서 자체를 편집하는 세션은 Document Server가 관리하고, API의 강제 저장 추적 상태는 프로세스와 함께 바뀌므로 필요하면 편집기를 다시 연다.

`switch --wait-idle`은 활성 API에 연결된 실시간 방이 0개가 될 때까지 최대 5분 기다린다. 확인 직후 새 방이 열릴 수 있다. 이 옵션의 대기 범위는 API의 실시간 방이다. 자동 배포 러너는 방이 남아 5분 제한에 걸린 경우 일반 전환을 한 번 시도하며, 편집 화면은 새 색상으로 재접속한다.

두 API가 `./data`와 SQLite WAL을 공유한다. 스키마의 열·테이블 추가처럼 양쪽 버전과 호환되는 변경만 배포한다. 파일 및 메타데이터 형식도 두 버전에서 호환되어야 한다. 롤백은 데이터와 스키마를 되돌리지 않는다.

### 롤백과 단일 배포 복구

전환 직전 검증된 버전이 실행 중이면 `tools/bluegreen.sh rollback`으로 색상을 되돌린다. 다음 `deploy`는 대기 색상에 새 빌드를 올리므로 직전 롤백 대상이 사라진다. 더 오래된 버전은 블루/그린 구성이 포함된 되돌림 커밋을 준비하고 일반 배포 절차를 따른다.

최초 전환에서 단일 배포로 복구해야 하면, 기록한 단일 배포 태그 또는 커밋으로 체크아웃한 뒤 아래 명령을 실행한다. 남은 색상 컨테이너를 중지한 뒤 단일 웹과 API로 복구한다.

```sh
docker stop rhwp-web rhwp-web-blue rhwp-api-blue  # 초록색도 시작했다면 함께 중지
docker compose build web api
docker compose up -d --force-recreate web api
docker compose restart prometheus promtail
docker compose up -d --force-recreate grafana
```

두 공개 호스트의 상태를 확인한다. 최초 전환을 다시 시도하기 전에 실패한 시도의 `deploy/*-color.conf` 두 파일을 백업 위치로 옮긴다. 단일 배포 복구 중에도 공용 HAProxy는 기존 설정을 사용한다. 데이터 복원이 별도로 필요하면 [데이터 백업](data-backup.md) 절차에 따라 먼저 사용자 확인을 받는다.

## 공용 HAProxy 설정 변경

먼저 `~/Docker/Proxy/DEPLOYMENT-HANDOFF.md`를 읽는다. 작업 위치는 `~/Docker/Proxy`다. `~/Docker/Proxy/haproxy/haproxy.cfg`를 바꾸기 전에 `~/Docker/Proxy/haproxy-backups/`에 복사본을 남긴다. 이 프로젝트 줄만 수정한다. 다른 프로젝트 줄은 소유자의 명시적 동의가 필요하다.

아래 순서로 실행한다. 검증이 실패하거나 `ALERT`가 있으면 빌드 전에 멈춘다. 마지막 출력에서 `haproxy`가 `Up`인지 확인한다.

```sh
docker compose run --rm --no-deps -v $PWD/haproxy/haproxy.cfg:/tmp/t.cfg:ro haproxy haproxy -c -f /tmp/t.cfg
docker compose build haproxy && docker compose up -d haproxy
docker compose ps haproxy
```

백업과 변경 검토 명령은 [haproxy-change 스킬](../.claude/skills/haproxy-change/SKILL.md)에 있다.
