언제 읽나 — 관리자 화면, 관리자 권한 또는 의견 접수를 다룰 때 읽는다.

# 관리자와 의견

관리자 화면은 `/admin`에 있다. 요청 경로와 권한 검사는 [API 코드](../api/app/main.py)에 있다.

| 탭 | API |
|---|---|
| 개요 | `GET /api/admin/overview` |
| 사용자 | `GET /api/admin/users`, `PATCH /api/admin/users/{id}`, `DELETE /api/admin/users/{id}`, `PUT /api/admin/settings` |
| 문서 | `GET /api/admin/documents` |
| 의견 | `GET /api/admin/feedback`, `GET·PATCH·DELETE /api/admin/feedback/{fid}`, `GET /api/admin/feedback/{fid}/images/{n}`, `POST /api/admin/feedback/{fid}/triage` |
| 의견 AI 수정 | `POST /api/admin/feedback/{fid}/fix`, `GET /api/admin/fix-jobs`, `POST /api/admin/fix-jobs/{id}/deploy`, `POST /api/admin/fix-jobs/{id}/reject`, `DELETE /api/admin/fix-jobs/{id}` |
| 에러 | `GET /api/admin/errors` |
| 서버 상태 | `GET /api/admin/status` |

관리자 권한은 계정의 `is_admin` 필드다. 권한을 부여하려면 관리자 토큰으로 `PATCH /api/admin/users/{id}`에 `{"isAdmin":true}`를 보낸다. SQLite를 직접 수정하지 않는다. 토큰은 문서나 명령 기록에 남기지 않는다.

홈과 편집기에서 의견을 보낼 수 있다. `POST /api/feedback`은 버그, 제안, 기타 의견과 선택 이메일을 받는다. 최근 오류 요약과 이미지도 첨부할 수 있다. 이미지는 최대 3장이다. 브라우저에서 크기를 줄이고 서버에서 다시 인코딩한 뒤 `data/feedback/<id>/`에 저장한다.

이미지 조회는 관리자 전용이다. 응답은 이미지 MIME 유형과 `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'`, `Cache-Control: no-store`를 보낸다.

저장소 루트에서 다음 명령으로 최근 의견을 읽는다. `--status`는 `new`, `read`, `done` 중 하나다. 출력에 이메일과 자유 입력 내용이 포함될 수 있으므로 원문을 작업 파일에 붙여 넣지 않는다.

```sh
python3 tools/feedback_report.py --days 7 --status new
```

## AI 검토

새 의견을 저장하면 API가 백그라운드에서 로컬 Ollama의 `qwen2.5:7b-instruct`로 검토한다. 관리자는 의견 탭에서 판정(적절·불명확·스팸·부적절), 분류, 우선순위, 한국어 요약과 근거를 확인하고 판정으로 목록을 필터링할 수 있다. 검토 결과는 관리자 참고용이며 의견의 처리 상태에 영향을 주지 않는다.

Ollama에는 의견 종류와 최대 4,000자의 본문만 보낸다. 별도 입력 필드와 계정 정보, 오류 기록 및 첨부 이미지는 제외하고 본문에서 감지된 이메일 주소를 가린다. 의견 본문은 신뢰할 수 없는 데이터로 구분해 전달한다. 모델에 도구를 제공하지 않으며 지정된 JSON 스키마를 통과한 결과만 저장한다. 요청당 제한 시간은 180초이며 실패 시 한 번 재시도한다.

**AI 다시 검토**를 누르면 기존 판정을 지우고 대기열에 넣는다. 이미 대기 중이거나 검토 중인 의견은 같은 작업을 계속한다. 새로고침하면 진행 상태와 결과를 볼 수 있다. API 시작 시 대기 중인 의견과 10분 넘게 검토 중인 의견을 다시 처리한다. 검토 결과 수와 소요 시간은 `myoffice_feedback_triage_total`, `myoffice_feedback_triage_seconds`에서 확인한다.

양쪽 API의 Compose 환경에 `FEEDBACK_AI_URL=`을 지정하면 대기열의 의견을 `skipped`로 기록한다. 다시 활성화한 뒤 건너뛴 의견은 **AI 다시 검토**로 처리할 수 있다.

## AI 수정 파이프라인

