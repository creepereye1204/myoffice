---
name: rollback
description: 운영 코드를 이전 배포나 백업 태그로 되돌릴 때 사용한다.
---

1. [배포와 롤백](../../../docs/deploy-and-rollback.md)을 읽는다. 저장소 루트에서 `git status --short`로 작업 트리를 확인한다. 변경이 남아 있으면 멈춘다. `git tag -l 'deploy-*' 'backup-*'`로 후보를 확인하고 되돌릴 태그를 정한다.
2. 아래 블록을 실행한다. 태그가 없거나 코드 전환·빌드·기동이 실패하면 멈춘다.

   ```bash
   (
     set -e
     tag='<롤백할 태그>'  # 대화형 입력 대신 실행 전에 값을 채운다
     git show-ref --verify "refs/tags/$tag"
     git checkout --detach "refs/tags/$tag"
     docker compose build web api && docker compose up -d web api
   )
   ```

3. `docker compose ps web api`로 기동을 확인한다. `curl -fsS https://www.myoffice.p-e.kr/api/health`가 `{"ok":true}`를 반환하는지 확인한다. 실패하면 로그를 확인하고 롤백 완료로 기록하지 않는다. 공용 HAProxy는 재시작하지 않는다.
4. 데이터 복원이 필요할 때는 [데이터 백업](../../../docs/data-backup.md)의 복원 절차를 읽는다. 백업 이후 변경이 사라진다는 점과 복원 대상을 사용자에게 설명한다. 명시적 확인을 받기 전에는 복원 명령을 실행하지 않는다.
