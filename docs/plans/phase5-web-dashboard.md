# Phase 5: BlueCode Web Dashboard

> `bluecode ui` 실행 시 localhost:3100에서 워크플로우 시각화, 리뷰 결과, 토큰 사용량을 보여주는 웹 대시보드

---

## 1. 전체 흐름도

```
bluecode push [--pr]
  │
  ├─ ... (기존 리뷰 파이프라인 실행) ...
  │
  └─ saveExecutionState(snapshot, stateDir)
        ├─ .bluecode/.state/latest.json  (최신 결과 덮어쓰기)
        └─ .bluecode/.state/history/2026-04-02T09-30-00.json  (이력 복사)


bluecode ui [--port 3100]
  │
  ├─ 1. .bluecode/ 존재 확인
  ├─ 2. Next.js dev 서버 기동 (port 3100)
  │     └→ BLUECODE_STATE_DIR=".bluecode/.state" 환경변수 전달
  └─ 3. 브라우저 자동 열기 (open http://localhost:3100)
```

### 데이터 흐름

```
┌──────────────────────────────┐      ┌───────────────────────────────────┐
│         CLI (push)           │      │           Web Dashboard           │
│                              │      │                                   │
│  Coordinator.run()           │      │  ┌─── API Routes ──────────────┐ │
│     │                        │      │  │                              │ │
│     └→ WorkflowSnapshot      │      │  │  GET /api/state             │ │
│          │                   │      │  │    → latest.json 읽기       │ │
│          └→ saveExecution    │      │  │                              │ │
│               State()  ──────┼──→   │  │  GET /api/history           │ │
│               │              │      │  │    → history/ 파일 목록     │ │
│               ├─ latest.json │      │  │                              │ │
│               └─ history/    │      │  │  GET /api/history/[id]      │ │
│                  *.json      │      │  │    → 특정 실행 결과         │ │
│                              │      │  └──────────────────────────────┘ │
└──────────────────────────────┘      │                                   │
                                      │  ┌─── Pages ───────────────────┐ │
                                      │  │  /          대시보드 메인   │ │
                                      │  │  /workflow   React Flow     │ │
                                      │  │  /history    실행 히스토리  │ │
                                      │  │  /tokens     토큰 차트      │ │
                                      │  └──────────────────────────────┘ │
                                      └───────────────────────────────────┘
```

---

## 2. 테마 & 디자인 시스템

### 2.1 컬러 팔레트

> 주요 색상: **파란색** (Blue)

```
Primary:
  50:  #eff6ff   (배경 하이라이트)
  100: #dbeafe   (카드 배경 호버)
  200: #bfdbfe   (보더)
  500: #3b82f6   (주요 액센트 — 버튼, 링크, 활성 탭)
  600: #2563eb   (호버 상태)
  700: #1d4ed8   (프레스 상태)
  900: #1e3a5f   (사이드바 배경)

Neutral:
  50:  #f8fafc   (페이지 배경)
  100: #f1f5f9   (카드 배경)
  200: #e2e8f0   (보더, 디바이더)
  400: #94a3b8   (보조 텍스트)
  700: #334155   (본문 텍스트)
  900: #0f172a   (헤딩 텍스트)

Semantic:
  success: #10b981 (approved, 통과)
  danger:  #ef4444 (rejected, 에러)
  warning: #f59e0b (경고)
  info:    #3b82f6 (정보 — primary와 동일)
```

### 2.2 Tailwind v4 테마 설정

```css
/* globals.css */
@import "tailwindcss";

@theme {
  --color-primary-50: #eff6ff;
  --color-primary-100: #dbeafe;
  --color-primary-200: #bfdbfe;
  --color-primary-500: #3b82f6;
  --color-primary-600: #2563eb;
  --color-primary-700: #1d4ed8;
  --color-primary-900: #1e3a5f;

  --color-surface: #f8fafc;
  --color-card: #ffffff;
  --color-sidebar: #1e293b;
  --color-sidebar-active: #2563eb;

  --radius-card: 0.75rem;
  --shadow-card: 0 1px 3px 0 rgb(0 0 0 / 0.1);
}
```

### 2.3 Shadcn UI 커스터마이즈

- `--primary`: `#3b82f6` (blue-500)
- `--primary-foreground`: `#ffffff`
- `--accent`: `#eff6ff` (blue-50)
- 모든 컴포넌트 border-radius: `0.75rem`
- 다크모드는 v1에서 미지원 (향후 확장 가능)

---

## 3. 상태 저장 — Core 패키지 확장

### 3.1 `packages/core/src/state/types.ts`

```typescript
import { z } from 'zod';
import { workflowConfigSchema, taskSchema } from '../swarm/types.js';
import { tokenUsageSchema } from '../models/types.js';
import { reviewResultSchema } from '../agents/types.js';

// ─── Execution Snapshot ───────────────────────────────────────────────────────

export const executionSnapshotSchema = z.object({
  /** 고유 실행 ID (uuid v4) */
  id: z.string(),

  /** 워크플로우 설정 복사본 */
  workflow: workflowConfigSchema,

  /** 에이전트별 태스크 실행 결과 */
  tasks: z.array(
    z.object({
      agentId: z.string(),
      status: z.enum(['completed', 'failed', 'skipped']),
      startedAt: z.number(),
      completedAt: z.number().optional(),
      /** 에이전트별 출력 (JSON-serializable) */
      output: z.unknown().optional(),
      error: z.string().optional(),
    }),
  ),

  /** 에이전트별 토큰 사용량 */
  tokenUsage: z.object({
    byAgent: z.record(z.string(), tokenUsageSchema),
    total: tokenUsageSchema,
  }),

  /** 코드 리뷰 최종 결과 (없을 수 있음 — 워크플로우 실패 시) */
  reviewResult: reviewResultSchema.optional(),

  /** 워크플로우 전체 상태 */
  status: z.enum(['completed', 'failed']),

  /** 에러 메시지 (status === 'failed'일 때) */
  error: z.string().optional(),

  /** 실행 시작 시각 (epoch ms) */
  startedAt: z.number(),

  /** 실행 종료 시각 (epoch ms) */
  completedAt: z.number(),

  /** git 메타데이터 */
  git: z.object({
    branch: z.string(),
    /** 변경된 파일 수 */
    filesChanged: z.number().int().nonnegative(),
    /** 커밋 해시 (HEAD) */
    headCommit: z.string().optional(),
  }),
});

export type ExecutionSnapshot = z.infer<typeof executionSnapshotSchema>;

// ─── History Index ──────────────────────────────────────────────────────────

/** history/ 폴더 내 파일 목록용 요약 */
export const historyEntrySchema = z.object({
  id: z.string(),
  filename: z.string(),
  status: z.enum(['completed', 'failed']),
  reviewApproved: z.boolean().optional(),
  filesChanged: z.number(),
  totalTokens: z.number(),
  branch: z.string(),
  timestamp: z.number(),
});

export type HistoryEntry = z.infer<typeof historyEntrySchema>;
```

