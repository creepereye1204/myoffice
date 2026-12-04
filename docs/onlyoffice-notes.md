언제 읽나 — ONLYOFFICE 편집기의 저장, 입력 또는 SDK를 수정할 때 읽는다.

# ONLYOFFICE 9.2 메모

편집 영역은 iframe이다. Ctrl+S는 서버 저장을 요청한다. 호스트 화면과 iframe 안에서 각각 키 입력을 확인한다.

9.2 번들은 난독화된 이름을 쓴다. 연동에서는 공개 `asc_*` API 이름만 사용한다. 예전 선택 표시 코드는 `asc_GetSelectionBounds`, `asc_GetSelectedText`, `asc_getActiveRangeStr`를 사용했다 (`fd28b42`). 이 번들에서 `WordControl`, `m_oLogicDocument` 같은 이름으로 내부 객체에 접근할 수 없다.

설치된 버전에서 지원하는 이름은 컨테이너의 번들을 복사해 검색한다. 저장소 루트에서 실행한다. `.oo-sdk-ref/`는 Git에서 무시한다. `find` 결과에서 필요한 번들 경로를 골라 다음 명령에 입력한다.

```sh
mkdir -p .oo-sdk-ref
docker exec rhwp-onlyoffice find /var/www/onlyoffice -type f -name 'sdk-all*.js'
bundle_path='<컨테이너 안 번들의 전체 경로>'  # 대화형 입력 대신 실행 전에 값을 채운다
docker cp "rhwp-onlyoffice:$bundle_path" .oo-sdk-ref/
rg --no-ignore -o 'asc_GetSelectionBounds|asc_GetSelectedText|asc_getActiveRangeStr' .oo-sdk-ref/
```
