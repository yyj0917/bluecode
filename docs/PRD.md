---
 
# 1. PRD (Product Requirements Document)
 
## 1.1 프로젝트 정의
 
**BlueCode**는 팀의 코드 품질과 협업을 자동화하는 **로컬 AI 에이전트 오케스트레이터**다.
 
핵심 한 줄: **`bluecode push` 한 번이면, AI 에이전트 팀이 코드를 검사하고 PR을 만들어준다.**
 
## 1.2 문제 정의
 
| 문제 | 현재 | BlueCode |
|------|------|----------|
| 코드 리뷰 병목 | 시니어가 PR 리뷰할 때까지 대기 | AI가 즉시 로컬에서 리뷰 |
| 컨벤션 불일치 | 사람마다 다른 스타일 | `.bluecode/rules/`로 팀 규칙 코드화 |
| PR 작성 귀찮음 | 대충 쓰거나 빼먹음 | AI가 diff 분석해서 자동 작성 |
| 온보딩 비용 | 팀 문서 읽으라고 던져줌 | RAG가 관련 규칙을 자동 주입 |
 
## 1.3 핵심 원칙
 
1. **Zero Infrastructure** — Docker, 클라우드 DB 없음. Node.js 단일 프로세스
2. **Configuration as Code** — 모든 규칙/워크플로우가 `.bluecode/` 안의 텍스트 파일
3. **BYOK (Bring Your Own Key)** — 팀원 각자의 API 키 사용. 중앙 서버 없음
4. **Git-native** — `.bluecode/` 폴더가 git에 커밋됨. `git pull` = 환경 동기화 완료
 
## 1.4 사용자 시나리오
 
```
# 시나리오 1: 팀에 BlueCode 도입
$ npx bluecode init
→ .bluecode/ 폴더 생성, 기본 규칙/워크플로우 템플릿 주입, husky hook 설정
 
# 시나리오 2: 코드 작성 후 push
$ bluecode push
→ [Diff Analyzer] git diff 파싱 + 요약
→ [RAG Retriever] 관련 팀 규칙 검색
→ [Code Reviewer] 규칙 기반 코드 검사
→ 통과 시: [PR Writer] PR 자동 생성 + Discord 알림
→ 실패 시: 터미널에 피드백 출력 + push 차단
 
# 시나리오 3: 워크플로우 모니터링
$ bluecode ui
→ localhost:3000에서 에이전트 워크플로우 시각화
→ 토큰 사용량, 리뷰 히스토리 대시보드
```
 
## 1.5 시스템 아키텍처
 
```
┌─────────────────────────────────────────────────────────┐
│  사용자 터미널 / 웹 UI                                    │
│  ┌───────────┐  ┌───────────┐  ┌───────────┐           │
│  │ bluecode  │  │ bluecode  │  │ bluecode  │           │
│  │   init    │  │   push    │  │    ui     │           │
│  └─────┬─────┘  └─────┬─────┘  └─────┬─────┘           │
├────────┼───────────────┼───────────────┼────────────────┤
│  Core Engine (Node.js 단일 프로세스)                      │
│        │               │               │                │
│        ▼               ▼               ▼                │
│  ┌──────────┐  ┌──────────────┐  ┌──────────┐          │
│  │Scaffolder│  │ Coordinator  │  │  State   │          │
│  │          │  │              │  │  Reader  │          │
│  └──────────┘  └──────┬───────┘  └──────────┘          │
│                       │                                 │
│           ┌───────────┼───────────┐                     │
│           ▼           ▼           ▼                     │
│     ┌──────────┐ ┌──────────┐ ┌──────────┐             │
│     │  Diff    │ │   RAG    │ │  Code    │             │
│     │ Analyzer │ │Retriever │ │ Reviewer │             │
│     └────┬─────┘ └────┬─────┘ └────┬─────┘             │
│          │             │            │                   │
│          └─────────────┼────────────┘                   │
│                        ▼                                │
│                 ┌──────────┐  ┌──────────┐              │
│                 │    PR    │  │  Token   │              │
│                 │  Writer  │  │ Tracker  │              │
│                 └──────────┘  └──────────┘              │
│                                                         │
│  ┌─────────────────────────────────────────────────┐    │
│  │  Mailbox (In-Memory Message Queue)              │    │
│  │  에이전트 간 비동기 메시지 전달                     │    │
│  └─────────────────────────────────────────────────┘    │
│                                                         │
│  ┌──────────────┐  ┌──────────────┐                     │
│  │ Model Adapter│  │ .bluecode/   │                     │
│  │ (Multi-LLM)  │  │ (Config)     │                     │
│  └──────────────┘  └──────────────┘                     │
└─────────────────────────────────────────────────────────┘
```
 
