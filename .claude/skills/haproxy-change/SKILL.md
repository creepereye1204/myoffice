---
name: haproxy-change
description: 알오피스가 사용하는 공용 HAProxy 설정을 직접 변경해야 할 때 사용한다.
---

1. [배포와 롤백](../../../docs/deploy-and-rollback.md)과 `~/Docker/Proxy/DEPLOYMENT-HANDOFF.md`를 읽는다. 일반 배포라면 여기서 멈춘다. 알오피스 줄만 수정한다. 다른 프로젝트 줄은 소유자의 명시적 동의가 없으면 수정하지 않는다.
2. 같은 셸에서 공용 프록시 디렉터리로 이동해 원본을 백업한다. 이동이나 백업이 실패하면 멈춘다.

   ```sh
   cd ~/Docker/Proxy
   backup="haproxy-backups/haproxy.cfg.$(date +%Y%m%d-%H%M%S).before-rhwp"
   cp -p -- haproxy/haproxy.cfg "$backup"
   ```

3. `haproxy/haproxy.cfg`의 대상 줄을 수정한다. `diff -u -- "$backup" haproxy/haproxy.cfg`로 확인한다. 범위를 벗어난 변경이 있으면 멈춘다.
4. 아래 첫 명령으로 검증한다. 실패하거나 `ALERT`가 있으면 멈춘다. 통과한 뒤 빌드하고 기동한다. `haproxy`가 `Up`이고 운영 웹과 API가 정상 응답해야 한다. 실패하면 일반 배포로 넘어가지 말고 백업과 인계 문서의 복구 절차를 확인한다.

   ```sh
   docker compose run --rm --no-deps -v $PWD/haproxy/haproxy.cfg:/tmp/t.cfg:ro haproxy haproxy -c -f /tmp/t.cfg
   docker compose build haproxy && docker compose up -d haproxy
   docker compose ps haproxy
   curl -fsS -o /dev/null https://www.myoffice.p-e.kr/
   curl -fsS https://www.myoffice.p-e.kr/api/health
   ```