### 3.2 `packages/core/src/state/writer.ts`

```typescript
import { writeFileSync, mkdirSync, copyFileSync } from 'fs';
import { join } from 'path';
import type { ExecutionSnapshot } from './types.js';

/**
 * 실행 결과 스냅샷을 파일 시스템에 저장.
 *
 * 1. outputDir/latest.json — 최신 실행 결과 (덮어쓰기)
 * 2. outputDir/history/{timestamp}.json — 이력 복사
 *
 * @param snapshot - 저장할 실행 스냅샷
 * @param outputDir - 상태 저장 디렉토리 (기본: .bluecode/.state)
 */
export function saveExecutionState(
  snapshot: ExecutionSnapshot,
  outputDir: string,
): void;

/**
 * WorkflowRun + 토큰 집계로 ExecutionSnapshot 생성.
 * Coordinator 실행 결과를 대시보드에 적합한 포맷으로 변환.
 */
export function buildSnapshot(params: {
  workflowRun: WorkflowRun;
  tokenUsage: { byAgent: Record<string, TokenUsage>; total: TokenUsage };
  gitInfo: { branch: string; filesChanged: number; headCommit?: string };
}): ExecutionSnapshot;
```

**동작 상세:**

| 단계 | 동작 | 에러 처리 |
|------|------|-----------|
| 1 | `mkdirSync(outputDir, { recursive: true })` | 권한 오류 → throw |
| 2 | `mkdirSync(join(outputDir, 'history'), { recursive: true })` | 동일 |
| 3 | `JSON.stringify(snapshot, null, 2)` → `latest.json` 쓰기 | 직렬화 실패 → throw |
| 4 | `latest.json` → `history/{ISO-timestamp}.json` 복사 | 복사 실패 → 로그만 (history 누락은 치명적이지 않음) |

**파일명 포맷:** `2026-04-02T09-30-00-000Z.json` (`:` → `-` 치환으로 Windows 호환)

**`latest.json` 예시:**

```json
{
  "id": "exec_abc123",
  "workflow": {
    "name": "review-flow",
    "version": "1.0.0",
    "nodes": [...]
  },
  "tasks": [
    {
      "agentId": "diff-analyzer",
      "status": "completed",
      "startedAt": 1743580200000,
      "completedAt": 1743580205000,
      "output": "파일 3개 변경: ..."
    },
    {
      "agentId": "rag-retriever",
      "status": "completed",
      "startedAt": 1743580205000,
      "completedAt": 1743580206000
    },
    {
      "agentId": "code-reviewer",
      "status": "completed",
      "startedAt": 1743580206000,
      "completedAt": 1743580215000,
      "output": { "approved": true, "summary": "코드 품질 양호", "feedbacks": [] }
    },
    {
      "agentId": "pr-writer",
      "status": "skipped"
    }
  ],
  "tokenUsage": {
    "byAgent": {
      "diff-analyzer": { "input_tokens": 1200, "output_tokens": 450 },
      "code-reviewer": { "input_tokens": 3500, "output_tokens": 800 }
    },
    "total": { "input_tokens": 4700, "output_tokens": 1250 }
  },
  "reviewResult": {
    "approved": true,
    "summary": "코드 품질 양호. 네이밍 컨벤션 준수.",
    "feedbacks": []
  },
  "status": "completed",
  "startedAt": 1743580200000,
  "completedAt": 1743580216000,
  "git": {
    "branch": "feature/add-auth",
    "filesChanged": 3,
    "headCommit": "a1b2c3d"
  }
}
```

### 3.3 `packages/core/src/state/reader.ts`

```typescript
import type { ExecutionSnapshot, HistoryEntry } from './types.js';

/**
 * latest.json 읽기.
 * 파일이 없으면 null 반환.
 */
export function readLatestState(stateDir: string): ExecutionSnapshot | null;

/**
 * history/ 폴더 내 파일 목록을 HistoryEntry[]로 반환.
 * 최신순 정렬 (내림차순).
 * 각 파일을 파싱하여 요약 정보만 추출.
 */
export function listHistory(stateDir: string): HistoryEntry[];

/**
 * history/ 폴더 내 특정 파일 읽기.
 * 파일이 없으면 null 반환.
 */
export function readHistoryEntry(
  stateDir: string,
  filename: string,
): ExecutionSnapshot | null;
```

### 3.4 Core 패키지 export 확장

`packages/core/src/index.ts`에 추가:

```typescript
// ─── State ────────────────────────────────────────────────────────────────────
export * from './state/types.js';
export * from './state/writer.js';
export * from './state/reader.js';
```

---

## 4. CLI 명령어 — `bluecode ui`

### 4.1 `packages/cli/src/commands/ui.ts`

