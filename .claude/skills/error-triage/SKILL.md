---
name: error-triage
description: 운영 오류를 묶어 보고 스택과 요청 ID로 원인을 조사할 때 사용한다.
---

1. [모니터링과 오류](../../../docs/monitoring-and-errors.md)를 읽는다. 저장소 루트에서 `python3 tools/errors_report.py --days 7`을 실행한다. 조사 기간에 맞춰 `--days`의 값을 바꾼다. 로그 디렉터리를 읽을 수 없으면 경로와 권한을 확인한 뒤 멈춘다.
2. 반복 횟수가 많거나 영향이 큰 오류 묶음을 고른다. 첫 스택 프레임과 요청 ID를 확인한다. 아래 Bash 블록에 스택의 함수명과 요청 ID를 입력한다. 해당 값이 없으면 빈 줄을 입력한다.

   ```bash
   stack_symbol='<스택의 함수명>'  # 대화형 입력 대신 실행 전에 값을 채운다
   if [[ -n "$stack_symbol" ]]; then
     rg -n -F -- "$stack_symbol" api/app frontend/public
   fi
   request_id='<요청 ID>'  # 대화형 입력 대신 실행 전에 값을 채운다
   if [[ -n "$request_id" ]]; then
     rg -n -F -- "$request_id" data/logs
   fi
   docker logs --since 1h rhwp-api
   ```

3. 발생 구간, 영향, 근거, 수정할 코드, 검증 방법을 짧게 적는다. 재현이나 연결 근거가 없으면 확인한 범위까지만 기록한다. 문서 내용, 파일 이름, 공유 토큰, 이메일, 실제 사용자 이름이나 로그 원문을 작업 파일에 쓰지 않는다.
