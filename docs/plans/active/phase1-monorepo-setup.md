# Plan: Phase 1 — BlueCode Monorepo Initial Setup

**Status**: 🟡 In Progress
**Created**: 2026-04-02
**Updated**: 2026-04-02

## Goal

BlueCode 모노레포의 3개 패키지(`cli`, `core`, `ui`)를 pnpm workspace + turborepo 기반으로 초기 세팅한다. 기존 하니스 스캐폴드(`@project/`)를 `@bluecode/`로 전환하고, PRD에 정의된 패키지 구조를 반영한다.

## Requirements

- pnpm workspace + turborepo 빌드 시스템
- TypeScript strict mode (기존 tsconfig 유지)
- tsup으로 cli, core 빌드 / Next.js 15로 ui 빌드
- vitest 테스트 환경
- 패키지 간 의존: `cli → core`, `ui → core` (core는 독립)

---

## 1. 루트 package.json

```jsonc
{
  "name": "@bluecode/root",
  "private": true,
  "type": "module",
  "packageManager": "pnpm@9.15.0",
  "scripts": {
    "build": "turbo build",
    "dev": "turbo dev",
    "lint": "turbo lint",
    "typecheck": "turbo typecheck",
    "test": "vitest run",
    "test:watch": "vitest",
    "test:coverage": "vitest run --coverage",
    "format": "prettier --write \"packages/**/*.{ts,tsx,js,jsx,json,md}\"",
    "format:check": "prettier --check \"packages/**/*.{ts,tsx,js,jsx,json,md}\"",
    "health": "pnpm lint && pnpm typecheck && pnpm test",
    "clean": "turbo clean && rm -rf node_modules"
  },
  "devDependencies": {
    "@types/node": "^22.0.0",
    "prettier": "^3.4.0",
    "turbo": "^2.4.0",
    "typescript": "^5.7.0",
    "vitest": "^3.0.0",
    "@vitest/coverage-v8": "^3.0.0"
  },
  "engines": {
    "node": ">=22.0.0",
    "pnpm": ">=9.0.0"
  }
}
```

## 2. packages/cli/package.json

```jsonc
{
  "name": "@bluecode/cli",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "bin": {
    "bluecode": "./dist/index.js"
  },
  "scripts": {
    "build": "tsup",
    "dev": "tsup --watch",
    "typecheck": "tsc --noEmit",
    "lint": "eslint src/",
    "clean": "rm -rf dist"
  },
  "dependencies": {
    "@bluecode/core": "workspace:*",
    "commander": "^13.0.0",
    "chalk": "^5.4.0",
    "ora": "^8.1.0"
  },
  "devDependencies": {
    "tsup": "^8.3.0",
    "typescript": "^5.7.0"
  }
}
```

## 3. packages/core/package.json

```jsonc
{
  "name": "@bluecode/core",
  "version": "0.1.0",
  "type": "module",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    },
    "./swarm": {
      "types": "./dist/swarm/index.d.ts",
      "import": "./dist/swarm/index.js"
    },
    "./agents": {
      "types": "./dist/agents/index.d.ts",
      "import": "./dist/agents/index.js"
    },
    "./rag": {
      "types": "./dist/rag/index.d.ts",
      "import": "./dist/rag/index.js"
    },
    "./models": {
      "types": "./dist/models/index.d.ts",
      "import": "./dist/models/index.js"
    },
    "./git": {
      "types": "./dist/git/index.d.ts",
      "import": "./dist/git/index.js"
    }
  },
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "scripts": {
    "build": "tsup",
    "dev": "tsup --watch",
    "typecheck": "tsc --noEmit",
    "lint": "eslint src/",
    "test": "vitest run",
    "clean": "rm -rf dist"
  },
  "dependencies": {
    "ai": "^4.1.0",
    "@ai-sdk/anthropic": "^1.1.0",
    "@ai-sdk/openai": "^1.1.0",
    "simple-git": "^3.27.0",
    "@octokit/rest": "^21.0.0",
    "fuse.js": "^7.0.0",
    "zod": "^3.23.0",
    "nanoid": "^5.0.0"
  },
  "devDependencies": {
    "tsup": "^8.3.0",
    "typescript": "^5.7.0"
  }
}
```

## 4. packages/ui/package.json

```jsonc
{
  "name": "@bluecode/ui",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "next build",
    "dev": "next dev --port 3000",
    "start": "next start",
    "typecheck": "tsc --noEmit",
    "lint": "next lint",
    "clean": "rm -rf .next out"
  },
  "dependencies": {
    "@bluecode/core": "workspace:*",
    "next": "^15.2.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "@xyflow/react": "^12.0.0"
  },
  "devDependencies": {
    "@tailwindcss/postcss": "^4.0.0",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "postcss": "^8.5.0",
    "tailwindcss": "^4.0.0",
    "typescript": "^5.7.0"
  }
}
```