```typescript
interface UiOptions {
  port?: number;
  open?: boolean;
}

/**
 * bluecode ui 명령어 핸들러.
 *
 * 1. .bluecode/ 폴더 존재 확인
 * 2. packages/ui의 Next.js 서버 기동
 *    - dev 모드: `next dev --port {port}`
 *    - prod 모드: 빌드 후 `next start --port {port}` (향후)
 * 3. BLUECODE_STATE_DIR 환경변수로 상태 디렉토리 전달
 * 4. --open 플래그 시 브라우저 자동 열기
 */
export async function runUi(options: UiOptions): Promise<void>;
```

### 4.2 CLI 등록 (`packages/cli/src/index.ts` 확장)

```typescript
program
  .command('ui')
  .description('웹 대시보드를 localhost에서 실행')
  .option('-p, --port <number>', '포트 번호', '3100')
  .option('--no-open', '브라우저 자동 열기 비활성화')
  .action(async (options: { port?: string; open?: boolean }) => {
    await runUi({
      port: Number(options.port) || 3100,
      open: options.open !== false,
    });
  });
```

### 4.3 서버 기동 상세

```
runUi()
  │
  ├─ 1. cwd에 .bluecode/ 존재 확인
  │     └→ 없으면 displayError("Run 'bluecode init' first") + exit 1
  │
  ├─ 2. 환경변수 설정
  │     ├─ BLUECODE_STATE_DIR = path.resolve(cwd, '.bluecode/.state')
  │     └─ BLUECODE_CWD = cwd
  │
  ├─ 3. Next.js 프로세스 spawn
  │     ├─ child_process.spawn('npx', ['next', 'dev', '--port', port])
  │     ├─ cwd: packages/ui 경로 (패키지 내 resolve)
  │     └─ stdio: 'inherit' (터미널에 로그 전달)
  │
  ├─ 4. 서버 시작 대기
  │     └→ localhost:{port} 접속 가능 확인 (최대 10초)
  │
  └─ 5. 브라우저 열기 (--open)
        └→ open('http://localhost:{port}')
```

**에러 케이스:**

| 상황 | 처리 |
|------|------|
| `.bluecode/` 미존재 | `displayError` + exit 1 |
| 포트 이미 사용 중 | "Port {port} is already in use" + exit 1 |
| Next.js 설치 안 됨 | "Run 'pnpm install' first" + exit 1 |
| 서버 시작 타임아웃 | "Failed to start dashboard server" + exit 1 |

---

## 5. UI 패키지 구조

### 5.1 디렉토리 트리

```
packages/ui/
├── src/
│   ├── app/
│   │   ├── layout.tsx                 # 루트 레이아웃 (사이드바 + 메인)
│   │   ├── page.tsx                   # / 대시보드 메인
│   │   ├── workflow/
│   │   │   └── page.tsx               # /workflow React Flow 시각화
│   │   ├── history/
│   │   │   ├── page.tsx               # /history 실행 히스토리 목록
│   │   │   └── [id]/
│   │   │       └── page.tsx           # /history/[id] 특정 실행 상세
│   │   ├── tokens/
│   │   │   └── page.tsx               # /tokens 토큰 사용량 차트
│   │   ├── api/
│   │   │   ├── state/
│   │   │   │   └── route.ts           # GET /api/state → latest.json
│   │   │   └── history/
│   │   │       ├── route.ts           # GET /api/history → 히스토리 목록
│   │   │       └── [id]/
│   │   │           └── route.ts       # GET /api/history/[id] → 특정 실행
│   │   └── globals.css                # Tailwind + 테마 변수
│   │
│   ├── components/
│   │   ├── layout/
│   │   │   ├── sidebar.tsx            # 사이드바 네비게이션
│   │   │   ├── header.tsx             # 상단 헤더 (브랜치, 마지막 실행)
│   │   │   └── nav-link.tsx           # 네비게이션 링크 아이템
│   │   │
│   │   ├── workflow/
│   │   │   ├── flow-canvas.tsx        # React Flow 래퍼 ('use client')
│   │   │   ├── agent-node.tsx         # 커스텀 노드 — 에이전트
│   │   │   ├── status-edge.tsx        # 커스텀 엣지 — 상태별 스타일
│   │   │   └── flow-utils.ts          # WorkflowConfig → ReactFlow 변환
│   │   │
│   │   ├── dashboard/
│   │   │   ├── summary-card.tsx       # 최근 실행 요약 카드
│   │   │   ├── review-result-card.tsx # 리뷰 결과 표시 카드
│   │   │   ├── feedback-list.tsx      # 리뷰 피드백 목록
│   │   │   ├── token-chart.tsx        # 토큰 사용량 차트 (Recharts)
│   │   │   ├── cost-chart.tsx         # 비용 추이 차트 (Recharts)
│   │   │   └── stat-card.tsx          # 단일 통계 카드 (숫자 + 레이블)
│   │   │
│   │   └── ui/                        # Shadcn UI 컴포넌트
│   │       ├── card.tsx
│   │       ├── badge.tsx
│   │       ├── table.tsx
│   │       ├── tabs.tsx
│   │       └── skeleton.tsx
│   │
│   ├── hooks/
│   │   ├── use-latest-state.ts        # SWR/TanStack Query로 latest.json fetch
│   │   ├── use-history.ts             # 히스토리 목록 fetch
│   │   └── use-history-entry.ts       # 특정 히스토리 항목 fetch
│   │
│   ├── lib/
│   │   ├── api.ts                     # fetch 유틸리티
│   │   ├── format.ts                  # 날짜, 숫자 포매터
│   │   └── constants.ts               # 에이전트별 색상, 아이콘 매핑
│   │
│   └── types/
│       └── index.ts                   # UI 전용 타입 (Props, ChartData 등)
│
├── public/
│   └── favicon.ico
│
├── next.config.ts
├── postcss.config.mjs
├── tailwind.config.ts                 # (Tailwind v4는 CSS-first이지만 확장 가능)
├── package.json
└── tsconfig.json
```

### 5.2 의존성 추가

