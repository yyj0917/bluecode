# Plan: Phase 1 — CLI Init Command

**Status**: 🟡 In Progress
**Created**: 2026-04-02
**Updated**: 2026-04-02

## Goal

`npx bluecode init` 실행 시 현재 디렉토리에 `.bluecode/` 폴더 트리를 생성하고 기본 템플릿을 주입한다.

## Requirements

- `.bluecode/` 폴더 + 하위 구조 생성
- 기본 템플릿 파일 주입 (BLUECODE.md, rules/, workflows/, config.json 등)
- `.gitignore`에 `.bluecode/config.json` 자동 추가
- 이미 초기화된 경우 안내 메시지 출력
- 에러 핸들링 (권한, 디스크 등)

---

## 1. packages/cli/src/ 폴더 구조

```
packages/cli/src/
├── index.ts                    # CLI 진입점, commander 프로그램 정의
├── commands/
│   ├── init.ts                 # bluecode init 명령어 핸들러
│   ├── push.ts                 # (Phase 4) bluecode push
│   └── ui.ts                   # (Phase 5) bluecode ui
├── templates/
│   ├── bluecode-md.ts          # BLUECODE.md 템플릿 문자열
│   ├── typescript-rules.ts     # rules/typescript.md 템플릿
│   ├── docs-readme.ts          # docs/README.md 템플릿
│   ├── review-flow.ts          # workflows/review-flow.json 템플릿
│   └── config.ts               # config.json 기본값 + Zod 스키마
└── utils/
    ├── logger.ts               # chalk + ora 래퍼 (구조화된 CLI 출력)
    └── fs.ts                   # fs-extra 래퍼 (안전한 파일 쓰기)
```

### 파일별 역할

| 파일 | 역할 |
|------|------|
| `index.ts` | commander 프로그램 등록, `init`/`push`/`ui` 서브커맨드 연결 |
| `commands/init.ts` | init 전체 로직: 존재 검사 → 폴더 생성 → 템플릿 쓰기 → gitignore 패치 |
| `templates/*.ts` | 각 템플릿의 내용을 문자열/객체로 export. 런타임에 파일로 씀 |
| `utils/logger.ts` | `info()`, `success()`, `warn()`, `error()` — chalk 색상 + ora 스피너 |
| `utils/fs.ts` | `ensureDir()`, `writeFileSafe()`, `appendToGitignore()` |

---

## 2. 각 템플릿 파일의 기본 내용

### .bluecode/BLUECODE.md

```markdown
# Team Conventions

이 파일은 BlueCode AI 에이전트가 코드 리뷰 시 참조하는 팀 전역 프롬프트입니다.
아래에 팀의 코딩 철학, 아키텍처 원칙, 중요한 컨텍스트를 작성하세요.

## 프로젝트 개요

<!-- 프로젝트가 무엇인지, 핵심 도메인은 무엇인지 -->

## 아키텍처 원칙

<!-- 레이어 구조, 의존 방향, 금지 패턴 등 -->

## 리뷰 우선순위

1. 보안 취약점
2. 버그 가능성
3. 성능 문제
4. 컨벤션 위반
5. 가독성

## 기타 컨텍스트

<!-- 팀 특이사항, 기술 부채, 진행 중 마이그레이션 등 -->
```

### .bluecode/rules/typescript.md

```markdown
# TypeScript Conventions

## Type Safety
- `any` 사용 금지. `unknown` + 타입 가드 또는 Zod 파싱 사용
- `as` 타입 단언 시 안전한 이유를 주석으로 명시
- `@ts-ignore` / `@ts-expect-error` 금지 (이슈 링크 없이)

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
```

### .bluecode/docs/README.md

```markdown
# Team Docs

이 폴더에 팀 문서를 넣으면 BlueCode RAG가 자동으로 인덱싱합니다.
코드 리뷰 시 관련 문서가 AI 에이전트에게 컨텍스트로 주입됩니다.

## 추천 문서

- API 설계 가이드
- DB 스키마 규칙
- 에러 코드 정의
- 온보딩 체크리스트
```