## 5. pnpm-workspace.yaml

```yaml
packages:
  - 'packages/*'
```

## 6. turbo.json

```jsonc
{
  "$schema": "https://turbo.build/schema.json",
  "tasks": {
    "build": {
      "dependsOn": ["^build"],
      "outputs": ["dist/**", ".next/**"],
      "cache": true
    },
    "dev": {
      "dependsOn": ["^build"],
      "persistent": true,
      "cache": false
    },
    "typecheck": {
      "dependsOn": ["^build"],
      "cache": true
    },
    "lint": {
      "cache": true
    },
    "test": {
      "cache": true
    },
    "clean": {
      "cache": false
    }
  }
}
```

## 7. tsconfig.json (루트)

```jsonc
{
  "compilerOptions": {
    "target": "ES2024",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "forceConsistentCasingInFileNames": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "outDir": "dist",
    "paths": {
      "@bluecode/core": ["./packages/core/src"],
      "@bluecode/core/*": ["./packages/core/src/*"],
      "@bluecode/cli": ["./packages/cli/src"],
      "@bluecode/ui": ["./packages/ui/src"]
    }
  },
  "include": ["packages/*/src/**/*.ts", "packages/*/src/**/*.tsx"],
  "exclude": ["node_modules", "dist", ".next", "**/*.test.ts", "**/*.spec.ts"]
}
```

## 8. packages/cli/tsconfig.json

```jsonc
{
  "extends": "../../tsconfig.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist"
  },
  "include": ["src/**/*.ts"],
  "exclude": ["node_modules", "dist", "**/*.test.ts"]
}
```

## 9. packages/core/tsconfig.json

```jsonc
{
  "extends": "../../tsconfig.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist"
  },
  "include": ["src/**/*.ts"],
  "exclude": ["node_modules", "dist", "**/*.test.ts"]
}
```

## 10. packages/ui/tsconfig.json

```jsonc
{
  "extends": "../../tsconfig.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": ".next",
    "jsx": "preserve",
    "lib": ["DOM", "DOM.Iterable", "ES2024"],
    "plugins": [{ "name": "next" }],
    "paths": {
      "@/*": ["./src/*"],
      "@bluecode/core": ["../core/src"],
      "@bluecode/core/*": ["../core/src/*"]
    }
  },
  "include": ["src/**/*.ts", "src/**/*.tsx", "next-env.d.ts"],
  "exclude": ["node_modules", ".next"]
}
```

## 11. 각 패키지 src/ 폴더 구조

### packages/cli/src/

```
packages/cli/
├── src/
│   ├── index.ts                  # CLI 진입점 (#!/usr/bin/env node)
│   ├── commands/
│   │   ├── init.ts               # bluecode init
│   │   ├── push.ts               # bluecode push
│   │   └── ui.ts                 # bluecode ui
│   └── utils/
│       └── logger.ts             # CLI 전용 로거 (chalk + ora)
├── package.json
├── tsconfig.json
└── tsup.config.ts
```

### packages/core/src/

```
packages/core/
├── src/
│   ├── index.ts                  # 메인 re-export
│   ├── swarm/
│   │   ├── index.ts              # swarm re-export
│   │   ├── types.ts              # SwarmMessage, Task 인터페이스
│   │   ├── coordinator.ts        # 워크플로우 조율기
│   │   ├── mailbox.ts            # 인메모리 메시지 큐
│   │   ├── task-runner.ts        # 태스크 상태 머신 + 실행
│   │   └── agent-runner.ts       # 에이전트 라이프사이클 관리
│   ├── agents/
│   │   ├── index.ts              # agents re-export
│   │   ├── types.ts              # AgentDefinition 인터페이스
│   │   ├── diff-analyzer.ts      # git diff 파싱 + 요약 에이전트
│   │   ├── rag-retriever.ts      # 관련 규칙 검색 에이전트
│   │   ├── code-reviewer.ts      # 코드 리뷰 에이전트
│   │   └── pr-writer.ts          # PR 작성 에이전트
│   ├── rag/
│   │   ├── index.ts              # rag re-export
│   │   ├── indexer.ts            # .md 파일 인덱싱
│   │   ├── retriever.ts          # fuse.js 기반 검색
│   │   └── chunker.ts            # 텍스트 청크 분할
│   ├── models/
│   │   ├── index.ts              # models re-export
│   │   ├── types.ts              # ModelConfig, TokenUsage 타입
│   │   ├── adapter.ts            # Vercel AI SDK 멀티 모델 어댑터
│   │   └── token-tracker.ts      # 토큰 사용량/비용 추적
│   └── git/
│       ├── index.ts              # git re-export
│       ├── diff.ts               # simple-git diff 래퍼
│       └── pr.ts                 # octokit PR 생성
├── package.json
├── tsconfig.json
└── tsup.config.ts
```