```json
{
  "dependencies": {
    "@bluecode/core": "workspace:*",
    "next": "^15.2.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "@xyflow/react": "^12.0.0",
    "recharts": "^2.15.0",
    "@radix-ui/react-slot": "^1.1.0",
    "class-variance-authority": "^0.7.0",
    "clsx": "^2.1.0",
    "tailwind-merge": "^2.6.0",
    "lucide-react": "^0.460.0"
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

---

## 6. API Routes

### 6.1 `GET /api/state`

> 최신 실행 스냅샷 반환

```typescript
// src/app/api/state/route.ts

import { NextResponse } from 'next/server';
import { readLatestState } from '@bluecode/core';

export async function GET(): Promise<NextResponse> {
  const stateDir = process.env.BLUECODE_STATE_DIR;

  if (!stateDir) {
    return NextResponse.json(
      { error: 'BLUECODE_STATE_DIR not configured' },
      { status: 500 },
    );
  }

  const snapshot = readLatestState(stateDir);

  if (!snapshot) {
    return NextResponse.json(
      { error: 'No execution data found. Run "bluecode push" first.' },
      { status: 404 },
    );
  }

  return NextResponse.json(snapshot);
}
```

**응답 스키마:** `ExecutionSnapshot` (200) 또는 `{ error: string }` (404/500)

### 6.2 `GET /api/history`

> 실행 히스토리 목록 반환

```typescript
// src/app/api/history/route.ts

import { NextResponse } from 'next/server';
import { listHistory } from '@bluecode/core';

export async function GET(): Promise<NextResponse> {
  const stateDir = process.env.BLUECODE_STATE_DIR;

  if (!stateDir) {
    return NextResponse.json({ error: 'BLUECODE_STATE_DIR not configured' }, { status: 500 });
  }

  const entries = listHistory(stateDir);
  return NextResponse.json(entries);
}
```

**응답 스키마:** `HistoryEntry[]` (200)

```json
[
  {
    "id": "exec_abc123",
    "filename": "2026-04-02T09-30-00-000Z.json",
    "status": "completed",
    "reviewApproved": true,
    "filesChanged": 3,
    "totalTokens": 5950,
    "branch": "feature/add-auth",
    "timestamp": 1743580216000
  },
  ...
]
```

### 6.3 `GET /api/history/[id]`

> 특정 실행 결과 상세 반환

```typescript
// src/app/api/history/[id]/route.ts

import { NextResponse } from 'next/server';
import { readHistoryEntry } from '@bluecode/core';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const stateDir = process.env.BLUECODE_STATE_DIR;

  if (!stateDir) {
    return NextResponse.json({ error: 'BLUECODE_STATE_DIR not configured' }, { status: 500 });
  }

  const snapshot = readHistoryEntry(stateDir, `${id}.json`);

  if (!snapshot) {
    return NextResponse.json({ error: 'Entry not found' }, { status: 404 });
  }

  return NextResponse.json(snapshot);
}
```

---

## 7. 페이지별 설계

### 7.1 루트 레이아웃 (`layout.tsx`)

**와이어프레임:**

```
┌─────────────────────────────────────────────────────────────────┐
│ ┌──────────┐ ┌─────────────────────────────────────────────────┐│
│ │           │ │                                                 ││
│ │ BLUECODE  │ │  ┌─── Header ──────────────────────────────┐   ││
│ │           │ │  │ Dashboard          branch: feature/auth  │   ││
│ │ ────────  │ │  │                    Last run: 2m ago      │   ││
│ │           │ │  └──────────────────────────────────────────┘   ││
│ │ 🏠 대시보드│ │                                                 ││
│ │ 🔀 워크플로│ │  ┌─── Content Area ───────────────────────┐   ││
│ │ 📋 히스토리│ │  │                                         │   ││
│ │ 📊 토큰   │ │  │        {children}                       │   ││
│ │           │ │  │                                         │   ││
│ │           │ │  │                                         │   ││
│ │           │ │  │                                         │   ││
│ │           │ │  │                                         │   ││
│ │           │ │  └─────────────────────────────────────────┘   ││
│ └──────────┘ └─────────────────────────────────────────────────┘│
└─────────────────────────────────────────────────────────────────┘
```

**사이드바:**
- 너비: `w-60` (240px)
- 배경: `bg-slate-900` (어두운 사이드바)
- 로고: "BLUECODE" 텍스트 (파란색, `text-blue-500 font-bold text-xl`)
- 네비게이션 항목:
  - 각 항목에 `lucide-react` 아이콘
  - 활성 상태: `bg-blue-600 text-white rounded-lg`
  - 비활성 상태: `text-slate-400 hover:text-white hover:bg-slate-800`

**헤더:**
- 현재 페이지 타이틀
- 우측: 현재 브랜치명 + 마지막 실행 시각 (상대 시간)

### 7.2 대시보드 메인 (`/`)

**와이어프레임:**

```
┌─────────────────────────────────────────────────────────────┐
│  Dashboard                                                   │
│                                                               │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐    │
│  │ ✓ 마지막  │  │ 📄 변경   │  │ 🔤 총 토큰 │  │ 💰 예상   │    │
│  │   리뷰    │  │   파일    │  │           │  │   비용    │    │
│  │           │  │           │  │           │  │           │    │
│  │  Passed   │  │    3개    │  │  5,950    │  │  $0.012   │    │
│  └──────────┘  └──────────┘  └──────────┘  └──────────┘    │
│                                                               │
│  ┌─────────────────────────────┐  ┌─────────────────────┐   │
│  │ 최근 리뷰 결과               │  │ 토큰 사용량 (최근)   │   │
│  │                              │  │                      │   │
│  │  ✓ Approved                  │  │   ┌──────────────┐  │   │
│  │  "코드 품질 양호.             │  │   │  ▌▌▌▌        │  │   │
│  │   네이밍 컨벤션 준수."        │  │   │  ▌▌▌▌ bar   │  │   │
│  │                              │  │   │  ▌▌▌▌ chart  │  │   │
│  │  ⚠ 1 warning                │  │   └──────────────┘  │   │
│  │    src/utils.ts:42           │  │                      │   │
│  │    "변수명 개선 필요"         │  │  diff   rag  review │   │
│  └─────────────────────────────┘  └─────────────────────┘   │
│                                                               │
│  ┌──────────────────────────────────────────────────────┐   │
│  │ 최근 실행 히스토리                                     │   │
│  │                                                        │   │
│  │  시각           브랜치          상태     파일   토큰    │   │
│  │  ─────────────────────────────────────────────────    │   │
│  │  2분 전         feature/auth    ✓ Pass   3      5.9k  │   │
│  │  1시간 전       fix/typo        ✓ Pass   1      2.1k  │   │
│  │  어제           feature/db      ✗ Fail   7     12.3k  │   │
│  └──────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘
```

**컴포넌트 분해:**

| 컴포넌트 | 데이터 소스 | 설명 |
|----------|-------------|------|
| `StatCard` x4 | `GET /api/state` | 리뷰 상태, 변경 파일 수, 총 토큰, 비용 |
| `ReviewResultCard` | `GET /api/state` → `reviewResult` | approved/rejected 표시 + 피드백 요약 |
| `TokenChart` (mini) | `GET /api/state` → `tokenUsage.byAgent` | 에이전트별 토큰 바 차트 (Recharts BarChart) |
| `HistoryTable` (최근 5건) | `GET /api/history` | 최근 실행 목록 (시각, 브랜치, 상태, 파일 수, 토큰) |

**데이터 페칭:**
- `use-latest-state.ts` 훅: `fetch('/api/state')`, 폴링 주기 5초
- `use-history.ts` 훅: `fetch('/api/history')`, 폴링 주기 10초

### 7.3 워크플로우 시각화 (`/workflow`)

**와이어프레임:**

```
┌──────────────────────────────────────────────────────────────┐
│  Workflow Visualization                                       │
│                                                                │
│  ┌──────────────────────────────────────────────────────────┐ │
│  │                                                          │ │
│  │   ┌──────────────┐         ┌──────────────┐             │ │
│  │   │ diff-analyzer │────────→│ rag-retriever│             │ │
│  │   │   ✓ 5.2s      │──┐     │   ✓ 1.1s     │             │ │
│  │   │   450 tokens   │  │     │   0 tokens   │             │ │
│  │   └──────────────┘  │     └──────┬───────┘             │ │
│  │                       │            │                      │ │
│  │                       │     ┌──────▼───────┐             │ │
│  │                       └────→│ code-reviewer │             │ │
│  │                             │   ✓ 9.1s      │             │ │
│  │                             │   800 tokens   │             │ │
│  │                             └──────┬───────┘             │ │
│  │                                    │                      │ │
│  │                             ┌──────▼───────┐             │ │
│  │                             │  pr-writer    │             │ │
│  │                             │  ⊘ skipped    │             │ │
│  │                             │  (condition)  │             │ │
│  │                             └──────────────┘             │ │
│  │                                                          │ │
│  └──────────────────────────────────────────────────────────┘ │
│                                                                │
│  ┌─── 선택된 노드 상세 ────────────────────────────────────┐ │
│  │  Agent: code-reviewer                                    │ │
│  │  Status: ✓ completed (9.1s)                              │ │
│  │  Input: diff-summary + relevant-rules                    │ │
│  │  Output: ReviewResult { approved: true }                 │ │
│  │  Tokens: 3,500 in / 800 out ($0.0087)                   │ │
│  └──────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────┘
```

**React Flow 구현:**

```typescript
// src/components/workflow/flow-utils.ts

