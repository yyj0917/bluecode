import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { TaskRunner } from '@bluecode/core/swarm/task-runner';
import { Task, TaskStatus, SwarmMessage } from '@bluecode/core/swarm/types';
import { AgentHandler, AgentResult } from '@bluecode/core/agents/types';
import { Mailbox } from '@bluecode/core/swarm/mailbox';
import { TokenUsage } from '@bluecode/core/models/types';

// Mock external dependencies
vi.mock('nanoid', () => ({ nanoid: vi.fn(() => 'mock-task-id') }));

describe('TaskRunner', () => {
  let taskRunner: TaskRunner;
  let mockAgentHandler: AgentHandler;
  let mockMailbox: Mailbox;
  let mockSendMailbox: vi.Mock;

  beforeEach(() => {
    mockSendMailbox = vi.fn();
    mockMailbox = {
      send: mockSendMailbox,
      register: vi.fn(),
      receive: vi.fn(),
      peek: vi.fn(),
      clear: vi.fn(),
      subscribe: vi.fn(),
    };
    taskRunner = new TaskRunner(mockMailbox);

    mockAgentHandler = {
      definition: {
        agentId: 'test-agent',
        name: 'Test Agent',
        description: 'A test agent',
        whenToUse: 'Always',
        modelConfigKey: 'default',
        systemPrompt: 'You are a test agent.',
        source: 'built-in',
      },
      execute: vi.fn(async (input: unknown, context?: AgentContext): Promise<AgentResult> => {
        // Default mock implementation for successful completion
        return {
          status: 'completed',
          output: 'default output',
          tokenUsage: createMockTokenUsage(1, 1),
          durationMs: 1,
        };
      }),
    };

    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const createMockTokenUsage = (input: number, output: number): TokenUsage => ({
    input_tokens: input,
    output_tokens: output,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    web_search_requests: 0,
  });

  it('should create a task with pending status', () => {
    const task = taskRunner.create('test-agent', 'Test description', { some: 'input' }, 'workflow-123');
    expect(task.id).toBe('mock-task-id');
    expect(task.agentId).toBe('test-agent');
    expect(task.status).toBe('pending');
    expect(task.description).toBe('Test description');
    expect(task.input).toEqual({ some: 'input' });
    expect(task.workflowRunId).toBe('workflow-123');
    expect(task.createdAt).toBeDefined();
  });

  it('should transition task status correctly', () => {
    const task = taskRunner.create('test-agent', 'desc', {});
    const runningTask = taskRunner.transition(task.id, 'running');
    expect(runningTask.status).toBe('running');
    expect(runningTask.startedAt).toBeDefined();

    const completedTask = taskRunner.transition(task.id, 'completed', { output: 'done' });
    expect(completedTask.status).toBe('completed');
    expect(completedTask.completedAt).toBeDefined();
    expect(completedTask.output).toBe('done');
  });

  it('should throw error on invalid state transition from terminal status', () => {
    const task = taskRunner.create('test-agent', 'desc', {});
    taskRunner.transition(task.id, 'completed');
    expect(() => taskRunner.transition(task.id, 'running')).toThrow(
      `Cannot transition from terminal status 'completed': ${task.id}`,
    );
  });

  it('should run agent and transition to completed on success', async () => {
    const agentResult: AgentResult = {
      status: 'completed',
      output: 'Agent output',
      tokenUsage: createMockTokenUsage(10, 5),
      durationMs: 100,
    };
    vi.mocked(mockAgentHandler.execute).mockResolvedValue(agentResult);

    const task = await taskRunner.runAgent(mockAgentHandler, { input: 'data' }, { notifyTo: 'coordinator' });

    expect(task.status).toBe('completed');
    expect(task.output).toBe('Agent output');
    expect(task.tokenUsage).toEqual(agentResult.tokenUsage);
    expect(task.startedAt).toBeDefined();
    expect(task.completedAt).toBeDefined();
    expect(mockAgentHandler.execute).toHaveBeenCalledWith({ input: 'data' }, expect.any(Object));
    expect(mockSendMailbox).toHaveBeenCalledTimes(1);
    expect(mockSendMailbox).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'coordinator',
        type: 'task_result',
        payload: expect.objectContaining({ status: 'completed', output: 'Agent output' }),
      }),
    );
  });

  it('should run agent and transition to failed if agentResult status is failed', async () => {
    const agentResult: AgentResult = {
      status: 'failed',
      output: 'Agent failed output',
      error: 'Agent error message',
      tokenUsage: createMockTokenUsage(5, 2),
      durationMs: 50,
    };
    vi.mocked(mockAgentHandler.execute).mockResolvedValue(agentResult);

    const task = await taskRunner.runAgent(mockAgentHandler, { input: 'data' }, { notifyTo: 'coordinator' });

    expect(task.status).toBe('failed');
    expect(task.error).toBe('Agent error message');
    expect(task.output).toBe('Agent failed output');
    expect(task.tokenUsage).toEqual(agentResult.tokenUsage);
    expect(mockSendMailbox).toHaveBeenCalledTimes(1);
    expect(mockSendMailbox).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'coordinator',
        type: 'task_result',
        payload: expect.objectContaining({ status: 'failed', error: 'Agent error message' }),
      }),
    );
  });

  it('should run agent and transition to failed if agentHandler.execute throws an error', async () => {
    const errorMessage = 'Execution threw an unexpected error';
    vi.mocked(mockAgentHandler.execute).mockRejectedValue(new Error(errorMessage));

    const task = await taskRunner.runAgent(mockAgentHandler, { input: 'data' }, { notifyTo: 'coordinator' });

    expect(task.status).toBe('failed');
    expect(task.error).toBe(errorMessage);
    expect(mockSendMailbox).toHaveBeenCalledTimes(1);
    expect(mockSendMailbox).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'coordinator',
        type: 'task_result',
        payload: expect.objectContaining({ status: 'failed', error: errorMessage }),
      }),
    );
  });

  it('should handle task timeout', async () => {
    // Mock execute to never resolve
    vi.mocked(mockAgentHandler.execute).mockImplementation(() => new Promise(() => {}));

    const taskPromise = taskRunner.runAgent(mockAgentHandler, { input: 'data' }, { timeoutMs: 100, notifyTo: 'coordinator' });

    vi.advanceTimersByTime(100); // Advance time by timeout duration

    const task = await taskPromise;

    expect(task.status).toBe('failed');
    expect(task.error).toBe('Timeout after 100ms');
    expect(mockSendMailbox).toHaveBeenCalledTimes(1);
    expect(mockSendMailbox).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'coordinator',
        type: 'task_result',
        payload: expect.objectContaining({ status: 'failed', error: 'Timeout after 100ms' }),
      }),
    );
  });

  it('should kill a running task', async () => {
    let abortSignal: AbortSignal | undefined;
    vi.mocked(mockAgentHandler.execute).mockImplementation(async (input: unknown, context?: AgentContext) => {
      abortSignal = context?.signal;
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        };
        context?.signal?.addEventListener('abort', onAbort, { once: true });
        if (context?.signal?.aborted) {
          onAbort();
        }
        // This promise will remain pending until aborted
      });
    });

    const taskPromise = taskRunner.runAgent(mockAgentHandler, { input: 'data' });
    const task = taskRunner.get('mock-task-id')!;

    // Ensure the task is running
    expect(task.status).toBe('running');

    const killedTask = taskRunner.kill(task.id);

    expect(killedTask.status).toBe('killed');
    expect(killedTask.completedAt).toBeDefined();
    expect(abortSignal?.aborted).toBe(true); // Check if the signal was aborted

    // The runAgent promise should now resolve with the killed task
    const finalTask = await taskPromise;
    expect(finalTask.status).toBe('killed');
  });

  it('should not send mailbox message if notifyTo is not provided', async () => {
    const agentResult: AgentResult = {
      status: 'completed',
      output: 'Agent output',
      tokenUsage: createMockTokenUsage(10, 5),
      durationMs: 100,
    };
    vi.mocked(mockAgentHandler.execute).mockResolvedValue(agentResult);

    await taskRunner.runAgent(mockAgentHandler, { input: 'data' });

    expect(mockSendMailbox).not.toHaveBeenCalled();
  });
});