### .bluecode/workflows/review-flow.json

```jsonc
{
  "$schema": "https://bluecode.dev/schemas/workflow-v1.json",
  "name": "default-review",
  "version": "1.0.0",
  "description": "기본 코드 리뷰 워크플로우",
  "trigger": "pre-push",
  "steps": [
    {
      "id": "diff-analyze",
      "agent": "diff-analyzer",
      "description": "git diff 파싱 및 변경 요약 생성",
      "input": {
        "source": "git-diff",
        "options": {
          "staged": true,
          "ignoreWhitespace": true
        }
      },
      "output": "diff-summary"
    },
    {
      "id": "rag-retrieve",
      "agent": "rag-retriever",
      "description": "변경 내용과 관련된 팀 규칙 검색",
      "input": {
        "source": "diff-summary",
        "options": {
          "maxResults": 5,
          "searchPaths": ["rules/", "docs/"]
        }
      },
      "output": "relevant-rules",
      "dependsOn": ["diff-analyze"]
    },
    {
      "id": "code-review",
      "agent": "code-reviewer",
      "description": "diff + 규칙 기반 코드 리뷰 수행",
      "input": {
        "source": ["diff-summary", "relevant-rules"],
        "options": {
          "severity": ["error", "warning"],
          "autoFix": false
        }
      },
      "output": "review-result",
      "dependsOn": ["diff-analyze", "rag-retrieve"]
    },
    {
      "id": "pr-write",
      "agent": "pr-writer",
      "description": "리뷰 통과 시 Draft PR 자동 생성",
      "input": {
        "source": ["diff-summary", "review-result"],
        "options": {
          "draft": true,
          "template": "default"
        }
      },
      "output": "pr-url",
      "dependsOn": ["code-review"],
      "condition": {
        "field": "review-result.passed",
        "equals": true
      }
    }
  ],
  "onFailure": {
    "action": "block-push",
    "notify": "terminal"
  },
  "timeout": 120
}
```

### .bluecode/config.json

```jsonc
{
  "$schema": "https://bluecode.dev/schemas/config-v1.json",
  "version": "1.0.0",
  "models": {
    "diff-analyzer": {
      "provider": "anthropic",
      "modelId": "claude-haiku-4-5-20251001",
      "purpose": "빠르고 저렴한 diff 요약"
    },
    "code-reviewer": {
      "provider": "anthropic",
      "modelId": "claude-sonnet-4-6",
      "purpose": "정확한 코드 리뷰"
    },
    "pr-writer": {
      "provider": "anthropic",
      "modelId": "claude-sonnet-4-6",
      "purpose": "자연스러운 PR 작성"
    },
    "rag-retriever": {
      "provider": "none",
      "modelId": "fuse.js",
      "purpose": "로컬 텍스트 검색 (AI 모델 불필요)"
    }
  },
  "apiKeys": {
    "anthropic": "${ANTHROPIC_API_KEY}",
    "openai": "${OPENAI_API_KEY}"
  },
  "review": {
    "blockOnFailure": true,
    "severityThreshold": "warning",
    "maxTokensPerReview": 8000
  },
  "pr": {
    "draft": true,
    "platform": "github",
    "labels": ["ai-reviewed"]
  }
}
```

---

## 3. config.json Zod 스키마

```typescript
// packages/cli/src/templates/config.ts

import { z } from 'zod';

const modelConfigSchema = z.object({
  provider: z.enum(['anthropic', 'openai', 'none']),
  modelId: z.string(),
  purpose: z.string().optional(),
});

const configSchema = z.object({
  $schema: z.string().optional(),
  version: z.string(),
  models: z.record(z.string(), modelConfigSchema),
  apiKeys: z.record(z.string(), z.string()),
  review: z.object({
    blockOnFailure: z.boolean().default(true),
    severityThreshold: z.enum(['error', 'warning', 'info']).default('warning'),
    maxTokensPerReview: z.number().int().positive().default(8000),
  }),
  pr: z.object({
    draft: z.boolean().default(true),
    platform: z.enum(['github', 'gitlab']).default('github'),
    labels: z.array(z.string()).default([]),
  }),
});

type BlueCodeConfig = z.infer<typeof configSchema>;
```