/**
 * WorkflowConfig + ExecutionSnapshot → React Flow 노드/엣지 변환
 *
 * @param workflow - 워크플로우 정의 (nodes, edges)
 * @param snapshot - 실행 결과 (상태, 토큰 등) — 없으면 정적 시각화
 * @returns { nodes: Node[], edges: Edge[] }
 */
export function workflowToReactFlow(
  workflow: WorkflowConfig,
  snapshot?: ExecutionSnapshot,
): { nodes: Node[]; edges: Edge[] };
```

**노드 배치 알고리즘:**
1. 워크플로우의 topologicalSort 결과(레이어)를 사용
2. 같은 레이어의 노드는 Y축으로 나열
3. X축은 레이어 인덱스 × 250px (노드 간격)
4. Y축은 레이어 내 인덱스 × 120px

**커스텀 노드 (`agent-node.tsx`):**

```
┌─ AgentNode ──────────────────────┐
│  🤖  diff-analyzer               │  ← 에이전트 ID
│  ──────────────────────────────  │
│  Status: ✓ completed (5.2s)      │  ← 상태 + 실행 시간
│  Tokens: 1,200 in / 450 out     │  ← 토큰 요약
│  Cost: $0.003                    │  ← 추정 비용
└──────────────────────────────────┘
```

**노드 상태별 스타일:**

| 상태 | 보더 색상 | 배경 | 아이콘 |
|------|-----------|------|--------|
| completed | `border-green-500` | `bg-green-50` | `✓` (CheckCircle) |
| failed | `border-red-500` | `bg-red-50` | `✗` (XCircle) |
| skipped | `border-slate-300` | `bg-slate-50` | `⊘` (MinusCircle) |
| running | `border-blue-500 animate-pulse` | `bg-blue-50` | `⟳` (Loader) |
| pending | `border-slate-200` | `bg-white` | `○` (Circle) |

**엣지 상태별 스타일:**

| 상태 | 색상 | 스타일 |
|------|------|--------|
| 데이터 전달 완료 | `stroke-green-500` | solid, animated |
| 조건부 (미충족) | `stroke-slate-300` | dashed |
| 대기 중 | `stroke-slate-200` | dotted |

**노드 클릭 시:**
- 하단에 상세 패널 표시 (에이전트 정보, 입력/출력 요약, 토큰 상세)
- 출력이 JSON인 경우 접히는 JSON 뷰어로 표시

### 7.4 히스토리 (`/history`)

**와이어프레임:**

```
┌──────────────────────────────────────────────────────────────┐
│  Review History                                               │
│                                                                │
│  ┌─── 필터 ──────────────────────────────────────────────┐  │
│  │  상태: [All ▼]   브랜치: [All ▼]   기간: [최근 7일 ▼] │  │
│  └───────────────────────────────────────────────────────┘  │
│                                                                │
│  ┌──────────────────────────────────────────────────────────┐ │
│  │                                                          │ │
│  │  시각            브랜치          상태     파일  토큰   비용│ │
│  │  ────────────────────────────────────────────────────── │ │
│  │  04/02 09:30    feature/auth    ✓ Pass    3   5.9k  $0.01│ │
│  │  04/02 08:15    fix/typo        ✓ Pass    1   2.1k  $0.00│ │
│  │  04/01 17:42    feature/db      ✗ Fail    7  12.3k  $0.03│ │
│  │  04/01 15:30    feature/db      ✗ Fail    5   8.7k  $0.02│ │
│  │  04/01 11:00    main            ✓ Pass    2   4.2k  $0.01│ │
│  │  03/31 16:20    feature/api     ✓ Pass    4   6.1k  $0.01│ │
│  │                                                          │ │
│  │  ← 1  2  3  →                                           │ │
│  └──────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────┘
```

**기능:**
- 테이블 열: 시각, 브랜치, 상태 (Badge), 변경 파일 수, 토큰 수, 비용
- 행 클릭 → `/history/[id]`로 이동 (상세 페이지)
- 필터: 상태 (All/Pass/Fail), 브랜치, 기간
- 페이지네이션: 한 페이지 20건
- 상태 Badge:
  - Pass → `bg-green-100 text-green-700`
  - Fail → `bg-red-100 text-red-700`

### 7.5 히스토리 상세 (`/history/[id]`)

**와이어프레임:**

```
┌──────────────────────────────────────────────────────────────┐
│  ← 뒤로   실행 상세 — 2026-04-02 09:30                      │
│                                                                │
│  ┌───────────────────────────┐  ┌───────────────────────┐    │
│  │ 상태: ✓ Passed            │  │ 브랜치: feature/auth   │    │
│  │ 소요: 16.2s               │  │ 파일: 3개 변경         │    │
│  │ 토큰: 5,950               │  │ 비용: $0.012           │    │
│  └───────────────────────────┘  └───────────────────────┘    │
│                                                                │
│  ┌─── Tabs ──────────────────────────────────────────────┐  │
│  │  [리뷰 결과]  [워크플로우]  [토큰 상세]                 │  │
│  │                                                        │  │
│  │  ┌─ 리뷰 결과 ──────────────────────────────────────┐ │  │
│  │  │  ✓ Approved                                       │ │  │
│  │  │  "코드 품질 양호. 네이밍 컨벤션 준수."              │ │  │
│  │  │                                                    │ │  │
│  │  │  ⚠ Warning — src/utils.ts:42                      │ │  │
│  │  │    "변수명이 너무 짧습니다 (x → itemCount)"        │ │  │
│  │  │    💡 제안: const itemCount = items.length;        │ │  │
│  │  └────────────────────────────────────────────────────┘ │  │
│  └────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────┘
```

### 7.6 토큰 대시보드 (`/tokens`)

**와이어프레임:**

```
┌──────────────────────────────────────────────────────────────┐
│  Token Usage                                                  │
│                                                                │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐    │
│  │ 총 토큰   │  │ 평균 토큰 │  │ 총 비용   │  │ 평균 비용 │    │
│  │  45.2k   │  │   5.9k   │  │  $0.093  │  │  $0.012  │    │
│  │ (8 실행)  │  │ (per run)│  │          │  │ (per run)│    │
│  └──────────┘  └──────────┘  └──────────┘  └──────────┘    │
│                                                                │
│  ┌──────────────────────────────────────────────────────┐   │
│  │  토큰 사용량 추이 (Line Chart)                        │   │
│  │                                                        │   │
│  │  12k ┤                                                 │   │
│  │      │         ╭──╮                                    │   │
│  │   8k ┤         │  │                                    │   │
│  │      │    ╭──╮ │  │                                    │   │
│  │   4k ┤╭──╮│  ╰─╯  ╰──╮╭──╮                            │   │
│  │      ╰╯  ╰╯          ╰╯  ╰─                           │   │
│  │   0k ┼───┴───┴───┴───┴───┴───                         │   │
│  │      3/29 3/30 3/31 4/01 4/02                          │   │
│  │                                                        │   │
│  │   —— Input tokens  —— Output tokens                   │   │
│  └──────────────────────────────────────────────────────┘   │
│                                                                │
│  ┌──────────────────────────────────────────────────────┐   │
│  │  에이전트별 토큰 분포 (Stacked Bar)                    │   │
│  │                                                        │   │
│  │  diff-analyzer  ████░░░░░░░░░░░░  18%                 │   │
│  │  rag-retriever  ░░░░░░░░░░░░░░░░   0%                 │   │
│  │  code-reviewer  ████████████░░░░  72%                 │   │
│  │  pr-writer      ██░░░░░░░░░░░░░░  10%                 │   │
│  │                                                        │   │
│  │  ■ input  ■ output                                    │   │
│  └──────────────────────────────────────────────────────┘   │
│                                                                │
│  ┌──────────────────────────────────────────────────────┐   │
│  │  비용 추이 (Area Chart)                                │   │
│  │                                                        │   │
│  │  $0.04 ┤                                               │   │
│  │        │         ╱╲                                    │   │
│  │  $0.02 ┤   ╱╲╱╲╱  ╲╱╲╱╲                               │   │
│  │        ╱╲╱          ╲╱                                 │   │
│  │  $0.00 ┼───┴───┴───┴───┴───                           │   │
│  │        3/29 3/30 3/31 4/01 4/02                        │   │
│  └──────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────┘
```

**차트 구현 (Recharts):**

| 차트 | Recharts 컴포넌트 | 데이터 소스 |
|------|-------------------|-------------|
| 토큰 추이 | `LineChart` + `Line` x2 | `GET /api/history` → 전체 히스토리 |
| 에이전트별 분포 | `BarChart` (horizontal) + `Bar` x2 | `GET /api/state` → `tokenUsage.byAgent` |
| 비용 추이 | `AreaChart` + `Area` | `GET /api/history` → 비용 계산 |

**차트 색상:**
- Input tokens: `#3b82f6` (blue-500)
- Output tokens: `#93c5fd` (blue-300)
- Area fill: `#eff6ff` (blue-50)
- Grid: `#e2e8f0` (slate-200)

