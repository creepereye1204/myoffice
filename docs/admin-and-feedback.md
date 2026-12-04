언제 읽나 — 관리자 화면, 관리자 권한 또는 의견 접수를 다룰 때 읽는다.

# 관리자와 의견

관리자 화면은 `/admin`에 있다. 요청 경로와 권한 검사는 [API 코드](../api/app/main.py)에 있다.

| 탭 | API |
|---|---|
| 개요 | `GET /api/admin/overview` |
| 사용자 | `GET /api/admin/users`, `PATCH /api/admin/users/{id}`, `DELETE /api/admin/users/{id}`, `PUT /api/admin/settings` |
| 문서 | `GET /api/admin/documents` |
| 의견 | `GET /api/admin/feedback`, `PATCH /api/admin/feedback/{fid}`, `GET /api/admin/feedback/{fid}/images/{n}` |
| 에러 | `GET /api/admin/errors` |
| 서버 상태 | `GET /api/admin/status` |

관리자 권한은 계정의 `is_admin` 필드다. 권한을 부여하려면 관리자 토큰으로 `PATCH /api/admin/users/{id}`에 `{"isAdmin":true}`를 보낸다. SQLite를 직접 수정하지 않는다. 토큰은 문서나 명령 기록에 남기지 않는다.

홈과 편집기에서 의견을 보낼 수 있다. `POST /api/feedback`은 버그, 제안, 기타 의견과 선택 이메일을 받는다. 최근 오류 요약과 이미지도 첨부할 수 있다. 이미지는 최대 3장이다. 브라우저에서 크기를 줄이고 서버에서 다시 인코딩한 뒤 `data/feedback/<id>/`에 저장한다.

이미지 조회는 관리자 전용이다. 응답은 이미지 MIME 유형과 `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'`, `Cache-Control: no-store`를 보낸다.

저장소 루트에서 다음 명령으로 최근 의견을 읽는다. `--status`는 `new`, `read`, `done` 중 하나다. 출력에 이메일과 자유 입력 내용이 포함될 수 있으므로 원문을 작업 파일에 붙여 넣지 않는다.

```sh
python3 tools/feedback_report.py --days 7 --status new
```
