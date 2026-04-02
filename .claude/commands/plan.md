---
description: Create a structured execution plan before implementing complex features
---

Before writing any code, create an execution plan:

1. Ask me to describe the feature or task in detail. Use the AskUserQuestion tool to interview me about requirements, constraints, and edge cases.

2. Write the plan as a markdown file in `docs/plans/active/<feature-name>.md` with this structure:

   ```
   # Plan: <Feature Name>
   Status: 🟡 In Progress
   Created: <date>

   ## Goal
   <1-2 sentence description>

   ## Requirements
   <bullet list from interview>

   ## Architecture Impact
   <which layers are affected, any new packages needed>

   ## Implementation Steps
   <numbered, ordered steps — each should be a single PR-sized unit>

   ## Test Strategy
   <what tests are needed>

   ## Open Questions
   <anything unresolved>

   ## Decision Log
   <decisions made during implementation, with reasoning>
   ```

3. Review the plan with me before starting implementation.

4. As implementation progresses, update the Decision Log section with any changes from the original plan.

# plan 명령 실행 시 추가 지시

현재 BlueCode 개발 Phase를 확인하고, 해당 Phase의 범위 안에서만 계획을 세울 것.

- Phase 1: CLI + 스캐폴딩
- Phase 2: Swarm 엔진
- Phase 3: RAG
- Phase 4: Agentic Review
- Phase 5: 웹 UI
- Phase 6: 배포

계획 수립 전 반드시 읽을 문서:

- PRD: docs/PRD.md (또는 이 파일이 있는 위치)
- 해당 Phase 관련 분석 문서: docs/analysis/