---

## 8. 컴포넌트 설계

### 8.1 `StatCard`

```typescript
interface StatCardProps {
  label: string;
  value: string | number;
  subtitle?: string;
  icon: LucideIcon;
  trend?: {
    direction: 'up' | 'down' | 'neutral';
    value: string;
  };
}
```

**스타일:**
- 카드: `bg-white rounded-xl shadow-sm border border-slate-200 p-6`
- 아이콘: `bg-blue-50 text-blue-500 p-2 rounded-lg`
- 값: `text-2xl font-bold text-slate-900`
- 레이블: `text-sm text-slate-500`

### 8.2 `ReviewResultCard`

```typescript
interface ReviewResultCardProps {
  result: ReviewResult;
}
```

**Approved 스타일:**
- 헤더 배경: `bg-green-50`
- 아이콘: `CheckCircle` (green-500)
- 보더: `border-l-4 border-green-500`

**Rejected 스타일:**
- 헤더 배경: `bg-red-50`
- 아이콘: `XCircle` (red-500)
- 보더: `border-l-4 border-red-500`

### 8.3 `FeedbackList`

```typescript
interface FeedbackListProps {
  feedbacks: ReviewFeedback[];
}
```

**Severity 별 스타일:**

| Severity | 아이콘 | 배경 | 텍스트 |
|----------|--------|------|--------|
| error | `AlertCircle` | `bg-red-50` | `text-red-700` |
| warning | `AlertTriangle` | `bg-amber-50` | `text-amber-700` |
| info | `Info` | `bg-blue-50` | `text-blue-700` |

