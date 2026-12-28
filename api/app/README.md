# FastAPI 백엔드 구조

`main.py`에서 앱을 만들고 수명 주기, 예외 처리기, 미들웨어와 라우터를 등록한다.
같은 도메인의 경로가 다른 경로 사이에 들어갈 수 있어 라우터 등록 순서를 유지한다.

## 의존성

기본 방향은 `router.py → service.py → core/`다. 요청 모델은 각 도메인의 `schemas.py`에 둔다.
다른 도메인의 기능은 해당 도메인의 `service.py`를 통해 가져온다.
라우터에서 사용하는 FastAPI 인증 의존성은 `domains/auth/dependencies.py`에, 파일 접근 권한 검사는 `domains/sharing/access.py`에 둔다.
`core/`는 설정, 지표, 디스크 저장소, 파일 형식 검사와 로그 개인정보 보호 등 공통 기능을 제공하며 도메인이나 `container.py`를 가져오지 않는다.
`container.py`는 도메인 서비스를 연결하고 공유 인스턴스를 생성하는 구성 루트다. 인스턴스 생성에 필요한 서비스는 이 모듈을 다시 가져오지 않는다.

## 도메인

- `domains/auth/`에서 계정, 세션과 Google 로그인을 처리한다.
- `domains/files/`에서 작업공간, 폴더, 파일 버전, 변환과 내보내기를 처리한다.
- `domains/sharing/`에서 공유 링크, 사용자 권한과 실시간 편집 방을 관리한다.
- `domains/office/`에서 ONLYOFFICE 연동과 내부 요청을 처리한다.
- `domains/drive/`에서 Google 드라이브 가져오기와 저장을 처리한다.
- `domains/admin/`에서 관리자 대시보드, 사용자와 설정을 관리한다.
- `domains/feedback/`에서 의견 접수, 첨부 이미지와 AI 검토를 처리한다.
- `domains/pipeline/`에서 수정 작업과 러너의 상태 전이를 관리한다.
- `domains/telemetry/`에서 상태 확인, 브라우저 성능 측정과 오류 수집·집계를 처리한다.
