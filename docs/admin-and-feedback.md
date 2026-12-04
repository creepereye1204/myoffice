언제 읽나 — 관리자 화면, 관리자 권한 또는 의견 접수를 다룰 때 읽는다.

# 관리자와 의견

관리자 화면은 `/admin`에 있다. 요청 경로와 권한 검사는 [API 코드](../api/app/main.py)에 있다.

| 탭 | API |
|---|---|
| 개요 | `GET /api/admin/overview` |
| 사용자 | `GET /api/admin/users`, `PATCH /api/admin/users/{id}`, `DELETE /api/admin/users/{id}`, `PUT /api/admin/settings` |
| 문서 | `GET /api/admin/documents` |
| 의견 | `GET /api/admin/feedback`, `GET·PATCH /api/admin/feedback/{fid}`, `GET /api/admin/feedback/{fid}/images/{n}`, `POST /api/admin/feedback/{fid}/triage` |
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
