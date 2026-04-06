import { nanoid } from 'nanoid';
import { Mailbox } from './mailbox.js';
import { TaskRunner } from './task-runner.js';
import { isTerminalTaskStatus } from './types.js';
import type { WorkflowConfig, WorkflowNode, Task } from './types.js';
import type { AgentHandler } from '../agents/types.js';

// ─── Workflow State Types ─────────────────────────────────────────────────────

export type WorkflowStatus = 'idle' | 'running' | 'completed' | 'failed';

export interface WorkflowRun {
  id: string;
  config: WorkflowConfig;
  status: WorkflowStatus;
  /** 노드별 실행 결과 — output 키로 인덱싱 */
  results: Record<string, unknown>;
  /** 노드별 Task ID */
  taskIds: Record<string, string>;
  /** 스킵된 노드 ID (조건 미충족) */
  skippedNodes: string[];
  startedAt: number;
  completedAt?: number;
  error?: string;
}

export interface WorkflowSnapshot {
  run: WorkflowRun;
  tasks: Record<string, Task>;
  timestamp: number;
}

// ─── Deps ────────────────────────────────────────────────────────────────────

export interface CoordinatorDeps {
  /** agentId → AgentHandler 매핑 (에이전트 레지스트리) */
  resolveHandler: (agentId: string) => AgentHandler;
  /** 스냅샷 저장 (UI 대시보드용) — 선택적 */
  saveSnapshot?: (snapshot: WorkflowSnapshot) => Promise<void>;
}

export interface CoordinatorRunOptions {
  /** 워크플로우 시작 전 results에 주입할 외부 입력 */
  initialResults?: Record<string, unknown>;
}

// ─── Custom Error ─────────────────────────────────────────────────────────────

