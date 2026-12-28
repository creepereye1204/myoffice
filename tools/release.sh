#!/usr/bin/env bash
# 운영 반영. 운영자가 이 명령 하나로 개발계에서 검증한 main 커밋을 운영에 올린다.
#   tools/release.sh            검증 확인 → 블루/그린 대기 색상 빌드 → 전환 → 감시 → 배포 태그
#   tools/release.sh rollback   직전 운영 버전으로 즉시 되돌린다.
# 반영 조건: 깨끗한 main, GitHub의 main과 같은 커밋, GitHub CI 통과, 개발계 검증(tools/dev.sh deploy) 완료.
# 감시 중 활성 API가 내려가거나 5xx 비율이 5%를 넘으면 bluegreen.sh가 자동으로 롤백한다.
set -Eeuo pipefail
cd "$(dirname "$0")/.."

verified=deploy/.dev-verified
fail() { printf '오류: %s\n' "$*" >&2; exit 1; }
trap 'printf "오류: 작업 실패 (%s행)\n" "$LINENO" >&2' ERR

case "${1:-}" in
    rollback)
        exec tools/bluegreen.sh rollback
        ;;
    "") ;;
    *) fail "사용법: $0 [rollback]" ;;
esac

[[ $(git symbolic-ref --quiet --short HEAD) == main ]] || fail 'main 브랜치에서 실행하세요.'
[[ -z $(git status --porcelain --untracked-files=all) ]] || fail '작업 트리에 커밋하지 않은 변경이 있습니다.'
head=$(git rev-parse HEAD)
sha=$(git rev-parse --short HEAD)

git fetch -q origin main
[[ $(git rev-parse origin/main) == "$head" ]] || fail 'GitHub의 main과 로컬 main이 다릅니다. 푸시하거나 받은 뒤 다시 실행하세요.'

if [[ ${RELEASE_SKIP_CI:-0} != 1 ]]; then
    ci=$(gh run list --workflow CI --commit "$head" --limit 1 --json status,conclusion -q '.[0] | "\(.status) \(.conclusion)"' 2>/dev/null || true)
    [[ $ci == "completed success" ]] || fail "GitHub CI가 통과하지 않았습니다 (${ci:-기록 없음}). 긴급할 때만 RELEASE_SKIP_CI=1로 건너뜁니다."
fi

[[ $(sed -n 's/^head=//p' "$verified" 2>/dev/null) == "$head" ]] ||
    fail "개발계 검증 기록이 ${sha}와 다릅니다. tools/dev.sh deploy를 먼저 실행하세요."

printf '운영 반영을 시작합니다: %s %s\n' "$sha" "$(git log -1 --format=%s)"
# 개발계에서 E2E를 마쳤으므로 운영 미리보기에서는 API 테스트만 돌린다. RELEASE_E2E=1이면 E2E도 다시 돌린다.
BLUEGREEN_E2E=${RELEASE_E2E:-0} tools/bluegreen.sh deploy
tools/bluegreen.sh switch --wait-idle
tools/bluegreen.sh watch "${RELEASE_WATCH_MIN:-10}"

tag="deploy-$(date +%Y%m%d)-$sha"
git rev-parse -q --verify "refs/tags/$tag" >/dev/null || git tag "$tag" "$head"
git push -q origin "$tag"
printf '운영 반영 완료: %s (태그 %s). 되돌리려면 tools/release.sh rollback\n' "$sha" "$tag"
