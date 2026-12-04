---
name: backup-data
description: 알오피스의 운영 데이터 백업을 만들고 무결성을 검증할 때 사용한다.
---

1. 저장소 루트에서 [데이터 백업](../../../docs/data-backup.md)의 **백업** Bash 블록을 사용한다. 블록은 백업 디렉터리 권한을 `700`으로 설정하고 SQLite의 `.backup`으로 WAL을 반영한 복사본을 만든다. DB 원본과 WAL·SHM을 제외하고 복사본과 나머지 데이터를 `tar -c`와 `gzip`으로 묶는다.
2. 같은 블록에서 `sha256sum -c data.tar.gz.sha256`을 통과하는지 확인한다. 임시 디렉터리로 압축을 푼 뒤 `PRAGMA integrity_check;` 결과가 `ok`인지, 원본과 백업의 `ws` 파일 수가 같은지 확인한다. 어느 단계든 실패하면 멈춘다. 백업 중 파일이 바뀌었다면 쓰기가 끝난 뒤 다시 실행한다.
3. 블록이 출력한 `/home/smalllab/Docker/rhwp-backups/` 아래 경로에 `data.tar.gz`와 `data.tar.gz.sha256`이 있는지 확인하고 위치를 보고한다.
