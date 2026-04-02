# BlueCode 코딩 컨벤션

## 모노레포 규칙

- packages/ 간 import는 패키지명으로 (@bluecode/core)
- 순환 의존성 금지. cli → core ← ui (core는 다른 패키지 import 안 함)

## 타입 규칙

- 모든 public 인터페이스는 해당 모듈의 types.ts에 정의
- Zod 스키마로 런타임 검증 추가 (외부 입력: config.json, workflow JSON)

## AI 모델 호출 규칙

- Vercel AI SDK (ai 패키지)만 사용
- 직접 fetch로 API 호출 금지
- 스트리밍은 streamText, 단발은 generateText

## 에이전트 설계 규칙

- 하나의 에이전트 = 하나의 파일 (packages/core/src/agents/)
- 모든 에이전트는 AgentDefinition 인터페이스 구현
- 에이전트는 상태를 가지지 않음 (Stateless). 상태는 Task에 저장