## 1.6 기능 명세
 
### Feature 1: CLI 초기화 (`bluecode init`)
 
```
입력: npx bluecode init
출력: .bluecode/ 폴더 트리 + husky hook 설정
 
생성되는 구조:
.bluecode/
├── BLUECODE.md           # 팀 전역 프롬프트
├── rules/
│   └── typescript.md     # 기본 TS 컨벤션
├── docs/                 # RAG 인덱싱 대상
├── skills/               # 커스텀 도구 (린터 래퍼 등)
├── workflows/
│   └── review-flow.json  # 기본 리뷰 워크플로우
└── config.json           # API 키, 모델 설정 (.gitignore 대상)
 
기술: commander (CLI 파싱), fs-extra (파일 생성)
```
 
### Feature 2: Mailbox Swarm Engine (`@bluecode/core/swarm`)
 
```
역할: 에이전트 간 비동기 메시지 통신 + 태스크 상태 관리
 
핵심 개념:
- In-Memory Queue (파일 I/O 대신 메모리 큐로 시작, 성능 우선)
- Task State Machine: pending → running → completed | failed
- Coordinator: 워크플로우 JSON을 읽고 에이전트 실행 순서 결정
 
메시지 스키마:
interface SwarmMessage {
  id: string
  from: string           // 'diff-analyzer'
  to: string             // 'code-reviewer'
  type: 'task_result' | 'context' | 'feedback'
  payload: unknown
  timestamp: number
}
 
태스크 스키마:
interface Task {
  id: string
  agentId: string
  status: 'pending' | 'running' | 'completed' | 'failed'
  input: unknown
  output?: unknown
  tokenUsage: { input: number; output: number; cost: number }
  startedAt?: number
  completedAt?: number
}
```
 
### Feature 3: 경량 RAG 파이프라인 (`@bluecode/core/rag`)
 
```
역할: .bluecode/docs/, rules/ 파일을 인덱싱하고 관련 규칙 검색
 
동작:
1. init 시 .md 파일들을 청크 단위로 분할
2. fuse.js로 텍스트 기반 퍼지 검색 인덱싱 (Phase 1)
3. Reviewer 실행 전, diff 요약을 쿼리로 관련 규칙 3~5개 검색
4. 검색 결과를 [Team Convention Context]로 시스템 프롬프트에 주입
 
Phase 2 확장: sqlite-vss 또는 임베딩 기반 벡터 검색
```
 
### Feature 4: Agentic Pre-push Reviewer (`bluecode push`)
 
```
역할: git diff 기반 자동 코드 리뷰 + PR 생성
 
에이전트 파이프라인:
1. Diff Analyzer → git diff --cached 파싱, 변경 요약
2. RAG Retriever → 관련 팀 규칙 검색
3. Code Reviewer → diff + 규칙으로 코드 검사
4. (실패 시) → 터미널에 피드백, exit 1 (push 차단)
5. (성공 시) PR Writer → octokit으로 Draft PR 생성
 
모델 선택:
- Diff Analyzer: 빠르고 저렴한 모델 (haiku, flash)
- Code Reviewer: 정확한 모델 (sonnet, gpt-4o)
- PR Writer: 글쓰기 좋은 모델 (sonnet)
- 사용자가 config.json에서 에이전트별 모델 지정 가능
```
 
### Feature 5: 로컬 대시보드 (`bluecode ui`)
 
