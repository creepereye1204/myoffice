#!/bin/sh
# Grafana 연락처(admin-email)로 시험 메일을 보낸다. HTTP 상태 코드만 출력한다.
# 관리자 계정과 받는 주소는 컨테이너 환경 변수에서 읽고 화면에 찍지 않는다.
set -eu

exec docker exec -i rhwp-grafana sh -s 2>/dev/null <<'CONTAINER'
set -eu

auth=$(printf '%s:%s' "${GF_SECURITY_ADMIN_USER:?}" "${GF_SECURITY_ADMIN_PASSWORD:?}" | base64 | tr -d '\n')
# curl --expand-data 로 만든 본문은 Grafana 11.3 이 400 으로 거절해서 printf 로 만든다 (이메일 주소에는 따옴표가 없다)
body=$(printf '{"alert":{"annotations":{"summary":"알오피스 메일 알림 시험 발송입니다"},"labels":{"alertname":"메일 발송 테스트"}},"receivers":[{"name":"admin-email","grafana_managed_receiver_configs":[{"name":"admin-email","type":"email","settings":{"addresses":"%s","singleEmail":true,"subject":"[알오피스 알림] 메일 발송 테스트"},"secureSettings":{}}]}]}' "${ALERT_EMAIL_TO:?}")
status=$(printf 'Authorization: Basic %s\n' "$auth" |
    curl --silent --max-time 35 --output /dev/null --write-out '%{http_code}' \
        --header @- --header 'Content-Type: application/json' --data "$body" \
        http://127.0.0.1:3000/grafana/api/alertmanager/grafana/config/api/v1/receivers/test) || :
printf '%s\n' "${status:-000}"
[ "$status" = 200 ]
CONTAINER