### packages/ui/src/

```
packages/ui/
├── src/
│   ├── app/
│   │   ├── layout.tsx            # Root layout
│   │   ├── page.tsx              # Dashboard 메인
│   │   ├── globals.css           # Tailwind v4 import
│   │   ├── workflow/
│   │   │   └── page.tsx          # React Flow 워크플로우 뷰
│   │   ├── history/
│   │   │   └── page.tsx          # 리뷰 히스토리
│   │   └── tokens/
│   │       └── page.tsx          # 토큰 대시보드
│   └── components/
│       └── .gitkeep
├── public/
│   └── .gitkeep
├── next.config.ts
├── postcss.config.mjs
├── package.json
└── tsconfig.json
```

## 12. tsup 설정 파일

### packages/cli/tsup.config.ts

```ts
import { defineConfig } from 'tsup';

export const config = defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'node22',
  banner: { js: '#!/usr/bin/env node' },
});
```

### packages/core/tsup.config.ts

```ts
import { defineConfig } from 'tsup';

export const config = defineConfig({
  entry: [
    'src/index.ts',
    'src/swarm/index.ts',
    'src/agents/index.ts',
    'src/rag/index.ts',
    'src/models/index.ts',
    'src/git/index.ts',
  ],
  format: ['esm'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'node22',
});
```

## 13. .gitignore

```gitignore
# Dependencies
node_modules/
.pnpm-store/

# Build outputs
dist/
.next/
out/

# IDE
.vscode/
.idea/
*.swp
*.swo

# OS
.DS_Store
Thumbs.db

# Environment
.env
.env.local
.env.*.local

# Test
coverage/

# Turborepo
.turbo/

# BlueCode user config (API 키 포함)
.bluecode/config.json
```

## 14. vitest.config.ts (루트)

```ts
import { defineConfig } from 'vitest/config';

export const config = defineConfig({
  test: {
    globals: true,
    include: ['packages/*/src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['**/*.test.ts', '**/*.d.ts', '**/index.ts'],
    },
  },
});
```

---

## Architecture Impact

- **기존 하니스 레이어 → BlueCode 패키지 매핑**:
  - `packages/types/` → `packages/core/src/swarm/types.ts`, `agents/types.ts`, `models/types.ts` (core 내부에 통합)
  - `packages/config/` → `.bluecode/config.json` + core 내 config 로더
  - `packages/repo/` → `packages/core/src/git/` (Git/GitHub 접근)
  - `packages/service/` → `packages/core/src/swarm/`, `agents/`, `rag/`, `models/`
  - `packages/runtime/` → `packages/cli/` (CLI 런타임)
  - `packages/ui/` → `packages/ui/` (Next.js 대시보드)
- 기존 6-layer 아키텍처 린터는 BlueCode 패키지 구조에 맞게 업데이트 필요

## Implementation Steps

1. 루트 package.json, pnpm-workspace.yaml, turbo.json, tsconfig.json 업데이트
2. `packages/core/` 생성 — package.json, tsconfig.json, tsup.config.ts, src/ 구조
3. `packages/cli/` 생성 — package.json, tsconfig.json, tsup.config.ts, src/ 구조
4. `packages/ui/` 생성 — package.json, tsconfig.json, next.config.ts, src/app/ 구조 (빈 셸)
5. .gitignore 업데이트
6. `pnpm install` → `pnpm typecheck` → `pnpm build` 검증

## Test Strategy

- `pnpm typecheck` — 모든 패키지 타입 체크 통과
- `pnpm build` — cli, core (tsup), ui (next build) 성공
- 각 패키지 import 해소 확인 (`@bluecode/core` → cli, ui에서 import 가능)

## Open Questions

- 기존 `packages/shared/logger` 패턴을 유지할지, core 내부 로거로 대체할지
- ESLint 설정을 어디서 관리할지 (루트 flat config vs 패키지별)
- husky hook 설정 시점 (Phase 1에 포함 vs Phase 4 push 구현 시)

## Decision Log

| Date | Decision | Reasoning |
|------|----------|-----------|
| 2026-04-02 | core에 타입 통합 (별도 types 패키지 없음) | PRD 구조상 core가 유일한 라이브러리. 별도 types 패키지는 과설계 |
| 2026-04-02 | tsup으로 cli/core 빌드 | 라이브러리 번들링에 최적. Next.js는 자체 빌드 사용 |
| 2026-04-02 | Vercel AI SDK (ai 패키지) 사용 | PRD 요구사항 + 멀티 모델 어댑터 내장 |
| 2026-04-02 | kebab-case 파일명 | CLAUDE.md 코딩 컨벤션 준수 (task-runner.ts, token-tracker.ts) |
| 2026-04-02 | core subpath exports | `@bluecode/core/swarm` 등 세분화된 import 지원 |
