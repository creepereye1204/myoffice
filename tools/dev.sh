#!/usr/bin/env bash
# 개발계 배포와 검증.
#   deploy  작업 트리의 HEAD(커밋된 상태)를 개발계에 빌드·반영하고 API·E2E 테스트를 실행한다.
#   test    현재 개발계에 테스트만 다시 실행한다.
#   status  개발계 컨테이너와 마지막 검증 기록을 보여 준다.
#   down    개발계를 멈춘다. 데이터는 남긴다.
# 운영 반영은 검증이 끝난 main 커밋만 tools/release.sh로 한다.
set -Eeuo pipefail
cd "$(dirname "$0")/.."

dev_root=${RHWP_DEV_DIR:-$HOME/Docker/rhwp-dev}
export RHWP_DEV_DIR=$dev_root
local_url=http://127.0.0.1:18101
verified=deploy/.dev-verified

fail() { printf '오류: %s\n' "$*" >&2; exit 1; }
trap 'printf "오류: 작업 실패 (%s행)\n" "$LINENO" >&2' ERR
usage() { printf '사용법: %s {deploy|test|status|down}\n' "$0"; }

[[ $# == 1 ]] || fail "$(usage)"

# 개발계 데이터와 비밀값은 저장소 밖에 둔다. 운영 .env에서는 ONLYOFFICE 서명 키만 가져온다.
prepare() {
    mkdir -p "$dev_root"
    if [[ ! -d $dev_root/data ]]; then
        # API는 uid 10001로 돈다.
        docker run --rm -v "$dev_root:/d" alpine:3.20 sh -c 'mkdir -p /d/data && chmod 0777 /d/data'
    fi
    local jwt admin sign
    jwt=$(sed -n 's/^JWT_SECRET=//p' .env)
    [[ -n $jwt ]] || fail '.env에 JWT_SECRET이 없습니다.'
    admin=$(sed -n 's/^ADMIN_PASSWORD=//p' "$dev_root/dev.env" 2>/dev/null || true)
    sign=$(sed -n 's/^SIGN_SECRET=//p' "$dev_root/dev.env" 2>/dev/null || true)
    [[ -n $admin ]] || admin=$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')
    [[ -n $sign ]] || sign=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
    (
        umask 077
        printf 'JWT_SECRET=%s\nSIGN_SECRET=%s\nADMIN_USERNAME=admin\nADMIN_PASSWORD=%s\n' "$jwt" "$sign" "$admin" >"$dev_root/dev.env.tmp"
        mv "$dev_root/dev.env.tmp" "$dev_root/dev.env"
    )
}

revision() {
    docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$1" 2>/dev/null
}

healthy() {
    local build
    build=$(curl --max-time 5 -fsS "$local_url/api/health" | python3 -c 'import json,sys; b=json.load(sys.stdin); assert b["ok"] is True; print(b["build"])') || return 1
    [[ $build == "$1" ]] && curl --max-time 5 -fsS -o /dev/null "$local_url/"
}

run_tests() {
    local sha=$1 head=$2 admin
    rm -f "$verified"
    admin=$(sed -n 's/^ADMIN_PASSWORD=//p' "$dev_root/dev.env")
    # 출처 검사를 통과하도록 테스트도 개발계 주소를 출처로 쓴다.
    ADMIN_PASSWORD=$admin BASE_URL=$local_url WEB_URL=$local_url API_URL=$local_url tests/run-api-tests.sh || fail '개발계 API 테스트에 실패했습니다.'
    if [[ ${DEV_E2E:-1} != 0 ]]; then
        # ONLYOFFICE를 운영과 같이 써서 부하로 가끔 실패한다. 실패한 케이스만 한 번 다시 돌린다.
        ADMIN_PASSWORD=$admin WEB_URL=$local_url API_URL=$local_url tests/e2e/run.sh --reporter=line --retries=1 ||
            fail '개발계 브라우저(E2E) 테스트에 실패했습니다.'
    fi
    printf 'head=%s\nbuild=%s\ne2e=%s\nat=%s\n' "$head" "$sha" "${DEV_E2E:-1}" "$(date -Is)" >"$verified"
    printf '개발계 검증 완료: %s (%s)\n' "$sha" "$local_url"
}

case $1 in
    deploy)
        [[ -z $(git status --porcelain --untracked-files=all) ]] || fail '먼저 변경을 커밋하고 작업 트리를 정리하세요.'
        # 빌드한 커밋을 처음에 고정한다. 실행 중 커밋이 생겨도 검증 기록은 빌드한 커밋을 가리킨다.
        head=$(git rev-parse HEAD)
        GIT_SHA=$(git rev-parse --short "$head")
        export GIT_SHA
        prepare
        rm -f "$verified"
        printf '개발계에 %s (%s) 빌드를 시작합니다.\n' "$GIT_SHA" "$(git symbolic-ref --quiet --short HEAD || echo detached)"
        docker compose --profile dev build api-dev web-dev
        docker compose --profile dev up -d --no-build api-dev web-dev
        # 라우터는 IP가 바뀌지 않게 다시 만들지 않고 설정만 다시 읽는다(없으면 새로 만든다).
        docker compose --profile dev up -d --no-build --no-recreate dev
        docker exec rhwp-dev nginx -s reload
        deadline=$((SECONDS + 90))
        until healthy "$GIT_SHA"; do
            (( SECONDS < deadline )) || { docker logs --tail 30 rhwp-api-dev >&2; fail '개발계 상태 검사에 실패했습니다.'; }
            sleep 2
        done
        run_tests "$GIT_SHA" "$head"
        ;;
    test)
        sha=$(revision rhwp-api-dev)
        [[ -n $sha ]] || fail '개발계가 실행 중이 아닙니다. deploy를 먼저 실행하세요.'
        healthy "$sha" || fail '개발계 상태가 정상적이지 않습니다.'
        [[ $sha == $(git rev-parse --short HEAD) ]] || fail "개발계(${sha})가 현재 HEAD와 다릅니다. deploy를 실행하세요."
        prepare
        run_tests "$sha" "$(git rev-parse HEAD)"
        ;;
    status)
        for c in rhwp-dev rhwp-web-dev rhwp-api-dev; do
            docker inspect --format '{{.Name}} 상태={{.State.Status}} 커밋={{index .Config.Labels "org.opencontainers.image.revision"}}' "$c" 2>/dev/null ||
                printf '/%s 없음\n' "$c"
        done
        if [[ -s $verified ]]; then printf '마지막 검증:\n'; sed 's/^/  /' "$verified"; else printf '검증 기록 없음\n'; fi
        ;;
    down)
        docker compose --profile dev stop dev web-dev api-dev
        ;;
    -h|--help) usage ;;
    *) fail "$(usage)" ;;
esac