1. 의견 탭에서 **승인 → AI 수정**을 누르고 AI 요약을 바탕으로 수정 지시를 작성한다. 판정이 **적절** 이외이거나 판정이 없으면 원문을 확인하고 **강제 승인**을 선택한다.
2. 호스트 러너가 `origin/main`의 별도 Git 작업 트리에서 Codex CLI로 수정한다. 허용 경로를 확인한 뒤 커밋하고, 대기 색상의 미리보기에서 상태 검사와 현재 운영 저장소의 API 테스트를 실행한다. 후보 브랜치의 새 테스트는 PR에서 확인하며, 일반 배포 시 병합된 테스트를 실행한다.
3. 테스트를 통과하면 러너가 GitHub PR을 열고 관리자에게 리뷰 요청 메일을 보낸다. 의견 탭에서 PR 링크, 테스트 요약과 로그를 확인하고 변경 내용을 리뷰한다. **배포 승인**은 검증된 커밋을 병합하고 배포하도록 요청한다. **거절**은 열린 PR을 닫고 브랜치와 작업 트리를 정리한다.
4. 러너가 PR의 HEAD를 확인한 뒤 병합하고, 깨끗한 로컬 `main`을 갱신해 일반 블루/그린 배포를 시작한다. 방이 5분 동안 비지 않은 경우 전환을 한 번 더 요청한다. 이때 편집 화면은 새 API로 재접속한다. 전환 후 10분 감시를 통과하면 배포 태그를 생성하고 완료 메일을 보낸다.

| 상태 | 의미 |
|---|---|
| 수정 대기 → 수정 중 → 테스트 중 | 호스트 러너 선점, Codex 수정, 후보 미리보기 검증 |
| 배포 검토 대기 | GitHub PR과 테스트 결과를 관리자에게 표시 |
| 배포 승인됨 → 배포 중 → 배포 감시 중 → 배포 완료 | 승인, 병합·전환, 감시, 태그 발행 |
| 실패 | 수정, 배포 또는 후속 기록 중 오류 발생. PR이 남아 있으면 거절로 정리 가능 |
| 거절됨 | 관리자가 거절했으며 러너가 작업 트리와 원격 브랜치를 정리 |
| 롤백됨 | 전환 후 감시가 이전 운영 색상으로 자동 복구 |

의견 탭 상단의 **AI 수정 작업** 보드는 모든 작업을 최신순으로 표시하며 **진행 중**, **끝남**, **전체**로 필터링할 수 있다. 각 의견에는 가장 최근 작업을 표시한다. 두 위치에서 AI 검토 → 수정 → 테스트 → 리뷰 대기 → 배포 승인 → 배포 → 감시 → 완료로 이어지는 단계와 생성·갱신 시각, 현재 단계의 경과 시간을 볼 수 있다. 실패하거나 롤백된 단계는 빨간색으로 표시하고 오류와 로그는 펼쳐서 확인할 수 있다. 이전 작업의 실패 단계와 시작 시각은 저장된 PR·SHA·승인 기록과 갱신 시각으로 추정한다. 진행 중인 작업이 있는 동안 화면에 표시된 의견 탭은 10초마다 갱신된다.

**삭제**는 배포 완료, 거절됨, 롤백됨 또는 PR 번호가 없는 실패 작업에서 사용할 수 있다. 관리자 전용 작업 삭제 API는 해당 작업 행만 지우고 `204`를 반환한다. 진행 중이거나 실패 상태에 PR 번호가 있으면 `409`를 반환한다. PR이 남은 실패 작업에서는 **거절**을 사용하고, 러너가 PR과 작업 디렉터리 정리를 마친 뒤 기록을 삭제한다.

의견 삭제 API는 진행 중인 수정 작업이 있으면 `409`를 반환한다. 그 외에는 의견과 첨부 이미지, 해당 의견의 모든 종료 작업을 함께 삭제하고 `204`를 반환한다. 외부 PR이나 브랜치 정리가 필요하면 의견을 삭제하기 전에 거절 처리가 끝났는지 확인한다.

의견별 진행 중 작업은 한 건이며 두 색상 전체에서 수정·테스트·배포·감시는 한 건씩 실행한다. 상태와 승인자, 검증 SHA, 배포 SHA, 로그 끝부분은 공유 SQLite에 남는다. 러너 시작 시 1시간 넘게 수정·테스트 중인 작업과 배포·감시 중이던 작업을 실패로 기록하고 메일로 알린다. 업타임 중에도 오래된 수정·테스트 작업을 확인한다. 중단된 배포는 자동으로 재개하지 않는다. 병합 후 실패하거나 롤백된 경우 GitHub의 `main`에는 커밋이 남으므로 운영 색상과 배포 기록을 함께 확인한다.

### 권한과 후보 빌드

관리자의 승인 지시가 작업 범위를 정한다. 사용자 의견 원문과 AI 요약은 프롬프트에서 신뢰할 수 없는 데이터로 표시하며, 본문의 줄바꿈과 구분자는 JSON 문자열로 인코딩한다. Codex는 별도 작업 트리에서 `workspace-write` 샌드박스로 실행한다. 러너는 `api/app/`, `frontend/public/`, `tests/`, `docs/`의 변경만 커밋하며 경로 목록과 별개로 비밀·배포 관련 파일 및 새 심볼릭 링크를 거부한다. `.env`와 운영 데이터는 작업 트리에 복사하지 않는다. 호스트 러너 인증과 메일 설정은 운영 저장소의 `.env`에서 필요한 키만 읽는다.

