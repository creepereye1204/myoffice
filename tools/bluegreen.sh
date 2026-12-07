#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "$0")/.."

preview=http://127.0.0.1:18090
public=https://www.myoffice.p-e.kr
public_api=https://api.myoffice.p-e.kr
tested=deploy/.bluegreen-tested
previous=deploy/.bluegreen-previous

fail() { printf '오류: %s\n' "$*" >&2; exit 1; }
trap 'printf "오류: 작업 실패 (%s행)\n" "$LINENO" >&2' ERR

usage() {
    printf '사용법: %s {init|status|deploy [--source <디렉터리>]|switch [--wait-idle]|rollback|watch [분]}\n' "$0"
}

case "${1:-}" in
    init|status|rollback) [[ $# == 1 ]] || fail "$(usage)" ;;
    deploy) [[ $# == 1 || ( $# == 3 && $2 == --source ) ]] || fail "$(usage)" ;;
    switch) [[ $# == 1 || ( $# == 2 && $2 == --wait-idle ) ]] || fail "$(usage)" ;;
    watch) [[ $# -le 2 && ${2:-10} =~ ^[1-9][0-9]{0,3}$ ]] || fail "$(usage)" ;;
    -h|--help) usage; exit 0 ;;
    *) fail "$(usage)" ;;
esac

# 러너는 배포·전환·감시 사이에도 같은 파일 잠금을 유지한다.
if [[ -n ${RHWP_BLUEGREEN_LOCK_FD:-} ]]; then
    lock_fd=$RHWP_BLUEGREEN_LOCK_FD
    [[ $lock_fd =~ ^[0-9]+$ && /proc/$$/fd/$lock_fd -ef deploy/.bluegreen-lock ]] ||
        fail '상속한 블루/그린 잠금이 유효하지 않습니다.'
else
    exec 9>deploy/.bluegreen-lock
    lock_fd=9
fi
flock -n "$lock_fd" || { printf '%s\n' '다른 블루/그린 작업이 진행 중입니다.' >&2; exit 75; }

read_color() {
    local entry
    entry=$(cat "deploy/$1-color.conf") || return 1
    [[ $entry =~ ^set\ \$color\ (blue|green)\;$ ]] || return 1
    printf '%s\n' "${BASH_REMATCH[1]}"
}

load_colors() {
    active=$(read_color active) && idle=$(read_color idle) && [[ $active != "$idle" ]] ||
        fail '색상 파일이 없거나 유효하지 않습니다. 최초 전환에는 init을 사용하세요.'
}

# 디렉터리를 마운트하므로 원자적으로 교체한 파일도 nginx가 다시 읽는다.
write_colors() {
    local active_tmp idle_tmp
    active_tmp=$(mktemp deploy/.bluegreen-active.XXXXXX) || return 1
    idle_tmp=$(mktemp deploy/.bluegreen-idle.XXXXXX) || return 1
    printf 'set $color %s;\n' "$1" >"$active_tmp" &&
        printf 'set $color %s;\n' "$2" >"$idle_tmp" &&
        chmod 644 "$active_tmp" "$idle_tmp" &&
        mv -f "$active_tmp" deploy/active-color.conf &&
        mv -f "$idle_tmp" deploy/idle-color.conf
}

clean_build() {
    local dir=${1:-.}
    [[ -z $(git -C "$dir" status --porcelain --untracked-files=all) ]] || fail '먼저 변경을 커밋하고 작업 트리를 정리하세요.'
    build_head=$(git -C "$dir" rev-parse HEAD)
    GIT_SHA=$(git -C "$dir" rev-parse --short HEAD)
    export GIT_SHA
}

revision() {
    docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$1"
}

pair_id() {
    docker inspect --format '{{.Id}} {{.State.Running}}' "rhwp-web-$1" "rhwp-api-$1" |
        awk '$2 == "true" {print $1; running++} END {if (running != 2) exit 1}'
}

build_pair() {
    docker compose build "web-$1" "api-$1"
    docker compose up -d --no-deps --no-build "web-$1" "api-$1"
}

check_health() {
    local build
    build=$(curl --max-time 10 -fsS --suppress-connect-headers -D - "$1/api/health" |
        python3 -c '
import json, sys
response = sys.stdin.buffer
headers = {}
for line in response:
    if not line.strip():
        break
    key, sep, value = line.partition(b":")
    if sep:
        headers[key.lower()] = value.strip().decode()
body = json.load(response)
assert body.get("ok") is True and headers.get(b"x-rhwp-color") == sys.argv[1]
print(body["build"])
' "$3") || return 1
    [[ $build == "$2" ]]
}

public_ready() {
    check_health "$public" "$1" "$2" &&
        check_health "$public_api" "$1" "$2" &&
        curl --max-time 5 -fsS -o /dev/null "$public/"
}

preview_ready() {
    check_health "$preview" "$1" "$2" && curl --max-time 5 -fsS -o /dev/null "$preview/"
}

wait_until() {
    local deadline=$((SECONDS + $1))
    shift
    until "$@"; do
        (( SECONDS < deadline )) || return 1
        sleep 2
    done
}

reload_router() {
    docker exec rhwp-web nginx -t && docker exec rhwp-web nginx -s reload
}

wait_idle() {
    local deadline=$((SECONDS + 300)) rooms
    while :; do
        rooms=$(docker exec rhwp-web wget -qO- -T 5 http://127.0.0.1:8080/internal/live-rooms |
            python3 -c 'import json, sys; print(int(json.load(sys.stdin)["rooms"]))') ||
            fail '활성 API에서 실시간 방 수를 읽지 못했습니다.'
        [[ $rooms == 0 ]] && return
        if (( SECONDS >= deadline )); then
            printf '%s\n' '5분 동안 실시간 방이 비지 않아 전환을 중단했습니다.' >&2
            exit 76
        fi
        printf '실시간 방 %s개 대기 중입니다.\n' "$rooms"
        sleep 5
    done
}

switch_to_idle() {
    local sha=$1 old_sha=$2
    if write_colors "$idle" "$active" && reload_router && wait_until 45 public_ready "$sha" "$idle"; then
        printf '활성 색상 %s (%s), 대기 색상 %s.\n' "$idle" "$sha" "$active"
        return 0
    fi
    printf '전환에 실패했습니다. 기존 색상 %s 복구를 시도합니다.\n' "$active" >&2
    if write_colors "$active" "$idle" && reload_router; then
        wait_until 25 public_ready "$old_sha" "$active" ||
            fail '색상을 복구했으나 공개 상태를 확인하지 못했습니다.'
    else
        fail '이전 라우팅 복구에 실패했습니다. 색상 파일과 nginx 로그를 확인하세요.'
    fi
    fail '기존 색상으로 복구했습니다.'
}

rollback() {
    local ids sha old_sha
    ids=$(pair_id "$idle") || fail '이전 색상의 컨테이너를 확인하지 못했습니다.'
    [[ $(cat "$previous" 2>/dev/null) == "$idle"$'\n'"$ids" ]] ||
        fail '실행 중인 대기 색상에 직전 운영 버전이 없습니다.'
    sha=$(revision "rhwp-api-$idle")
    old_sha=$(revision "rhwp-api-$active")
    preview_ready "$sha" "$idle" || fail '이전 버전의 미리보기 상태가 정상적이지 않습니다.'
    switch_to_idle "$sha" "$old_sha"
    rm -f "$previous" "$tested"
}

watch_rollback() {
    printf '%s 자동 롤백합니다.\n' "$1"
    rollback
    printf '%s\n' '감시 중 자동 롤백했습니다.' >&2
    exit 77
}

prom_value() {
    local encoded
    encoded=$(python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1")
    docker exec rhwp-prometheus wget -qO- -T 5 "http://127.0.0.1:9090/api/v1/query?query=$encoded" |
        python3 -c 'import json, sys; d=json.load(sys.stdin); assert d["status"] == "success"; print(d["data"]["result"][0]["value"][1] if d["data"]["result"] else "missing")'
}

case "$1" in
    init)
        [[ ! -e deploy/active-color.conf && ! -e deploy/idle-color.conf ]] ||
            fail '이미 색상 파일이 있습니다. 최초 전환 절차를 확인하세요.'
        unset API_BUILD_CONTEXT WEB_BUILD_CONTEXT
        clean_build
        docker compose pull web
        docker compose up -d --no-deps --no-recreate onlyoffice
        build_pair blue
        wait_until 90 docker exec rhwp-api-blue python -c 'import urllib.request; urllib.request.urlopen("http://127.0.0.1:8000/api/health", timeout=5).close()' ||
            fail '파란색 API가 준비되지 않았습니다.'
        wait_until 30 docker exec rhwp-web-blue wget -qO /dev/null -T 5 http://127.0.0.1/ ||
            fail '파란색 웹이 준비되지 않았습니다.'
        write_colors blue green
        if ! docker compose run --rm --no-deps web nginx -t; then
            rm -f deploy/active-color.conf deploy/idle-color.conf
            fail '라우터 설정 검사에 실패했습니다.'
        fi
        if docker inspect rhwp-api >/dev/null 2>&1; then
            # 기존 API가 라우터의 DNS 별칭과 충돌하지 않도록 중지한다.
            docker stop rhwp-api
        fi
        docker compose up -d --no-deps --no-build --force-recreate web
        wait_until 90 public_ready "$GIT_SHA" blue || fail '최초 전환 후 공개 상태 확인에 실패했습니다.'
        printf '최초 전환 완료. 활성 blue (%s), 대기 green입니다.\n' "$GIT_SHA"
        ;;
    status)
        load_colors
        printf '활성: %s / 대기: %s\n' "$active" "$idle"
        active_failed=0
        for color in "$active" "$idle"; do
            for service in web api; do
                container=rhwp-$service-$color
                if ! docker inspect --format '{{.Name}} 이미지={{.Config.Image}} ({{.Image}}) 커밋={{index .Config.Labels "org.opencontainers.image.revision"}} 상태={{.State.Status}}' "$container" 2>/dev/null; then
                    printf '%s: 컨테이너를 확인할 수 없습니다.\n' "$container"
                    if [[ $color == "$active" ]]; then active_failed=1; fi
                    continue
                fi
                if [[ $service == web ]]; then
                    probe=(wget -qO /dev/null -T 5 http://127.0.0.1/)
                else
                    probe=(python -c 'import urllib.request; urllib.request.urlopen("http://127.0.0.1:8000/api/health", timeout=5).close()')
                fi
                if docker exec "$container" "${probe[@]}" >/dev/null 2>&1; then
                    printf '  상태 검사 정상\n'
                else
                    printf '  상태 검사 실패\n'
                    if [[ $color == "$active" ]]; then active_failed=1; fi
                fi
            done
        done
        (( active_failed == 0 )) || fail '활성 색상에 비정상 서비스가 있습니다.'
        ;;
    deploy)
        load_colors
        build_source=main
        if [[ ${2:-} == --source ]]; then
            source_dir=$(cd "$3" && pwd -P)
            [[ $(git -C "$source_dir" rev-parse --show-toplevel) == "$source_dir" ]] ||
                fail '소스는 Git 작업 트리의 루트여야 합니다.'
            clean_build "$source_dir"
            # 이미지 안의 앱 사용자가 읽을 수 있어야 한다 (러너 umask 가 0077 이면 API 가 뜨지 못한다).
            [[ -z $(find "$source_dir/api" "$source_dir/frontend" -path '*/node_modules' -prune -o ! -perm -o+r -print -quit) ]] ||
                fail '소스에 다른 사용자가 읽을 수 없는 파일이 있습니다. 러너 umask(0022)를 확인하세요.'
            build_source=candidate
            export API_BUILD_CONTEXT="$source_dir/api" WEB_BUILD_CONTEXT="$source_dir/frontend"
            # 후보 API는 활성 러너의 인증 토큰을 받지 않는다.
            export PIPELINE_TOKEN=
            # 리뷰 전 AI 코드가 운영 데이터와 비밀값에 닿지 않게 한다: 빈 데이터 폴더와 임시 비밀값.
            # ONLYOFFICE 서명 키(JWT_SECRET)만 문서 변환 테스트에 필요해서 넘긴다.
            candidate_root=${RHWP_CANDIDATE_DIR:-$HOME/Docker/rhwp-ai-work/candidate}
            mkdir -p "$candidate_root"
            # API 는 uid 10001 로 돈다. 운영 data/ 와 같이 누구나 쓸 수 있게 만든다.
            docker run --rm -v "$candidate_root:/c" alpine:3.20 sh -c 'rm -rf /c/data && mkdir -p /c/data && chmod 0777 /c/data'
            candidate_admin=$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')
            umask 077
            {
                printf 'JWT_SECRET=%s\n' "$(sed -n 's/^JWT_SECRET=//p' .env)"
                printf 'SIGN_SECRET=%s\n' "$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
                printf 'ADMIN_USERNAME=admin\nADMIN_PASSWORD=%s\n' "$candidate_admin"
            } >"$candidate_root/candidate.env"
            umask 022
            export API_ENV_FILE="$candidate_root/candidate.env" API_DATA_DIR="$candidate_root/data"
            # 후보는 데이터와 서명 키가 운영과 달라서 ONLYOFFICE 다운로드·콜백이 라우터(활성 운영 API)로 가면 실패한다.
            export API_INTERNAL_URL_FOR_COLOR="http://api-$idle:8000"
            export ADMIN_PASSWORD="$candidate_admin"
        else
            [[ $(git symbolic-ref --quiet --short HEAD) == main ]] || fail 'main 브랜치에서 배포하세요.'
            clean_build
            # Compose가 .env에서 빌드 경로를 가져오지 않도록 기본값을 지정한다.
            export API_BUILD_CONTEXT=./api WEB_BUILD_CONTEXT=./frontend API_ENV_FILE=.env API_DATA_DIR=./data API_INTERNAL_URL_FOR_COLOR=http://web:8080
            unset ADMIN_PASSWORD
        fi
        old_sha=$(revision "rhwp-api-$active")
        # 호스트 DNS 가 가끔 5초 넘게 걸려 한 번의 실패로 배포가 멈췄다 (2026-12-07). 30초 동안 다시 확인한다.
        wait_until 30 public_ready "$old_sha" "$active" || fail '기록된 활성 색상과 공개 서비스 상태를 확인하세요.'
        rm -f "$tested" "$previous"
        printf '대기 색상 %s에 %s 빌드를 시작합니다.\n' "$idle" "$GIT_SHA"
        build_pair "$idle"
        wait_until 90 preview_ready "$GIT_SHA" "$idle" || fail '미리보기 상태 검사에 실패했습니다.'
        BASE_URL="$preview" tests/run-api-tests.sh || fail '미리보기 API 테스트에 실패했습니다.'
        # API 테스트만으로는 화면 회귀(공유 포인터 등)를 놓쳐 AI 수정이 '배포 완료'까지 갔다 (2026-12-07).
        # 브라우저 E2E 를 미리보기에 돌린다. 테스트 파일은 후보가 아니라 main 작업 트리의 것을 쓴다.
        # 전체 실행 중 ONLYOFFICE 부하로 net::ERR_FAILED 가 가끔 나서 실패한 케이스만 한 번 다시 돌린다.
        # 긴급 시에만 BLUEGREEN_E2E=0 으로 건너뛴다.
        if [[ ${BLUEGREEN_E2E:-1} != 0 ]]; then
            WEB_URL="$preview" API_URL="$preview" tests/e2e/run.sh --reporter=line --retries=1 ||
                fail '미리보기 브라우저(E2E) 테스트에 실패했습니다.'
        fi
        ids=$(pair_id "$idle")
        printf '%s\n%s\nsource=%s\nhead=%s\n' "$idle" "$ids" "$build_source" "$build_head" >"$tested"
        printf '미리보기 검증 완료 (%s, %s).\n' "$preview" "$build_source"
        ;;
    switch)
        load_colors
        ids=$(pair_id "$idle")
        [[ $(git symbolic-ref --quiet --short HEAD) == main ]] || fail 'main 브랜치에서 전환하세요.'
        clean_build
        [[ $(cat "$tested" 2>/dev/null) == "$idle"$'\n'"$ids"$'\n'"source=main"$'\n'"head=$build_head" ]] ||
            fail '현재 main HEAD의 검증된 대기 빌드가 없습니다. 일반 deploy를 실행하세요.'
        sha=$(revision "rhwp-api-$idle")
        [[ $sha == "$GIT_SHA" && $(revision "rhwp-web-$idle") == "$GIT_SHA" ]] ||
            fail '대기 이미지가 현재 main HEAD와 일치하지 않습니다.'
        old_sha=$(revision "rhwp-api-$active")
        old_ids=$(pair_id "$active")
        preview_ready "$sha" "$idle" || fail '대기 색상의 상태가 정상적이지 않습니다.'
        if [[ ${2:-} == --wait-idle ]]; then wait_idle; fi
        switch_to_idle "$sha" "$old_sha"
        printf '%s\n%s\n' "$active" "$old_ids" >"$previous"
        rm -f "$tested"
        ;;
    rollback)
        load_colors
        rollback
        ;;
    watch)
        load_colors
        [[ -s $previous ]] || fail '감시할 직전 전환 기록이 없습니다.'
        sha=$(revision "rhwp-api-$active")
        deadline=$((SECONDS + ${2:-10} * 60))
        metric="myoffice_http_request_duration_seconds_count{color=\"$active\""
        ratio_query="(sum(rate(${metric},status=~\"5..\"}[1m])) / sum(rate(${metric}}[1m])) >= 0) or vector(0)"
        while :; do
            # DNS 지연 한 번으로 잘못 롤백하지 않게 30초 동안 다시 확인한다.
            wait_until 30 check_health "$public" "$sha" "$active" ||
                watch_rollback '공개 API 상태 확인에 실패했습니다.'
            up=$(prom_value "max(up{job=\"api\",color=\"$active\"})") || fail 'Prometheus 조회에 실패했습니다.'
            [[ $up == 0 || $up == 1 ]] || fail 'Prometheus에 활성 색상의 API 대상이 없습니다.'
            if [[ $up == 0 ]]; then watch_rollback '활성 API 지표 대상이 내려갔습니다.'; fi
            ratio=$(prom_value "$ratio_query") || fail '5xx 비율 조회에 실패했습니다.'
            [[ $ratio =~ ^[0-9]+([.][0-9]+)?([eE][-+]?[0-9]+)?$ ]] || fail '5xx 비율이 유효하지 않습니다.'
            printf '활성 %s API up=%s, 5xx 비율=%s\n' "$active" "$up" "$ratio"
            if awk -v ratio="$ratio" 'BEGIN {exit !(ratio > 0.05)}'; then
                watch_rollback '5xx 비율이 5%를 초과했습니다.'
            fi
            (( SECONDS < deadline )) || break
            remaining=$((deadline - SECONDS))
            sleep "$((remaining < 15 ? remaining : 15))"
        done
        printf '감시를 완료했습니다.\n'
        ;;
esac
