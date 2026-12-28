#!/bin/sh
# 격리된 API로 API 테스트를 실행한다. GitHub Actions와 로컬에서 같은 방식으로 쓴다.
# 운영 데이터, .env, ONLYOFFICE, Ollama 없이 빈 데이터와 실행마다 새로 만든 비밀값을 쓴다.
# ONLYOFFICE·Ollama가 필요한 테스트(@pytest.mark.onlyoffice, ollama)는 건너뛰고 개발계 E2E에서 검증한다.
# 사용: tests/ci/run-api-ci.sh [pytest 인자]
set -eu
cd "$(dirname "$0")/../.."

image=rhwp-api-ci:${GITHUB_SHA:-local}
name=rhwp-ci-api-$$
admin_password=$(openssl rand -hex 16)

docker build -q -t "$image" api >/dev/null
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM

# 새 Docker 네트워크를 만들지 않는다. 테스트 컨테이너가 API 컨테이너의 네트워크를 같이 쓴다.
docker run -d --name "$name" --network bridge --tmpfs /data:uid=10001 \
  -e DATA_DIR=/data \
  -e JWT_SECRET="$(openssl rand -hex 32)" -e SIGN_SECRET="$(openssl rand -hex 32)" \
  -e ADMIN_USERNAME=admin -e ADMIN_PASSWORD="$admin_password" \
  -e FEEDBACK_AI_URL=http://127.0.0.1:9 -e DS_INTERNAL_URL=http://onlyoffice/ -e API_INTERNAL_URL=http://127.0.0.1:8000 \
  -e CORS_ORIGINS=http://127.0.0.1:8000 \
  "$image" >/dev/null

i=0
until docker exec "$name" python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health')" >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt 60 ]; then docker logs "$name"; echo "API가 시작하지 않았습니다." >&2; exit 1; fi
  sleep 1
done

docker run --rm --network "container:$name" \
  -v "$PWD/tests:/t:ro" -v "$PWD/api/app:/app-src/app:ro" -w /t/api \
  -e PYTHONPATH=/app-src -e CI_ISOLATED=1 \
  -e BASE_URL=http://127.0.0.1:8000 -e API_URL=http://127.0.0.1:8000 -e WEB_URL=http://127.0.0.1:8000 \
  -e ADMIN_PASSWORD="$admin_password" \
  python:3.12-slim sh -c 'pip install -q --disable-pip-version-check --root-user-action=ignore -r /t/requirements.txt && python -m pytest -q -p no:cacheprovider -m "not onlyoffice and not ollama" "$@"' sh "$@"