class WorkflowNodeError extends Error {
  constructor(nodeId: string, detail: string | undefined) {
    super(`Node '${nodeId}' failed: ${detail ?? 'unknown error'}`);
    this.name = 'WorkflowNodeError';
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Kahn's Algorithm — dependsOn 기반으로 노드를 레이어로 분리.
 * 같은 레이어 = 의존성 없음 = Promise.all 병렬 실행 가능.
 */
function topologicalSort(nodes: WorkflowNode[]): WorkflowNode[][] {
  const adjacency = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();
  const nodeById = new Map<string, WorkflowNode>();

  for (const node of nodes) {
    nodeById.set(node.id, node);
    adjacency.set(node.id, new Set());
    inDegree.set(node.id, node.dependsOn.length);
  }

  for (const node of nodes) {
    for (const dep of node.dependsOn) {
      const dependents = adjacency.get(dep);
      if (dependents !== undefined) {
        dependents.add(node.id);
      }
    }
  }

  let queue: WorkflowNode[] = nodes.filter((n) => inDegree.get(n.id) === 0);
  const layers: WorkflowNode[][] = [];

  while (queue.length > 0) {
    const currentLayer = [...queue];
    layers.push(currentLayer);
    const nextQueue: WorkflowNode[] = [];

    for (const node of currentLayer) {
      const dependents = adjacency.get(node.id) ?? new Set<string>();
      for (const dependentId of dependents) {
        const current = inDegree.get(dependentId) ?? 0;
        const updated = current - 1;
        inDegree.set(dependentId, updated);
        if (updated === 0) {
          const dependent = nodeById.get(dependentId);
          if (dependent !== undefined) {
            nextQueue.push(dependent);
          }
        }
      }
    }

    queue = nextQueue;
  }

  if (layers.flat().length !== nodes.length) {
    throw new Error('Circular dependency detected in workflow');
  }

  return layers;
}

/** dot-path로 중첩 객체 탐색: "review-result.passed" → obj["review-result"]["passed"] */
function resolveDotPath(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.');
  let current: unknown = obj;
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** 조건부 실행 평가 — 조건 없으면 항상 실행 */
function evaluateCondition(node: WorkflowNode, results: Record<string, unknown>): boolean {
  if (node.condition === undefined) return true;
  const value = resolveDotPath(results, node.condition.field);
  return value === node.condition.equals;
}

/**
 * 노드 입력 해석.
 *
 * - 단일 string source, results에 존재: 값 반환 (string이면 JSON.stringify)
 * - 단일 string source, results에 없음 + known output key: JSON.stringify({ [source]: null })
 * - 단일 string source, results에 없음 + 외부 소스: JSON.stringify(source)
 * - array source: 키-값 객체로 병합 (raw object — 핸들러가 전체 컨텍스트를 받음)
 */
function resolveInput(
  node: WorkflowNode,
  results: Record<string, unknown>,
  knownOutputKeys: Set<string>,
): unknown {
  const { source } = node.input;

  if (typeof source === 'string') {
    if (source in results) {
      const value = results[source];
      // 문자열 값은 `"${value}"` 래핑 — JSON.stringify와 달리 내부 `"` 를 이스케이프하지 않음
      return typeof value === 'string' ? `"${value}"` : value;
    }
    if (knownOutputKeys.has(source)) {
      // 알려진 output 키이지만 미존재 (스킵/미실행 노드) — null을 객체로 래핑
      return JSON.stringify({ [source]: null });
    }
    // 외부 소스 (git-diff, initial_input 등) — 키 이름을 `"..."` 로 래핑
    return `"${source}"`;
  }

  // Array source — 핸들러가 전체 결과 컨텍스트를 받도록 raw 객체로 병합
  const merged: Record<string, unknown> = {};
  for (const key of source) {
    merged[key] = results[key] ?? null;
  }
  return merged;
}

// ─── Coordinator ─────────────────────────────────────────────────────────────

export class Coordinator {
  readonly mailbox: Mailbox;
  readonly taskRunner: TaskRunner;

  private readonly deps?: CoordinatorDeps;
  private currentRun?: WorkflowRun;

  constructor(deps?: CoordinatorDeps) {
    this.deps = deps;
    this.mailbox = new Mailbox();
    this.taskRunner = new TaskRunner(this.mailbox);
  }

  /**
   * 워크플로우 실행 — 위상 정렬 → 레이어별 병렬 실행.
   *
   * 스냅샷 저장 시점:
   * - 노드가 있는 경우: 실행 시작 전 초기 스냅샷 (running, 0 tasks)
   * - 마지막 레이어를 제외한 각 레이어 완료 후
   * - 워크플로우 완료/실패 상태 설정 후 최종 스냅샷
   */
  async run(config: WorkflowConfig, options: CoordinatorRunOptions = {}): Promise<WorkflowRun> {
    const workflowRun: WorkflowRun = {
      id: nanoid(),
      config,
      status: 'running',
      results: { ...(options.initialResults ?? {}) },
      taskIds: {},
      skippedNodes: [],
      startedAt: Date.now(),
    };
    this.currentRun = workflowRun;

    // 위상 정렬 — 순환 의존성 시 try/catch 밖에서 throw (saveSnapshot 호출 없이 전파)
    const layers = topologicalSort(config.nodes);
    const knownOutputKeys = new Set(config.nodes.map((n) => n.output));

    const workflowTimer = setTimeout(() => {
      this.cancel();
    }, config.timeout * 1000);

    try {
      // 노드가 있는 경우에만 초기 스냅샷 저장 (running, 0 tasks)
      if (layers.length > 0) {
        await this.persistSnapshot(workflowRun);
      }

      for (let i = 0; i < layers.length; i++) {
        const layer = layers[i];
        if (layer === undefined) continue;
        const isLastLayer = i === layers.length - 1;

        const executableNodes = layer.filter((node) =>
          evaluateCondition(node, workflowRun.results),
        );
        const skippedInLayer = layer.filter((node) => !executableNodes.includes(node));

        for (const node of skippedInLayer) {
          workflowRun.skippedNodes.push(node.id);
        }

        if (executableNodes.length > 0) {
          const tasks = await Promise.all(
            executableNodes.map((node) => {
              const handler = this.deps?.resolveHandler(node.agent);
              if (handler === undefined) {
                throw new Error(`No handler registered for agent: '${node.agent}'`);
              }
              const input = resolveInput(node, workflowRun.results, knownOutputKeys);

              return this.taskRunner.runAgent(handler, input, {
                workflowRunId: workflowRun.id,
                notifyTo: 'coordinator',
                timeoutMs: config.timeout * 1000,
              });
            }),
          );

          executableNodes.forEach((node, j) => {
            const task = tasks[j];
            if (task === undefined) return;

            workflowRun.taskIds[node.id] = task.id;

            if (task.status === 'completed') {
              workflowRun.results[node.output] = task.output;
            } else {
              if (config.onFailure.action === 'block') {
                throw new WorkflowNodeError(node.id, task.error);
              }
              // 'warn' | 'continue' — 로깅 후 계속, results에 null 기록
              workflowRun.results[node.output] = null;
            }
          });
        }

        // 마지막 레이어는 최종 스냅샷(completed 상태)으로 대체 — 중간 저장 생략
        if (!isLastLayer) {
          await this.persistSnapshot(workflowRun);
        }
      }

      workflowRun.status = 'completed';
      workflowRun.completedAt = Date.now();
      await this.persistSnapshot(workflowRun);
    } catch (err) {
      workflowRun.status = 'failed';
      workflowRun.error = err instanceof Error ? err.message : String(err);
      workflowRun.completedAt = Date.now();
      await this.persistSnapshot(workflowRun);
    } finally {
      clearTimeout(workflowTimer);
    }

    return workflowRun;
  }

  /** 현재 워크플로우 실행 상태 조회 */
  getStatus(): WorkflowRun | undefined {
    return this.currentRun;
  }

  /** 전체 워크플로우 취소 — 진행 중인 모든 Task를 kill */
  cancel(): void {
    const run = this.currentRun;
    if (run === undefined || run.status !== 'running') return;

    for (const taskId of Object.values(run.taskIds)) {
      const task = this.taskRunner.get(taskId);
      if (task !== undefined && !isTerminalTaskStatus(task.status)) {
        try {
          this.taskRunner.kill(taskId);
        } catch {
          // 이미 터미널 상태이면 무시
        }
      }
    }

    run.status = 'failed';
    run.error = 'Workflow cancelled';
    run.completedAt = Date.now();
  }

  /**
   * state.json 스냅샷 저장 — saveSnapshot 미제공 시 no-op.
   * structuredClone으로 WorkflowRun을 복사하여 이후 변경이 저장된 스냅샷에 영향을 주지 않도록 격리.
   */
  private async persistSnapshot(run: WorkflowRun): Promise<void> {
    if (this.deps?.saveSnapshot === undefined) return;

    const tasks: Record<string, Task> = {};
    for (const taskId of Object.values(run.taskIds)) {
      const task = this.taskRunner.get(taskId);
      if (task !== undefined) {
        tasks[taskId] = task;
      }
    }

    const snapshot: WorkflowSnapshot = {
      run: structuredClone(run),
      tasks,
      timestamp: Date.now(),
    };

    try {
      await this.deps.saveSnapshot(snapshot);
    } catch (err) {
      // 스냅샷 실패는 워크플로우 실행에 영향을 주지 않음 — 사이드이펙트 격리
      console.error('Coordinator: saveSnapshot failed:', err);
    }
  }
}
