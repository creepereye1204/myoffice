#!/usr/bin/env bash
# README 사용 장면 GIF를 개발계에서 녹화한다. 빈 데이터와 이번 실행에서 만든 테스트 계정만 쓴다.
# 사용: tools/record-demo.sh [장면...]   (home hwp office realtime, 생략하면 전부)
# 결과: docs/images/demo-<장면>.gif
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
dev_root=${RHWP_DEV_DIR:-$HOME/Docker/rhwp-dev}
url=http://127.0.0.1:18101
admin=$(sed -n 's/^ADMIN_PASSWORD=//p' "$dev_root/dev.env")
[[ -n $admin ]] || { echo "개발계 dev.env가 없습니다. tools/dev.sh deploy를 먼저 실행하세요." >&2; exit 1; }
curl -fsS "$url/api/health" >/dev/null || { echo "개발계가 응답하지 않습니다: $url" >&2; exit 1; }

e2e=$root/tests/e2e
out=$e2e/demo/out
rm -rf "$out"
[[ -d $e2e/node_modules ]] || (cd "$e2e" && npm ci --no-audit --no-fund)
scenes=("$@"); grep_arg=()
(( ${#scenes[@]} )) && grep_arg=(--grep "^($(IFS='|'; echo "${scenes[*]}"))$")
(cd "$e2e" && ADMIN_PASSWORD=$admin WEB_URL=$url API_URL=$url npx playwright test --config demo/demo.config.js "${grep_arg[@]}")

# webm -> GIF: 시작 표시 이후만 쓰고, 팔레트를 만들어 960px·12fps로 줄인다.
gif() { # gif <입력 필터 그래프 입력들...> <출력>
    local out_file=$1 filter=$2; shift 2
    ffmpeg -loglevel error -y "$@" -filter_complex "$filter,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" "$out_file"
}
start() { cat "$out/$1/$2.start"; }
for dir in "$out"/*/; do
    scene=$(basename "$dir")
    dest=$root/docs/images/demo-$scene.gif
    if [[ $scene == realtime ]]; then
        gif "$dest" "[0:v]fps=12,scale=640:-2:flags=lanczos[l];[1:v]fps=12,scale=640:-2:flags=lanczos[r];[l][r]hstack=inputs=2" \
            -ss "$(start realtime owner)" -i "$dir/owner.webm" -ss "$(start realtime guest)" -i "$dir/guest.webm"
    else
        gif "$dest" "[0:v]fps=12,scale=960:-2:flags=lanczos" -ss "$(start "$scene" owner)" -i "$dir/owner.webm"
    fi
    echo "$dest $(du -h "$dest" | cut -f1)"
done
