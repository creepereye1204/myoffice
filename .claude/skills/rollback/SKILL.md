---
name: rollback
description: 운영 코드를 이전 배포나 백업 태그로 되돌릴 때 사용한다.
---

1. [배포와 롤백](../../../docs/deploy-and-rollback.md)을 읽고 `tools/bluegreen.sh status`로 활성·대기 버전과 상태를 확인한다.
2. 전환 직전 버전이 대기 색상에 실행 중이면 `tools/bluegreen.sh rollback`을 실행한다. 두 공개 호스트의 `/api/health`와 웹 화면을 확인한다. 공용 HAProxy는 재시작하지 않는다.
3. 더 오래된 버전이 필요하면 `git tag -l 'deploy-*' 'backup-*'`로 후보를 확인한다. 블루/그린 구성을 유지하는 되돌림 커밋을 준비하고 deploy 스킬의 미리보기·전환·감시 절차를 실행한다.
4. 최초 전환을 되돌리거나 단일 배포 태그로 직접 복구해야 하면 [단일 배포 복구](../../../docs/deploy-and-rollback.md#롤백과-단일-배포-복구) 절차로 돌아간다. 단일 배포 체크아웃에서 `docker compose build web api && docker compose up -d --force-recreate web api`를 실행한다.
5. 데이터 복원이 필요할 때는 [데이터 백업](../../../docs/data-backup.md)의 복원 절차를 읽는다. 백업 이후 변경이 사라진다는 점과 복원 대상을 사용자에게 설명한다. 명시적 확인을 받기 전에는 복원 명령을 실행하지 않는다.
