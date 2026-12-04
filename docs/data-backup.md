언제 읽나 — 운영 데이터를 백업하거나 백업본으로 복원할 때 읽는다.

# 데이터 백업과 복원

## 백업

저장소 루트의 Bash에서 아래 블록을 한 번에 실행한다. SQLite WAL의 커밋된 변경은 `.backup`으로 복사한다. 문서 파일은 별도로 읽으므로 백업 중 쓰기가 있으면 DB와 파일의 시점이 다를 수 있다. 같은 시점의 백업이 필요하면 쓰기를 멈춘 뒤 실행한다.

```bash
(
  set -euo pipefail
  umask 077
  backup_root=/home/smalllab/Docker/rhwp-backups
  mkdir -p "$backup_root"
  chmod 700 "$backup_root"
  stage=$(mktemp -d "$backup_root/.pending.XXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  mkdir "$stage/snapshot" "$stage/verify"
  test -s data/app.db
  sqlite3 data/app.db ".backup '$stage/snapshot/app.db'"

  tar --exclude='./app.db' --exclude='./app.db-wal' --exclude='./app.db-shm' \
      -c -C data . -C "$stage/snapshot" app.db | gzip > "$stage/data.tar.gz"
  (
    cd "$stage"
    sha256sum data.tar.gz > data.tar.gz.sha256
    sha256sum -c data.tar.gz.sha256
  )

  gzip -dc "$stage/data.tar.gz" | tar -x -C "$stage/verify"
  test -s "$stage/verify/app.db"
  test "$(sqlite3 -readonly "$stage/verify/app.db" 'PRAGMA integrity_check;')" = ok
  source_count=$(find data/ws -type f -printf '.' | wc -c)
  backup_count=$(find "$stage/verify/ws" -type f -printf '.' | wc -c)
  printf 'ws 파일 수: 원본 %s / 백업 %s\n' "$source_count" "$backup_count"
  test "$source_count" -eq "$backup_count"

  backup_dir=$(mktemp -d "$backup_root/backup-$(date +%Y%m%d)-XXXXXX")
  mv -- "$stage/data.tar.gz" "$stage/data.tar.gz.sha256" "$backup_dir/"
  printf '%s\n' "$backup_dir"
)
```

오류가 나거나 파일 수가 다르면 백업을 성공으로 기록하지 않는다. 쓰기 작업이 끝난 뒤 다시 실행한다. 이 압축 경로에서 `tar -czf`가 실패한 적이 있어 `tar -c` 출력을 `gzip`에 연결한다. 보관 디렉터리는 Git 밖에 있다. 같은 디스크에만 두면 디스크 장애 때 원본과 백업을 함께 잃을 수 있다.

## 복원

복원하면 백업 이후의 변경이 운영 화면에서 사라진다. 대상 백업과 이 영향을 사용자에게 설명하고 명시적 확인을 받은 뒤 실행한다. 백업 명령이 출력한 디렉터리의 전체 경로를 입력한다. 체크섬을 확인하고 실행 중인 두 색상의 API를 모두 멈춘다. 단일 배포 체크아웃에서는 기존 `api` 서비스에 같은 절차를 적용한다. 기존 `data/`를 옮긴 뒤 빈 디렉터리에 압축을 푼다.

```bash
(
  set -euo pipefail
  backup_dir='<백업 디렉터리 전체 경로>'  # 대화형 입력 대신 실행 전에 값을 채운다
  [[ "$backup_dir" = /* ]]
  (cd "$backup_dir" && sha256sum -c data.tar.gz.sha256)

  saved=$(mktemp -d /home/smalllab/Docker/rhwp-backups/before-restore.XXXXXX)
  mapfile -t api_services < <(docker compose ps --status running --services api-blue api-green)
  [[ ${#api_services[@]} -gt 0 ]]
  docker compose stop "${api_services[@]}"
  mv -- data "$saved/data"
  printf '이전 데이터: %s\n' "$saved/data"
  mkdir -m 700 data
  gzip -dc "$backup_dir/data.tar.gz" | tar -x -C data
  test -s data/app.db
  test "$(sqlite3 -readonly data/app.db 'PRAGMA integrity_check;')" = ok
  docker compose up -d --no-build --force-recreate "${api_services[@]}"
)
```

압축 풀기나 무결성 확인이 실패하면 API를 시작하지 않는다. 옮겨 둔 이전 데이터와 실패 원인을 확인한다. 성공한 뒤 API 상태와 문서 목록을 확인한다. 상태 확인 명령은 [배포와 롤백](deploy-and-rollback.md)에 있다.