**API 키 해석 규칙**: `${ENV_VAR_NAME}` 형식은 런타임에 `process.env`에서 읽음. 직접 키 문자열도 허용하되, 경고 메시지 출력("환경변수 사용을 권장합니다").

---

## 4. review-flow.json 워크플로우 스키마

```typescript
// packages/core/src/swarm/types.ts 에서 정의

import { z } from 'zod';

const workflowStepSchema = z.object({
  id: z.string(),
  agent: z.string(),
  description: z.string().optional(),
  input: z.object({
    source: z.union([z.string(), z.array(z.string())]),
    options: z.record(z.string(), z.unknown()).optional(),
  }),
  output: z.string(),
  dependsOn: z.array(z.string()).optional(),
  condition: z.object({
    field: z.string(),
    equals: z.unknown(),
  }).optional(),
});

const workflowSchema = z.object({
  $schema: z.string().optional(),
  name: z.string(),
  version: z.string(),
  description: z.string().optional(),
  trigger: z.enum(['pre-push', 'pre-commit', 'manual']),
  steps: z.array(workflowStepSchema).min(1),
  onFailure: z.object({
    action: z.enum(['block-push', 'warn', 'continue']),
    notify: z.enum(['terminal', 'discord', 'slack']).optional(),
  }).optional(),
  timeout: z.number().int().positive().default(120),
});

type Workflow = z.infer<typeof workflowSchema>;
type WorkflowStep = z.infer<typeof workflowStepSchema>;
```

**DAG 실행 모델**: `dependsOn` 필드로 에이전트 실행 순서를 DAG로 결정. 의존이 없는 스텝은 병렬 실행 가능. `condition`이 falsy이면 해당 스텝을 스킵.

---

## 5. 에러 케이스

| 에러 | 감지 방법 | 처리 |
|------|-----------|------|
| `.bluecode/` 이미 존재 | `fs.existsSync('.bluecode')` | `warn("이미 초기화되어 있습니다. --force로 재초기화할 수 있습니다.")` + exit 0 |
| 쓰기 권한 없음 | `fs.access(cwd, fs.constants.W_OK)` catch | `error("현재 디렉토리에 쓰기 권한이 없습니다.")` + exit 1 |
| 디스크 공간 부족 | `ENOSPC` 에러 catch | `error("디스크 공간이 부족합니다.")` + 생성된 파일 롤백 + exit 1 |
| git 저장소가 아님 | `simple-git.checkIsRepo()` | `warn("Git 저장소가 아닙니다. .gitignore 설정을 건너뜁니다.")` + 계속 진행 |
| .gitignore 없음 | `!fs.existsSync('.gitignore')` | 새 `.gitignore` 파일 생성 후 `config.json` 항목 추가 |
| .gitignore에 이미 항목 있음 | 파일 내용에서 `.bluecode/config.json` 검색 | 중복 추가하지 않음 |
| 부분 실패 (일부 파일만 생성) | 각 파일 쓰기마다 try-catch | 성공한 파일 목록 출력 + 실패 파일 에러 출력 + exit 1 |

### --force 플래그

```
bluecode init --force
```

기존 `.bluecode/` 폴더가 있어도 덮어쓰기. 단, `config.json`은 보존 (API 키 포함 가능). 사용자에게 확인 프롬프트:

```
⚠ .bluecode/ 폴더가 이미 존재합니다.
  config.json은 보존하고 나머지 파일을 재생성합니다.
  계속하시겠습니까? (y/N)
```

---

## init 명령어 실행 흐름

