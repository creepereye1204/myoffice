#!/bin/sh
set -eu

exec docker exec -i rhwp-grafana sh -s 2>/dev/null <<'CONTAINER'
set -eu

auth=$(printf '%s:%s' "${GF_SECURITY_ADMIN_USER:?}" "${GF_SECURITY_ADMIN_PASSWORD:?}" | base64 | tr -d '\n')
status=$(printf 'Authorization: Basic %s\n' "$auth" |
    curl --disable --silent --max-time 35 --output /dev/null \
        --write-out '%{http_code}' --header @- --header 'Content-Type: application/json' \
        --variable %ALERT_EMAIL_TO \
        --expand-data '{
          "alert": {"labels": {"alertname": "메일 발송 테스트"}},
          "receivers": [{
            "name": "admin-email",
            "grafana_managed_receiver_configs": [{
              "uid": "admin-email",
              "name": "admin-email",
              "type": "email",
              "settings": {
                "addresses": {{ALERT_EMAIL_TO:json}},
                "singleEmail": true,
                "subject": "[알오피스 알림] 메일 발송 테스트"
              }
            }]
          }]
        }' \
        http://127.0.0.1:3000/grafana/api/alertmanager/grafana/config/api/v1/receivers/test) || :
printf '%s\n' "${status:-000}"
[ "$status" = 200 ]
CONTAINER
