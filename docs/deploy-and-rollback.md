언제 읽나 — 운영 배포, 코드 롤백 또는 공용 HAProxy 설정 변경을 할 때 읽는다.

# 배포와 롤백

## 일반 배포

1. 배포할 변경을 검토하고 커밋한다. `.env`, 인증서, `data/`, `portfolio/`, `.oo-sdk-ref/`는 커밋하지 않는다.
2. 저장소 루트에서 `docker compose build web api && docker compose up -d web api`를 실행한다.
3. 모니터링 서비스는 설정이 바뀐 경우에만 해당 서비스를 반영한다. Grafana 데이터 소스 프로비저닝을 바꿨다면 `docker compose restart grafana`를 실행한다. 알림 프로비저닝이나 SMTP 설정 또는 수신자를 바꿨다면 `docker compose up -d grafana`를 실행한다. 파일 변경만 있다면 `--force-recreate`를 추가해 Grafana를 다시 시작하고 프로비저닝을 읽게 한다.
4. 서비스가 뜨면 웹과 API 상태, API 테스트, 관련 브라우저 테스트를 확인한다.
5. 검증한 커밋에 주석 태그 `deploy-YYYYMMDD-<name>`을 만들고 커밋과 태그를 `origin`에 푸시한다. 백업 태그 이름은 `backup-YYYYMMDD`다. 명령은 [deploy 스킬](../.claude/skills/deploy/SKILL.md)에 있다.

일반 배포에서 공용 HAProxy를 재시작하지 않는다. Docker DNS resolver가 재생성된 백엔드의 IP를 따라간다.

## 코드 롤백

[rollback 스킬](../.claude/skills/rollback/SKILL.md)로 태그를 확인하고 체크아웃한다. 그 코드로 `web`과 `api`를 빌드하고 띄운 뒤 상태를 확인한다.

기능만 되돌릴 때는 현재 브랜치에 되돌림 커밋을 만든다. `b8129d3` (2026-11-28)은 드래그·선택 표시를 제거해 마우스 포인터만 공유하던 상태로 돌린 예다. 데이터 복원이 필요하면 [데이터 백업](data-backup.md)을 읽고 사용자에게 먼저 확인한다.

## 공용 HAProxy 설정 변경

먼저 `~/Docker/Proxy/DEPLOYMENT-HANDOFF.md`를 읽는다. 작업 위치는 `~/Docker/Proxy`다. `~/Docker/Proxy/haproxy/haproxy.cfg`를 바꾸기 전에 `~/Docker/Proxy/haproxy-backups/`에 복사본을 남긴다. 이 프로젝트 줄만 수정한다. 다른 프로젝트 줄은 소유자의 명시적 동의가 필요하다.

아래 순서로 실행한다. 검증이 실패하거나 `ALERT`가 있으면 빌드 전에 멈춘다. 마지막 출력에서 `haproxy`가 `Up`인지 확인한다.

```sh
docker compose run --rm --no-deps -v $PWD/haproxy/haproxy.cfg:/tmp/t.cfg:ro haproxy haproxy -c -f /tmp/t.cfg
docker compose build haproxy && docker compose up -d haproxy
docker compose ps haproxy
```

백업과 변경 검토 명령은 [haproxy-change 스킬](../.claude/skills/haproxy-change/SKILL.md)에 있다.