```
bluecode init
  │
  ├─ 1. 쓰기 권한 확인
  │     └─ 실패 → 에러 + exit 1
  │
  ├─ 2. .bluecode/ 존재 확인
  │     └─ 존재 + no --force → 경고 + exit 0
  │     └─ 존재 + --force → config.json 백업 후 계속
  │
  ├─ 3. 폴더 구조 생성
  │     ├─ .bluecode/
  │     ├─ .bluecode/rules/
  │     ├─ .bluecode/docs/
  │     ├─ .bluecode/skills/
  │     └─ .bluecode/workflows/
  │
  ├─ 4. 템플릿 파일 쓰기
  │     ├─ BLUECODE.md
  │     ├─ rules/typescript.md
  │     ├─ docs/README.md
  │     ├─ workflows/review-flow.json
  │     └─ config.json
  │
  ├─ 5. .gitignore 패치
  │     ├─ git repo 확인
  │     ├─ .gitignore 존재 확인 (없으면 생성)
  │     └─ .bluecode/config.json 항목 추가 (중복 방지)
  │
  └─ 6. 완료 메시지
        ├─ ✓ .bluecode/ 초기화 완료
        ├─ → BLUECODE.md를 편집해서 팀 컨텍스트를 추가하세요
        ├─ → config.json에 API 키를 설정하세요
        └─ → ANTHROPIC_API_KEY 환경변수 설정을 권장합니다
```

---

## Architecture Impact

- `packages/cli/src/templates/` — 새 디렉토리, 템플릿 문자열 관리
- `packages/core/src/swarm/types.ts` — Workflow/WorkflowStep Zod 스키마 추가
- CLI에서 core의 Zod 스키마를 직접 import하지 않음 (cli 자체 config 스키마 보유, core의 workflow 스키마는 런타임 검증용)

## Implementation Steps

1. `packages/cli/src/utils/logger.ts` — chalk + ora CLI 출력 유틸 구현
2. `packages/cli/src/utils/fs.ts` — ensureDir, writeFileSafe, appendToGitignore 구현
3. `packages/cli/src/templates/*.ts` — 5개 템플릿 파일 내용 작성
4. `packages/cli/src/commands/init.ts` — init 명령어 전체 로직 구현
5. `packages/cli/src/index.ts` — commander 프로그램에 init 서브커맨드 등록
6. 단위 테스트: 템플릿 생성, gitignore 패치, 중복 실행 방어

## Test Strategy

- **Unit**: 각 템플릿 내용이 유효한지 (JSON parse, Zod validate)
- **Unit**: gitignore 패치 로직 (없을 때 생성, 중복 방지, 기존 내용 보존)
- **Integration**: 임시 디렉토리에서 init 실행 → 모든 파일/폴더 존재 확인
- **Integration**: 이미 초기화된 디렉토리에서 재실행 → 경고 메시지 + exit 0
- **Integration**: --force 플래그 → config.json 보존 + 나머지 재생성

## Open Questions

- `bluecode init --template <name>` 으로 언어별 기본 rules 선택 지원할지 (Phase 1 이후)
- husky pre-push hook 자동 설정을 init에 포함할지, 별도 `bluecode hook` 명령으로 분리할지

## Decision Log

| Date | Decision | Reasoning |
|------|----------|-----------|
| 2026-04-02 | 템플릿을 TS 문자열로 관리 (별도 파일 아님) | 빌드 시 asset 복사 불필요, tsup 단일 번들에 포함 가능 |
| 2026-04-02 | config.json에 `${ENV_VAR}` 패턴 사용 | 직접 키 노출 방지 + 12-factor app 원칙 준수 |
| 2026-04-02 | rag-retriever의 provider를 "none"으로 | fuse.js 텍스트 검색은 AI 모델 불필요, 토큰 비용 절약 |
| 2026-04-02 | workflow에 DAG 기반 dependsOn 사용 | 미래에 병렬 에이전트 실행 지원 가능, JSON으로 표현 간단 |
| 2026-04-02 | --force 시 config.json 보존 | API 키 재설정 번거로움 방지, 사용자 데이터 우선 보호 |
