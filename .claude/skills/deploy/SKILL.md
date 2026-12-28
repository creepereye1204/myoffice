---
name: deploy
description: 알오피스 웹과 API를 운영에 배포할 때 사용한다.
---

기본 절차는 개발계 검증 후 운영 반영이다. [배포와 롤백](../../../docs/deploy-and-rollback.md#개발계--운영-반영-기본-절차)을 읽는다.

1. 저장소 루트에서 `git status --short`로 변경을 확인하고, 승인된 파일만 커밋해 `git push origin main`을 실행한다. GitHub CI(`gh run list --workflow CI --limit 1`)가 통과할 때까지 기다린다. 실패하면 멈춘다.
2. `tools/dev.sh deploy`를 실행한다. 개발계 API 테스트나 E2E가 실패하면 운영 반영 전에 멈추고 원인을 보고한다.
3. `tools/release.sh`를 실행한다. 이 명령이 반영 조건 확인, 블루/그린 빌드, 전환, 감시, 배포 태그 푸시까지 한다. 감시 중 자동 롤백되면 실패로 보고한다.
4. 문제가 보이면 `tools/release.sh rollback`으로 직전 버전으로 되돌린다.

아래는 개발계를 거치지 않는 예전 수동 절차다. 개발계가 동작하지 않을 때만 쓴다.


1. [배포와 롤백](../../../docs/deploy-and-rollback.md)을 읽는다. 저장소 루트에서 `git status --short`와 `git diff --cached`로 배포할 변경과 스테이징을 확인한다. 변경이 있으면 승인된 파일만 스테이징한 뒤 `git commit`을 실행한다. 배포할 변경이 커밋에 없거나 작업 트리가 깨끗하지 않으면 멈춘다.
2. 단일 배포에서 전환하는 경우 [최초 전환](../../../docs/deploy-and-rollback.md#단일-웹api에서-최초-전환) 절차를 먼저 사용한다. 일반 배포는 `tools/bluegreen.sh deploy`를 실행한다. 이 명령이 대기 색상의 상태 검사와 API 테스트를 실행한다. 실패하면 운영 전환 전에 멈춘다.
3. 필요한 경우 `http://127.0.0.1:18090`에서 변경에 맞는 미리보기 테스트를 실행한다. 테스트 전용 계정과 문서를 사용한다. 추가 검증을 마치면 `tools/bluegreen.sh switch --wait-idle`을 실행한다.
4. `tools/bluegreen.sh watch 10`을 실행한다. 감시 또는 변경에 필요한 [브라우저 테스트](../../../docs/testing.md)가 실패하면 태그를 만들기 전에 멈춘다. 단일 배포에서의 직접 빌드·기동 명령은 [복구 절차](../../../docs/deploy-and-rollback.md#롤백과-단일-배포-복구)를 따른다.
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