### 8.4 `AgentNode` (React Flow 커스텀 노드)

```typescript
interface AgentNodeData {
  agentId: string;
  status: 'completed' | 'failed' | 'skipped' | 'running' | 'pending';
  duration?: number;       // ms
  inputTokens?: number;
  outputTokens?: number;
  cost?: number;           // USD
}
```

**크기:** 240px × 120px
**노드 내부 구성:**
1. 상단: 에이전트 아이콘 + ID (bold)
2. 중간: 상태 Badge
3. 하단: 토큰 수 + 비용 (dim text)

### 8.5 `TokenChart`

```typescript
interface TokenChartProps {
  data: Array<{
    date: string;
    inputTokens: number;
    outputTokens: number;
    cost: number;
  }>;
  height?: number;
}
```

---

## 9. Hooks 설계

### 9.1 `use-latest-state.ts`

```typescript
import useSWR from 'swr';
import type { ExecutionSnapshot } from '@bluecode/core';

interface UseLatestStateReturn {
  data: ExecutionSnapshot | undefined;
  isLoading: boolean;
  error: Error | undefined;
  mutate: () => void;
}

/**
 * latest.json 폴링.
 * - refreshInterval: 5000ms (5초)
 * - revalidateOnFocus: true
 * - fallback: Skeleton UI 표시
 */
export function useLatestState(): UseLatestStateReturn;
```

### 9.2 `use-history.ts`

```typescript
import useSWR from 'swr';
import type { HistoryEntry } from '@bluecode/core';

interface UseHistoryOptions {
  status?: 'completed' | 'failed';
  limit?: number;
}

interface UseHistoryReturn {
  data: HistoryEntry[] | undefined;
  isLoading: boolean;
  error: Error | undefined;
}

/**
 * 히스토리 목록 fetch.
 * - refreshInterval: 10000ms (10초)
 * - 클라이언트 사이드 필터링 (status, limit)
 */
export function useHistory(options?: UseHistoryOptions): UseHistoryReturn;
```

### 9.3 `use-history-entry.ts`

```typescript
import useSWR from 'swr';
import type { ExecutionSnapshot } from '@bluecode/core';

/**
 * 특정 실행 결과 fetch.
 * - id가 null이면 fetch하지 않음 (conditional SWR)
 */
export function useHistoryEntry(id: string | null): {
  data: ExecutionSnapshot | undefined;
  isLoading: boolean;
  error: Error | undefined;
};
```

---

## 10. 유틸리티

### 10.1 `lib/constants.ts`

```typescript
/** 에이전트별 표시 정보 */
export const AGENT_META: Record<string, {
  label: string;
  icon: string;
  color: string;       // Tailwind color class prefix (e.g., 'blue')
  description: string;
}> = {
  'diff-analyzer': {
    label: 'Diff Analyzer',
    icon: 'GitCompare',
    color: 'sky',
    description: '변경 코드를 파일별로 분석·요약',
  },
  'rag-retriever': {
    label: 'RAG Retriever',
    icon: 'Search',
    color: 'violet',
    description: '팀 규칙·컨벤션 검색',
  },
  'code-reviewer': {
    label: 'Code Reviewer',
    icon: 'Shield',
    color: 'blue',
    description: '코드 품질·컨벤션 준수 검사',
  },
  'pr-writer': {
    label: 'PR Writer',
    icon: 'PenLine',
    color: 'emerald',
    description: 'PR 제목·본문 자동 생성',
  },
};
```

### 10.2 `lib/format.ts`

