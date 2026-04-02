import { nanoid } from 'nanoid';
import type { Task, TaskStatus, SwarmMessage } from './types.js';
import { isTerminalTaskStatus } from './types.js';
import type { AgentHandler } from '../agents/types.js';
import type { Mailbox } from './mailbox.js';

export interface RunAgentOptions {
  workflowRunId?: string;
  /** 실행 타임아웃 (ms). 미설정 시 타임아웃 없음 */
  timeoutMs?: number;
  /** 완료/실패 시 Mailbox에 task_result를 보낼 대상 */
  notifyTo?: string;
  /** correlationId (요청-응답 쌍 추적) */
  correlationId?: string;
}

class TimeoutError extends Error {
  constructor(ms: number) {
    super(`Timeout after ${ms}ms`);
    this.name = 'TimeoutError';
  }
}

function timeoutPromise(ms: number, abortController: AbortController): Promise<never> {
  return new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(ms)), ms);
    // abort 시 타이머 정리 — 불필요한 타이머가 남지 않도록
    abortController.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  });
}

export class TaskRunner {
  private readonly tasks = new Map<string, Task>();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly mailbox?: Mailbox;

  constructor(mailbox?: Mailbox) {
    this.mailbox = mailbox;
  }

  create(agentId: string, description: string, input: unknown, workflowRunId?: string): Task {
    const now = Date.now();
    const task: Task = {
      id: nanoid(),
      agentId,
      workflowRunId,
      status: 'pending',
      description,
      input,
      dependsOn: [],
      createdAt: now,
    };
    this.tasks.set(task.id, task);
    return task;
  }

  /** 상태 전환 — 터미널 상태에서의 전환을 가드 */
  transition(
    id: string,
    status: TaskStatus,
    patch?: Partial<Pick<Task, 'output' | 'error' | 'tokenUsage'>>,
  ): Task {
    const task = this.tasks.get(id);
    if (!task) throw new Error(`Task not found: ${id}`);
    if (isTerminalTaskStatus(task.status)) {
      throw new Error(`Cannot transition from terminal status '${task.status}': ${id}`);
    }

    const now = Date.now();
    const updated: Task = {
      ...task,
      ...patch,
      status,
      startedAt: status === 'running' ? (task.startedAt ?? now) : task.startedAt,
      completedAt: isTerminalTaskStatus(status) ? now : task.completedAt,
    };
    this.tasks.set(id, updated);
    return updated;
  }

  get(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  getAll(): ReadonlyMap<string, Task> {
    return this.tasks;
  }

  /**
   * 에이전트 실행 + 상태 전환 + Mailbox 알림 + 타임아웃을 통합한 단일 진입점.
   * 한 에이전트의 실패가 전체 시스템에 전파되지 않음 (에러 격리).
   */
  async runAgent(
    handler: AgentHandler,
    input: unknown,
    options: RunAgentOptions = {},
  ): Promise<Task> {
    // 1. Task 생성 + AbortController 준비
    const task = this.create(
      handler.definition.agentId,
      handler.definition.description,
      input,
      options.workflowRunId,
    );
    const abortController = new AbortController();
    this.abortControllers.set(task.id, abortController);
    this.transition(task.id, 'running');

    // 2. 실행 — 타임아웃과 race
    const agentPromise = handler.execute(input, {
      workflowRunId: options.workflowRunId,
      signal: abortController.signal,
      previousResults: undefined,
    });

    let finalTask: Task;
    try {
      const result =
        options.timeoutMs !== undefined
          ? await Promise.race([agentPromise, timeoutPromise(options.timeoutMs, abortController)])
          : await agentPromise;

      // 3. 결과 처리
      if (result.status === 'failed') {
        finalTask = this.transition(task.id, 'failed', {
          output: result.output,
          error: result.error,
          tokenUsage: result.tokenUsage,
        });
      } else {
        finalTask = this.transition(task.id, 'completed', {
          output: result.output,
          tokenUsage: result.tokenUsage,
        });
      }
    } catch (err) {
      // 외부에서 kill 되었거나 이미 터미널 상태인 경우, 상태를 덮어쓰지 않음
      if (isTerminalTaskStatus(this.tasks.get(task.id)?.status ?? 'pending')) {
        finalTask = this.tasks.get(task.id)!;
      } else if (err instanceof TimeoutError) {
        abortController.abort();
        finalTask = this.transition(task.id, 'failed', { error: err.message });
      } else if (err instanceof Error && err.name === 'AbortError') {
        finalTask = this.transition(task.id, 'killed', { error: err.message });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        finalTask = this.transition(task.id, 'failed', { error: message });
      }
    }

    // 4. Mailbox 알림
    this.postTaskResult(finalTask, options);

    // 5. cleanup
    this.abortControllers.delete(task.id);

    return finalTask;
  }

  /** 외부 강제 종료 — running|pending → killed + AbortController.abort() */
  kill(taskId: string): Task {
    const abortController = this.abortControllers.get(taskId);
    if (abortController !== undefined) {
      abortController.abort();
    }
    const task = this.transition(taskId, 'killed');
    this.abortControllers.delete(taskId);
    return task;
  }

  /** 완료/실패 시 Mailbox에 task_result 메시지 전송 */
  private postTaskResult(task: Task, options: RunAgentOptions): void {
    if (this.mailbox === undefined) return;
    if (options.notifyTo === undefined) return;

    const message: SwarmMessage = {
      id: nanoid(),
      from: task.agentId,
      to: options.notifyTo,
      type: 'task_result',
      payload: {
        taskId: task.id,
        status: task.status,
        output: task.output,
        error: task.error,
        tokenUsage: task.tokenUsage,
      },
      correlationId: options.correlationId,
      timestamp: Date.now(),
    };

    try {
      this.mailbox.send(message);
    } catch (err) {
      // Task 상태는 이미 terminal — Mailbox 실패가 Task 결과에 영향을 주지 않음
      console.error(`TaskRunner: Mailbox.send() failed for task ${task.id}:`, err);
    }
  }
}