후보 API는 기존 미리보기와 동일한 운영 데이터 볼륨과 Compose 환경을 사용하며 러너 인증 토큰은 빈 값으로 주입한다. 프롬프트 구분과 파일 검사에 더해 승인자가 원문과 PR을 확인해야 한다. 미리보기의 API 코드 자체에는 공유 데이터와 API 환경에 접근할 권한이 있으므로, 이 미리보기를 신뢰할 수 없는 코드에 대한 격리 환경으로 사용하지 않는다. 후보 색상은 운영 전환 및 롤백 대상에서 제외된다. 관리자 승인 후에만 PR을 병합하고 병합된 `main`을 다시 빌드해 전환한다.

### 호스트 러너 설치와 중지

호스트 배포 계정에 Python 3.8, Codex CLI, Git, 인증된 GitHub CLI 및 Docker Compose 권한이 필요하다. 같은 계정에서 Codex 로그인이 되어 있어야 하며, GitHub에 브랜치를 푸시하고 PR을 생성·병합·닫을 수 있어야 한다. `gh auth status`와 서비스의 `PATH`를 확인한다. 설치 경로가 다르면 유닛의 `WorkingDirectory`와 `PATH`를 조정한다.

운영 `.env`에 새 `PIPELINE_TOKEN`을 설정하고 메일 설정 `ALERT_SMTP_USER`, `ALERT_SMTP_PASSWORD`, `ALERT_EMAIL_TO`를 확인한다. 공유 데이터 백업 후 업데이트를 커밋한 `main`에서 아래 운영 반영 절차를 실행한다. 첫 명령에서 라우터가 재생성될 때 짧은 연결 중단이 있을 수 있다. [배포와 롤백](deploy-and-rollback.md#일반-배포)

```sh
cd ~/Docker/rhwp
docker compose up -d --no-deps --force-recreate web &&
  tools/bluegreen.sh deploy &&
  tools/bluegreen.sh switch --wait-idle &&
  tools/bluegreen.sh watch 10 &&
  tests/run-api-tests.sh test_fix_pipeline.py
```

활성 API가 전환된 뒤 러너를 설치한다.

```sh
mkdir -p ~/.config/systemd/user
install -m 0644 tools/ai-pipeline/rhwp-ai-pipeline.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now rhwp-ai-pipeline.service
systemctl --user status rhwp-ai-pipeline.service
```

로그아웃 후에도 계속 실행하려면 배포 계정에서 `loginctl enable-linger "$USER"`를 설정한다.

로그는 `~/Docker/rhwp-ai-work/logs/job-<id>.log` 및 `journalctl --user -u rhwp-ai-pipeline.service`에서 확인한다. 로그에 의견과 명령 출력이 포함될 수 있으므로 접근 권한을 배포 계정으로 제한한다. 메일 전송 실패도 러너 로그에 기록한다. 러너를 중지하고 자동 시작을 끄려면 `systemctl --user disable --now rhwp-ai-pipeline.service`를 실행한다.

### 추가 안전장치와 메일

- **후보 빌드 격리:** `bluegreen.sh deploy --source` 로 올린 후보(리뷰 전 AI 코드)는 운영 `data/`와 `.env`를 쓰지 않는다. `~/Docker/rhwp-ai-work/candidate/` 의 빈 데이터 폴더와 매번 새로 만든 임시 비밀값(관리자 비밀번호·SIGN_SECRET)으로 뜬다. 문서 변환 테스트에 필요한 ONLYOFFICE 서명 키(JWT_SECRET)만 넘긴다. 후보 컨테이너는 네트워크를 쓸 수 있으므로 이 키는 남는 위험이다.
- **유출 검사:** Codex 샌드박스는 작업 트리 밖 파일도 읽을 수 있다. 저장소가 공개라서 러너는 커밋 전에 변경 내용에 `.env` 값이 들어 있는지, 이진 파일이나 200KB 넘는 파일이 있는지 검사하고 있으면 중단한다.
- **메일:** 새 의견 AI 검토 결과(적절·불명확만, 스팸·부적절·자동 테스트 의견은 제외), 리뷰 요청(PR 링크), 수정·테스트 실패, 배포 완료, 자동 롤백, 러너 재시작 때 멈춘 작업, 거절 처리 완료.

### 자동 재시도

- **테스트 실패:** 후보가 미리보기 API 테스트에 실패하면 러너가 실패 로그를 Codex 에 주고 다시 고치게 한다. 첫 수정 포함 최대 3번. 테스트를 지우거나 약하게 만들지 말라고 지시하고, 재수정 결과도 경로·유출 검사를 다시 거친다. 3번 모두 실패하면 메일. 테스트 요약에 `AI 수정 N회`가 기록되면 작업 카드에도 횟수를 표시한다.
- **일시적 실패:** 테스트 이전 단계(상태 검사·컨테이너 기동)가 실패하면 60초 뒤 같은 빌드로 한 번 더. git fetch/push 와 PR 생성은 15초 간격 최대 3번. 그래도 실패하면 배포 도구·서버 문제로 보고 메일만 보낸다 (AI 에게 배포 도구를 고치게 하지 않는다).