```
역할: 에이전트 워크플로우 시각화 + 토큰 사용량 대시보드
 
기술: Next.js (App Router), React Flow, Tailwind, Shadcn-UI
 
화면 구성:
1. Workflow View — React Flow로 에이전트 노드 + 메시지 흐름 실시간 표시
2. Review History — 이전 리뷰 결과 목록
3. Token Dashboard — 에이전트별/모델별 토큰 사용량 + 비용
4. Config Editor — .bluecode/ 설정을 GUI로 편집
 
데이터 소스: 로컬 JSON 파일 (state.json) 폴링
```
 
## 1.7 기술 스택
 
| 영역 | 기술 | 이유 |
|------|------|------|
| CLI | commander, fs-extra | 가볍고 표준적 |
| Core Engine | TypeScript, Node.js | 타입 안전성 + 크로스 플랫폼 |
| RAG | fuse.js → sqlite-vss | 의존성 최소화, 점진적 고도화 |
| AI | Vercel AI SDK | 멀티 모델 어댑터 내장 |
| Git | simple-git, octokit | Git 조작 + GitHub API |
| Hook | husky | pre-push hook 표준 |
| UI | Next.js 15, Tailwind v4, React Flow, Shadcn | 익숙한 스택 |
| 테스트 | Vitest | 빠르고 TS 네이티브 |
| 빌드 | tsup | 라이브러리 번들링 |
 
## 1.8 마일스톤
 
| Phase | 범위 | 산출물 |
|-------|------|--------|
| **1** | CLI + 폴더 스캐폴딩 | `bluecode init` 동작 |
| **2** | Swarm 엔진 + Task 상태 머신 | 에이전트 간 메시지 전달 동작 |
| **3** | RAG 파이프라인 | 규칙 검색 + 프롬프트 주입 동작 |
| **4** | Agentic Review | `bluecode push` 전체 파이프라인 동작 |
| **5** | 웹 대시보드 | `bluecode ui` 시각화 동작 |
| **6** | 오픈소스 배포 | npm publish + README + 데모 |
 
## 1.9 모노레포 패키지 구조
 
```
bluecode/
├── packages/
│   ├── cli/                    # @bluecode/cli — CLI 진입점
│   │   ├── src/
│   │   │   ├── commands/
│   │   │   │   ├── init.ts
│   │   │   │   ├── push.ts
│   │   │   │   └── ui.ts
│   │   │   └── index.ts
│   │   └── package.json
│   │
│   ├── core/                   # @bluecode/core — 핵심 엔진
│   │   ├── src/
│   │   │   ├── swarm/
│   │   │   │   ├── types.ts
│   │   │   │   ├── coordinator.ts
│   │   │   │   ├── mailbox.ts
│   │   │   │   ├── taskRunner.ts
│   │   │   │   └── agentRunner.ts
│   │   │   ├── agents/
│   │   │   │   ├── types.ts
│   │   │   │   ├── diffAnalyzer.ts
│   │   │   │   ├── ragRetriever.ts
│   │   │   │   ├── codeReviewer.ts
│   │   │   │   └── prWriter.ts
│   │   │   ├── rag/
│   │   │   │   ├── indexer.ts
│   │   │   │   ├── retriever.ts
│   │   │   │   └── chunker.ts
│   │   │   ├── models/
│   │   │   │   ├── types.ts
│   │   │   │   ├── adapter.ts
│   │   │   │   └── tokenTracker.ts
│   │   │   └── git/
│   │   │       ├── diff.ts
│   │   │       └── pr.ts
│   │   └── package.json
│   │
│   └── ui/                     # @bluecode/ui — 웹 대시보드
│       ├── src/
│       │   └── app/            # Next.js App Router
│       └── package.json
│
├── .claude/                    # Creator Harness (개발용)
│   ├── agents/
│   ├── commands/
│   ├── rules/
│   └── settings.json
│
├── docs/
│   ├── analysis/               # Claude Code 소스 분석 6개 파일
│   └── architecture/
│
├── turbo.json                  # Turborepo 설정
├── pnpm-workspace.yaml
└── package.json
```
 
---