```typescript
/** epoch ms → "2분 전", "1시간 전" 등 상대 시간 */
export function formatRelativeTime(timestamp: number): string;

/** epoch ms → "04/02 09:30" 형태 */
export function formatDateTime(timestamp: number): string;

/** 1234 → "1,234" */
export function formatNumber(n: number): string;

/** 0.0123 → "$0.01" */
export function formatCost(usd: number): string;

/** milliseconds → "5.2s" 또는 "1m 23s" */
export function formatDuration(ms: number): string;
```

---

## 11. `bluecode push` 연동 — 상태 저장

`packages/cli/src/commands/push.ts`에 Coordinator 실행 후 상태 저장 단계 추가:

```
기존 push 흐름:
  ... → Coordinator.run() → 결과 출력 → exit

변경 후:
  ... → Coordinator.run()
      → buildSnapshot(workflowRun, tokenUsage, gitInfo)
      → saveExecutionState(snapshot, stateDir)
      → 결과 출력 → exit
```

**코드 위치:**

```typescript
// push.ts 핸들러 내 — 결과 출력 직전

const snapshot = buildSnapshot({
  workflowRun,
  tokenUsage: aggregatedTokenUsage,
  gitInfo: {
    branch: currentBranch,
    filesChanged: parsedDiff.length,
    headCommit: headHash,
  },
});

const stateDir = join(cwd, '.bluecode', '.state');
saveExecutionState(snapshot, stateDir);
```

---

## 12. Next.js 설정

### 12.1 `next.config.ts`

```typescript
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@bluecode/core'],
  /** 포트는 CLI에서 --port 플래그로 제어 */
  env: {
    BLUECODE_STATE_DIR: process.env.BLUECODE_STATE_DIR || '',
    BLUECODE_CWD: process.env.BLUECODE_CWD || '',
  },
};

export default nextConfig;
```

### 12.2 `package.json` 업데이트

```json
{
  "scripts": {
    "dev": "next dev --port 3100",
    "build": "next build",
    "start": "next start --port 3100"
  },
  "dependencies": {
    "@bluecode/core": "workspace:*",
    "next": "^15.2.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "@xyflow/react": "^12.0.0",
    "recharts": "^2.15.0",
    "swr": "^2.3.0",
    "@radix-ui/react-slot": "^1.1.0",
    "class-variance-authority": "^0.7.0",
    "clsx": "^2.1.0",
    "tailwind-merge": "^2.6.0",
    "lucide-react": "^0.460.0"
  }
}
```

---

## 13. 에러 케이스

### 13.1 대시보드 에러 처리

| 상황 | UI 처리 |
|------|---------|
| `latest.json` 미존재 | 빈 상태 화면 "No data yet. Run `bluecode push` to get started." |
| `history/` 빈 폴더 | "No history available." 텍스트 + 빈 테이블 |
| API 응답 실패 (500) | Toast 알림 + 재시도 버튼 |
| JSON 파싱 오류 | "Corrupted data" 경고 + 해당 항목 건너뛰기 |
| `BLUECODE_STATE_DIR` 미설정 | API에서 500 → UI에서 "Dashboard not configured" 안내 |

### 13.2 CLI 에러 처리 (`bluecode ui`)

| 상황 | 처리 |
|------|------|
| `.bluecode/` 미존재 | "Run 'bluecode init' first" + exit 1 |
| 포트 충돌 | "Port {port} already in use. Use --port to specify another." + exit 1 |
| Next.js 미설치 | "Run 'pnpm install' in project root first." + exit 1 |

---

## 14. 구현 순서

| 단계 | 파일 | 설명 | 의존성 |
|------|------|------|--------|
| 1 | `core/src/state/types.ts` | ExecutionSnapshot 스키마 정의 | - |
| 2 | `core/src/state/writer.ts` | saveExecutionState 구현 | 1 |
| 3 | `core/src/state/reader.ts` | readLatestState, listHistory 구현 | 1 |
| 4 | `core/src/index.ts` | state 모듈 export 추가 | 1-3 |
| 5 | `ui/src/app/globals.css` | 테마 변수 설정 | - |
| 6 | `ui/src/components/ui/*` | Shadcn 기본 컴포넌트 설치 | 5 |
| 7 | `ui/src/components/layout/*` | 사이드바, 헤더 | 6 |
| 8 | `ui/src/app/layout.tsx` | 루트 레이아웃 리팩토링 | 7 |
| 9 | `ui/src/app/api/**` | API 라우트 (state, history) | 3 |
| 10 | `ui/src/hooks/*` | SWR 훅 | 9 |
| 11 | `ui/src/components/dashboard/*` | StatCard, ReviewResultCard 등 | 10 |
| 12 | `ui/src/app/page.tsx` | 대시보드 메인 페이지 | 11 |
| 13 | `ui/src/components/workflow/*` | React Flow 커스텀 노드/엣지 | 10 |
| 14 | `ui/src/app/workflow/page.tsx` | 워크플로우 시각화 페이지 | 13 |
| 15 | `ui/src/app/history/page.tsx` | 히스토리 목록 페이지 | 10 |
| 16 | `ui/src/app/history/[id]/page.tsx` | 히스토리 상세 페이지 | 10 |
| 17 | `ui/src/app/tokens/page.tsx` | 토큰 대시보드 페이지 | 10, 11 |
| 18 | `cli/src/commands/push.ts` | saveExecutionState 연동 | 2 |
| 19 | `cli/src/commands/ui.ts` | bluecode ui 명령어 | - |
| 20 | `cli/src/index.ts` | ui 명령어 등록 | 19 |

---

## 15. 향후 확장

- **다크모드**: Tailwind v4 `@media (prefers-color-scheme: dark)` + CSS 변수 토글
- **실시간 모니터링**: `bluecode push` 실행 중 WebSocket으로 진행 상태 스트리밍
- **비교 뷰**: 두 실행 결과를 나란히 비교하는 diff 뷰
- **설정 페이지**: `.bluecode/config.json`을 UI에서 편집
- **팀 대시보드**: 여러 프로젝트의 리뷰 통계를 한 화면에 집계
