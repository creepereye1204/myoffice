// 프론트엔드 린트 설정. 직접 작성한 frontend/public/js/**/*.js만 검사한다.
// vendor/와 rhwp/는 외부 라이브러리와 빌드 결과물이라 제외한다.
import js from "@eslint/js";
import globals from "globals";

export default [
  // miniPaint 호환용 심볼릭 링크는 js/ 아래 원본만 검사한다.
  { ignores: ["frontend/public/vendor/**", "frontend/public/rhwp/**", "**/node_modules/**", ".worktrees/**", "design-proposals/**", "tests/**"] },
  js.configs.recommended,
  {
    files: ["frontend/public/js/**/*.js"],
    languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: { ...globals.browser } },
    rules: {
      // 저장소·측정 같은 부가 기능은 실패해도 화면을 막지 않도록 일부러 오류를 무시한다.
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-unused-vars": "error",
      "preserve-caught-error": "error",
    },
  },
  {
    // 빌드 때 실행하는 Node 스크립트
    files: ["**/*.mjs"],
    languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: { ...globals.node } },
  },
  {
    // 이름 입력에서 제어 문자를 걸러 내는 정규식이다.
    files: ["frontend/public/js/pages/login.js"],
    rules: { "no-control-regex": "off" },
  },
];
