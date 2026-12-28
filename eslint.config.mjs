// 프론트엔드 린트 설정. 직접 작성한 frontend/public/*.js만 검사한다.
// vendor/와 rhwp/는 외부 라이브러리와 빌드 결과물이라 제외한다.
import js from "@eslint/js";
import globals from "globals";

export default [
  { ignores: ["frontend/public/vendor/**", "frontend/public/rhwp/**", "**/node_modules/**", ".worktrees/**", "design-proposals/**", "tests/**"] },
  js.configs.recommended,
  {
    files: ["frontend/public/*.js"],
    languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: { ...globals.browser } },
    rules: {
      // 저장소·측정 같은 부가 기능은 실패해도 화면을 막지 않도록 일부러 오류를 무시한다.
      "no-empty": ["error", { allowEmptyCatch: true }],
      // 남은 5건(안 쓰는 변수 2, 원인 오류 누락 3)은 프론트엔드 폴더 정리 배포 때 고치고 error로 올린다.
      "no-unused-vars": "warn",
      "preserve-caught-error": "warn",
    },
  },
  {
    // 빌드 때 실행하는 Node 스크립트
    files: ["**/*.mjs"],
    languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: { ...globals.node } },
  },
  {
    // 이름 입력에서 제어 문자를 걸러 내는 정규식이다.
    files: ["frontend/public/login.js"],
    rules: { "no-control-regex": "off" },
  },
];
