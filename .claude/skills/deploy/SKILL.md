---
name: deploy
description: 알오피스 웹과 API를 운영에 배포할 때 사용한다.
---

1. [배포와 롤백](../../../docs/deploy-and-rollback.md)을 읽는다. 저장소 루트에서 `git status --short`와 `git diff --cached`로 배포할 변경과 스테이징을 확인한다. 변경이 있으면 승인된 파일만 스테이징한 뒤 `git commit`을 실행한다. 배포할 변경이 커밋에 없거나 작업 트리가 깨끗하지 않으면 멈춘다.
2. `docker compose build web api && docker compose up -d web api`를 실행한다. 실패하면 멈춘다. 공용 HAProxy는 재시작하지 않는다.
3. `docker compose ps web api`에서 두 서비스가 뜰 때까지 기다린다. 아래 명령을 실행한다. 웹이 정상 응답하고 API가 `{"ok":true}`를 반환해야 한다. 계속 실패하면 멈춘다.

   ```sh
   curl -fsS -o /dev/null https://www.myoffice.p-e.kr/
   curl -fsS https://www.myoffice.p-e.kr/api/health
   ```

4. `tests/run-api-tests.sh`를 실행한다. [테스트 문서](../../../docs/testing.md)에서 변경에 맞는 E2E 스펙을 고른다. 예를 들어 오피스 저장을 바꿨다면 `tests/e2e/run.sh office.spec.js --workers=1`을 실행한다. 병렬 실행에서 실패했다면 실패한 케이스만 단독 재실행한다. 재현되는 실패가 있으면 태그를 만들기 전에 멈춘다.
5. 아래 블록으로 주석 태그를 만들고 배포한 커밋과 태그를 `origin`에 푸시한다. 짧은 배포 이름을 입력한다. 이름이 비어 있거나 태그가 이미 있으면 멈춘다. 푸시가 실패하면 완료로 기록하지 않는다.

   ```bash
   (
     set -e
     branch=$(git symbolic-ref --short HEAD)
     deploy_name='<배포 이름>'  # 대화형 입력 대신 실행 전에 값을 채운다
     [[ "$deploy_name" =~ ^[a-zA-Z0-9][a-zA-Z0-9-]*$ ]]
     tag="deploy-$(date +%Y%m%d)-$deploy_name"
     git tag -a "$tag" -m "$tag"
     git push --atomic origin "HEAD:refs/heads/$branch" "refs/tags/$tag"
   )
   ```
