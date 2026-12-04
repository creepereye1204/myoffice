#!/bin/sh
# API 테스트 (실서버 대상). 사용: tests/run-api-tests.sh [pytest 인자]
# 관리자 비밀번호는 ../.env 의 ADMIN_PASSWORD 를 쓴다 (테스트 계정을 만들고 끝나면 지운다).
cd "$(dirname "$0")"
ADMIN_PASSWORD=${ADMIN_PASSWORD:-$(grep ^ADMIN_PASSWORD= ../.env 2>/dev/null | cut -d= -f2)}
# 토큰은 루프백 확인에만 사용한다. 미리보기 배포 중에는 운영 러너 경로에 접근하지 않는다.
if [ -z "${BASE_URL:-}" ]; then
  PIPELINE_TOKEN=${PIPELINE_TOKEN:-$(sed -n 's/^PIPELINE_TOKEN=//p' ../.env 2>/dev/null)}
  export PIPELINE_TOKEN
else
  unset PIPELINE_TOKEN
fi
# 미리보기 루프백에 접속할 때는 테스트 컨테이너가 호스트 네트워크를 사용한다.
case ${BASE_URL:-}${PIPELINE_TOKEN:+http://127.0.0.1:18091} in
  http://127.0.0.1:*|http://localhost:*) set -- --network=host "$@" ;;
  *) set -- --network=bridge "$@" ;;
esac
network=$1
shift
exec docker run --rm "$network" -v "$PWD:/t" -v "$PWD/../api/app:/app-src/app:ro" -w /t/api -e PYTHONPATH=/app-src -e PIPELINE_TOKEN -e BASE_URL -e API_URL -e WEB_URL -e ADMIN_PASSWORD="$ADMIN_PASSWORD" python:3.12-slim \
  sh -c 'pip install -q -r /t/requirements.txt 2>/dev/null && python -m pytest -q -p no:cacheprovider "$@"' sh "$@"
