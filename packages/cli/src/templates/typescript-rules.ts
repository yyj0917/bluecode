export const typescriptRulesTemplate = `# TypeScript Conventions

## Type Safety
- \`any\` 사용 금지. \`unknown\` + 타입 가드 또는 Zod 파싱 사용
- \`as\` 타입 단언 시 안전한 이유를 주석으로 명시
- \`@ts-ignore\` / \`@ts-expect-error\` 금지 (이슈 링크 없이)

## Naming
- PascalCase: 타입, 인터페이스, 클래스, 컴포넌트
- camelCase: 변수, 함수, 메서드
- kebab-case: 파일명, 디렉토리명
- SCREAMING_SNAKE_CASE: 상수

## Imports
- named export만 사용 (default export 금지)
- 외부 → 내부 → 상대경로 순서

## Error Handling
- 에러를 삼키지 않기. 로깅 후 rethrow 또는 명시적 처리
- try-catch는 복구 가능한 에러에만 사용

## Functions
- 함수당 하나의 책임
- 파라미터 3개 초과 시 객체 파라미터 사용
- 반환 타입 명시
`;
