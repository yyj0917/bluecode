import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Coordinator } from '../../swarm/coordinator.js';
import { Mailbox } from '../../swarm/mailbox.js';
import { TaskRunner } from '../../swarm/taskRunner.js';
import type { WorkflowConfig, WorkflowNode, WorkflowSnapshot, Task } from '../../swarm/types.js';
import type { AgentHandler, AgentDefinition, AgentResult } from '../../agents/types.js';
import type { ModelConfig, TokenUsage } from '../../models/types.js';

// Mock adapter.ts to control AI responses
vi.mock('../../models/adapter.js', () => ({
  generate: vi.fn(async (config: ModelConfig, prompt: string) => {
    const fixedOutput = `Mocked AI response for: ${prompt.substring(0, 50)}...`;
    const tokenUsage: TokenUsage = {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    };
    if (prompt.includes('fail_agent')) {
      throw new Error('Mocked AI failure');
    }
    return { text: fixedOutput, tokenUsage };
  }),
  stream: vi.fn(), // Not used in these tests, but good practice to mock
}));

// Mock nanoid for predictable IDs in tests
vi.mock('nanoid', () => ({
  nanoid: vi.fn(() => 'mock-id-' + Math.random().toString(36).substring(2, 7)),
}));

describe('Coordinator Integration Tests', () => {
  let coordinator: Coordinator;
  let mockSaveSnapshot: ReturnType<typeof vi.fn>;
  let mockAgentHandlers: Record<string, AgentHandler>;

  const mockModelConfig: ModelConfig = {
    provider: 'openai',
    modelId: 'gpt-4o-mini',
    maxTokens: 1000,
    temperature: 0.7,
    maxRetries: 2,
  };

  const resolveModelConfig = (key: string): ModelConfig => {
    if (key === 'default-model') return mockModelConfig;
    throw new Error(`Unknown model config key: ${key}`);
  };

  beforeEach(() => {
    vi.clearAllMocks();

    // Define mock agent handlers
    const createMockAgentHandler = (
      agentId: string,
      description: string,
      shouldFail: boolean = false,
    ): AgentHandler => {
      const definition: AgentDefinition = {
        agentId,
        description,
        systemPrompt: `You are ${agentId}.`,
        modelConfigKey: 'default-model',
      };
      return {
        definition,
        execute: vi.fn(async (input: unknown): Promise<AgentResult> => {
          console.log(`Agent ${agentId} received input:`, input, `(typeof: ${typeof input})`);
          // Simulate agentRunner.ts's behavior of resolving model config
          try {
            resolveModelConfig(definition.modelConfigKey);
          } catch (err: any) {
            return {
              status: 'failed',
              output: null,
              error: err.message,
              tokenUsage: {
                input_tokens: 0,
                output_tokens: 0,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 0,
              },
              durationMs: 0,
            };
          }

          if (shouldFail) {
            return {
              status: 'failed',
              output: null,
              error: `Agent ${agentId} failed as expected.`,
              tokenUsage: {
                input_tokens: 0,
                output_tokens: 0,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 0,
              },
              durationMs: 10,
            };
          }
          const output = `Output from ${agentId} for input: ${input}`;
          return {
            status: 'completed',
            output,
            tokenUsage: {
              input_tokens: 10,
              output_tokens: 5,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
            durationMs: 50,
          };
        }),
      };
    };

    mockAgentHandlers = {
      agentA: createMockAgentHandler('agentA', 'Agent A description'),
      agentB: createMockAgentHandler('agentB', 'Agent B description'),
      agentC: createMockAgentHandler('agentC', 'Agent C description'),
      failingAgent: createMockAgentHandler('failingAgent', 'Agent that always fails', true),
    };

    const resolveHandler = (agentId: string): AgentHandler => {
      const handler = mockAgentHandlers[agentId];
      if (!handler) throw new Error(`No handler for agent: ${agentId}`);
      return handler;
    };

    mockSaveSnapshot = vi.fn(async (snapshot: WorkflowSnapshot) => {
      console.log(
        `Saving snapshot. Status: ${snapshot.run.status}, Tasks: ${Object.keys(snapshot.tasks).length}`,
      );
      // Store a deep copy to prevent mutation issues
      (mockSaveSnapshot as any).mock.history.push(JSON.parse(JSON.stringify(snapshot)));
    });
    (mockSaveSnapshot as any).mock.history = []; // Initialize it here

    coordinator = new Coordinator({
      resolveHandler,
      saveSnapshot: mockSaveSnapshot,
    });

    // Manually inject resolveModelConfig into TaskRunner's AgentRunnerDeps
    // This is a bit of a hack due to the current dependency injection structure
    // In a real app, TaskRunner would likely receive AgentRunnerDeps directly
    // or AgentRunner would be instantiated with it.
    // For now, we'll modify the mock AgentHandler's execute method to use it.
    // Object.values(mockAgentHandlers).forEach(handler => {
    //   const originalExecute = handler.execute;
    //   handler.execute = async (input: unknown, context?: any): Promise<AgentResult> => {
    //     // Simulate agentRunner.ts's behavior of resolving model config
    //     try {
    //       resolveModelConfig(handler.definition.modelConfigKey);
    //     } catch (err: any) {
    //       return {
    //         status: 'failed',
    //         output: null,
    //         error: err.message,
    //         tokenUsage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    //         durationMs: 0,
    //       };
    //     }
    //     return originalExecute(input, context);
    //   };
    // });
  });

  // Scenario 1: Simple Serial Workflow (A -> B -> C)
  it('should execute a simple serial workflow successfully', async () => {
    const config: WorkflowConfig = {
      name: 'Serial Workflow',
      version: '1.0',
      description: 'A -> B -> C',
      trigger: 'manual',
      nodes: [
        {
          id: 'A',
          agent: 'agentA',
          description: 'Node A',
          input: { source: 'initial_input' },
          output: 'outputA',
          dependsOn: [],
        },
        {
          id: 'B',
          agent: 'agentB',
          description: 'Node B',
          input: { source: 'outputA' },
          output: 'outputB',
          dependsOn: ['A'],
        },
        {
          id: 'C',
          agent: 'agentC',
          description: 'Node C',
          input: { source: 'outputB' },
          output: 'outputC',
          dependsOn: ['B'],
        },
      ],
      edges: [],
      onFailure: { action: 'block' },
      timeout: 60,
    };

    const run = await coordinator.run(config);

    expect(run.status).toBe('completed');
    expect(run.results.outputA).toBe('Output from agentA for input: "initial_input"');
    expect(run.results.outputB).toBe(
      'Output from agentB for input: "Output from agentA for input: \"initial_input\""',
    );
    expect(run.results.outputC).toBe(
      'Output from agentC for input: "Output from agentB for input: "Output from agentA for input: "initial_input"""',
    );

    expect(mockAgentHandlers.agentA.execute).toHaveBeenCalledTimes(1);
    expect(mockAgentHandlers.agentB.execute).toHaveBeenCalledTimes(1);
    expect(mockAgentHandlers.agentC.execute).toHaveBeenCalledTimes(1);

    // Check snapshot calls
    expect(mockSaveSnapshot).toHaveBeenCalled();
    const finalSnapshot = mockSaveSnapshot.mock.calls[
      mockSaveSnapshot.mock.calls.length - 1
    ][0] as WorkflowSnapshot;
    expect(finalSnapshot.run.status).toBe('completed');
    expect(Object.keys(finalSnapshot.tasks).length).toBe(3);
    expect(finalSnapshot.tasks[run.taskIds.A].status).toBe('completed');
    expect(finalSnapshot.tasks[run.taskIds.B].status).toBe('completed');
    expect(finalSnapshot.tasks[run.taskIds.C].status).toBe('completed');
  });

  // Scenario 2: Parallel Workflow (A, B parallel -> C)
  it('should execute a parallel workflow successfully', async () => {
    const config: WorkflowConfig = {
      name: 'Parallel Workflow',
      version: '1.0',
      description: 'A, B parallel -> C',
      trigger: 'manual',
      nodes: [
        {
          id: 'A',
          agent: 'agentA',
          description: 'Node A',
          input: { source: 'initial_input_A' },
          output: 'outputA',
          dependsOn: [],
        },
        {
          id: 'B',
          agent: 'agentB',
          description: 'Node B',
          input: { source: 'initial_input_B' },
          output: 'outputB',
          dependsOn: [],
        },
        {
          id: 'C',
          agent: 'agentC',
          description: 'Node C',
          input: { source: ['outputA', 'outputB'] },
          output: 'outputC',
          dependsOn: ['A', 'B'],
        },
      ],
      edges: [],
      onFailure: { action: 'block' },
      timeout: 60,
    };

    const run = await coordinator.run(config);

    expect(run.status).toBe('completed');
    expect(run.results.outputA).toBe('Output from agentA for input: "initial_input_A"');
    expect(run.results.outputB).toBe('Output from agentB for input: "initial_input_B"');
    expect(run.results.outputC).toBeTypeOf('string'); // C's input is merged object

    const expectedCInput = {
      outputA: 'Output from agentA for input: "initial_input_A"',
      outputB: 'Output from agentB for input: "initial_input_B"',
    };
    expect(mockAgentHandlers.agentC.execute).toHaveBeenCalledWith(
      expectedCInput,
      expect.any(Object),
    );

    expect(mockAgentHandlers.agentA.execute).toHaveBeenCalledTimes(1);
    expect(mockAgentHandlers.agentB.execute).toHaveBeenCalledTimes(1);
    expect(mockAgentHandlers.agentC.execute).toHaveBeenCalledTimes(1);

    expect(mockSaveSnapshot).toHaveBeenCalled();
    const finalSnapshot = mockSaveSnapshot.mock.calls[
      mockSaveSnapshot.mock.calls.length - 1
    ][0] as WorkflowSnapshot;
    expect(finalSnapshot.run.status).toBe('completed');
    expect(Object.keys(finalSnapshot.tasks).length).toBe(3);
  });

  // Scenario 3: Agent Failure (one agent fails, workflow status is 'failed')
  it('should set workflow status to failed if an agent fails and onFailure is "block"', async () => {
    const config: WorkflowConfig = {
      name: 'Failing Workflow',
      version: '1.0',
      description: 'A -> FailingAgent -> C',
      trigger: 'manual',
      nodes: [
        {
          id: 'A',
          agent: 'agentA',
          description: 'Node A',
          input: { source: 'initial_input' },
          output: 'outputA',
          dependsOn: [],
        },
        {
          id: 'B',
          agent: 'failingAgent',
          description: 'Node B (failing)',
          input: { source: 'outputA' },
          output: 'outputB',
          dependsOn: ['A'],
        },
        {
          id: 'C',
          agent: 'agentC',
          description: 'Node C',
          input: { source: 'outputB' },
          output: 'outputC',
          dependsOn: ['B'],
        },
      ],
      edges: [],
      onFailure: { action: 'block' },
      timeout: 60,
    };

    const run = await coordinator.run(config);

    expect(run.status).toBe('failed');
    expect(run.error).toContain("Node 'B' failed: Agent failingAgent failed as expected.");
    expect(run.results.outputA).toBe('Output from agentA for input: "initial_input"');
    expect(run.results.outputB).toBeUndefined(); // Failing agent output should not be set

    expect(mockAgentHandlers.agentA.execute).toHaveBeenCalledTimes(1);
    expect(mockAgentHandlers.failingAgent.execute).toHaveBeenCalledTimes(1);
    expect(mockAgentHandlers.agentC.execute).not.toHaveBeenCalled(); // C should not run

    expect(mockSaveSnapshot).toHaveBeenCalled();
    const finalSnapshot = mockSaveSnapshot.mock.calls[
      mockSaveSnapshot.mock.calls.length - 1
    ][0] as WorkflowSnapshot;
    expect(finalSnapshot.run.status).toBe('failed');
    expect(finalSnapshot.tasks[run.taskIds.A].status).toBe('completed');
    expect(finalSnapshot.tasks[run.taskIds.B].status).toBe('failed');
    expect(finalSnapshot.tasks[run.taskIds.C]).toBeUndefined(); // C task should not exist
  });

  it('should continue workflow if an agent fails and onFailure is "continue"', async () => {
    const config: WorkflowConfig = {
      name: 'Failing Workflow (Continue)',
      version: '1.0',
      description: 'A -> FailingAgent -> C, continue on failure',
      trigger: 'manual',
      nodes: [
        {
          id: 'A',
          agent: 'agentA',
          description: 'Node A',
          input: { source: 'initial_input' },
          output: 'outputA',
          dependsOn: [],
        },
        {
          id: 'B',
          agent: 'failingAgent',
          description: 'Node B (failing)',
          input: { source: 'outputA' },
          output: 'outputB',
          dependsOn: ['A'],
        },
        {
          id: 'C',
          agent: 'agentC',
          description: 'Node C',
          input: { source: 'outputB' },
          output: 'outputC',
          dependsOn: ['B'],
        },
      ],
      edges: [],
      onFailure: { action: 'continue' },
      timeout: 60,
    };

    const run = await coordinator.run(config);

    expect(run.status).toBe('completed'); // Workflow completes even with failure
    expect(run.error).toBeUndefined();
    expect(run.results.outputA).toBe('Output from agentA for input: "initial_input"');
    expect(run.results.outputB).toBeNull(); // Failing agent output should be null
    expect(run.results.outputC).toBe('Output from agentC for input: null'); // C should run with null input

    expect(mockAgentHandlers.agentA.execute).toHaveBeenCalledTimes(1);
    expect(mockAgentHandlers.failingAgent.execute).toHaveBeenCalledTimes(1);
    expect(mockAgentHandlers.agentC.execute).toHaveBeenCalledTimes(1); // C should run

    expect(mockSaveSnapshot).toHaveBeenCalled();
    const finalSnapshot = mockSaveSnapshot.mock.calls[
      mockSaveSnapshot.mock.calls.length - 1
    ][0] as WorkflowSnapshot;
    expect(finalSnapshot.run.status).toBe('completed');
    expect(finalSnapshot.tasks[run.taskIds.A].status).toBe('completed');
    expect(finalSnapshot.tasks[run.taskIds.B].status).toBe('failed');
    expect(finalSnapshot.tasks[run.taskIds.C].status).toBe('completed');
  });

  // Scenario 4: Empty Workflow
  it('should complete an empty workflow successfully', async () => {
    const config: WorkflowConfig = {
      name: 'Empty Workflow',
      version: '1.0',
      description: 'No nodes',
      trigger: 'manual',
      nodes: [],
      edges: [],
      onFailure: { action: 'block' },
      timeout: 60,
    };

    const run = await coordinator.run(config);

    expect(run.status).toBe('completed');
    expect(run.results).toEqual({});
    expect(run.taskIds).toEqual({});
    expect(mockSaveSnapshot).toHaveBeenCalledTimes(1); // Initial and final snapshot
    const finalSnapshot = mockSaveSnapshot.mock.calls[
      mockSaveSnapshot.mock.calls.length - 1
    ][0] as WorkflowSnapshot;
    expect(finalSnapshot.run.status).toBe('completed');
    expect(Object.keys(finalSnapshot.tasks).length).toBe(0);
  });

  // Scenario 5: Circular Dependency
  it('should throw an error for a workflow with circular dependency', async () => {
    const config: WorkflowConfig = {
      name: 'Circular Workflow',
      version: '1.0',
      description: 'A <-> B',
      trigger: 'manual',
      nodes: [
        {
          id: 'A',
          agent: 'agentA',
          description: 'Node A',
          input: { source: 'initial_input' },
          output: 'outputA',
          dependsOn: ['B'],
        },
        {
          id: 'B',
          agent: 'agentB',
          description: 'Node B',
          input: { source: 'outputA' },
          output: 'outputB',
          dependsOn: ['A'],
        },
      ],
      edges: [],
      onFailure: { action: 'block' },
      timeout: 60,
    };

    await expect(coordinator.run(config)).rejects.toThrow(
      'Circular dependency detected in workflow',
    );
    expect(mockSaveSnapshot).not.toHaveBeenCalled(); // No snapshot should be saved if topological sort fails early
  });

  // Scenario 6: Snapshot Content (already covered implicitly, but adding explicit check)
  it('should save correct snapshots during workflow execution', async () => {
    const config: WorkflowConfig = {
      name: 'Snapshot Test Workflow',
      version: '1.0',
      description: 'A -> B',
      trigger: 'manual',
      nodes: [
        {
          id: 'A',
          agent: 'agentA',
          description: 'Node A',
          input: { source: 'initial_input' },
          output: 'outputA',
          dependsOn: [],
        },
        {
          id: 'B',
          agent: 'agentB',
          description: 'Node B',
          input: { source: 'outputA' },
          output: 'outputB',
          dependsOn: ['A'],
        },
      ],
      edges: [],
      onFailure: { action: 'block' },
      timeout: 60,
    };

    const run = await coordinator.run(config);

    expect(mockSaveSnapshot).toHaveBeenCalledTimes(3); // Initial, after A, after B (final)

    // Check initial snapshot (before any tasks run)
    const initialSnapshot = mockSaveSnapshot.mock.calls[0][0] as WorkflowSnapshot;
    expect(initialSnapshot.run.status).toBe('running');
    expect(Object.keys(initialSnapshot.tasks).length).toBe(0); // No tasks started yet

    // Check snapshot after Node A completes
    const snapshotAfterA = mockSaveSnapshot.mock.calls[1][0] as WorkflowSnapshot;
    expect(snapshotAfterA.run.status).toBe('running');
    expect(Object.keys(snapshotAfterA.tasks).length).toBe(1);
    expect(snapshotAfterA.tasks[run.taskIds.A].status).toBe('completed');
    expect(snapshotAfterA.run.results.outputA).toBe(
      'Output from agentA for input: "initial_input"',
    );

    // Check final snapshot (after Node B completes)
    const finalSnapshot = mockSaveSnapshot.mock.calls[2][0] as WorkflowSnapshot;
    expect(finalSnapshot.run.status).toBe('completed');
    expect(Object.keys(finalSnapshot.tasks).length).toBe(2);
    expect(finalSnapshot.tasks[run.taskIds.A].status).toBe('completed');
    expect(finalSnapshot.tasks[run.taskIds.B].status).toBe('completed');
    expect(finalSnapshot.run.results.outputB).toBe(
      'Output from agentB for input: "Output from agentA for input: \"initial_input\""',
    );
  });

  it('should handle conditional execution correctly', async () => {
    const config: WorkflowConfig = {
      name: 'Conditional Workflow',
      version: '1.0',
      description: 'A -> B (conditional) -> C',
      trigger: 'manual',
      nodes: [
        {
          id: 'A',
          agent: 'agentA',
          description: 'Node A',
          input: { source: 'initial_input' },
          output: 'outputA',
          dependsOn: [],
        },
        {
          id: 'B',
          agent: 'agentB',
          description: 'Node B',
          input: { source: 'outputA' },
          output: 'outputB',
          dependsOn: ['A'],
          condition: { field: 'outputA', equals: 'Output from agentA for input: "initial_input"' },
        },
        {
          id: 'C',
          agent: 'agentC',
          description: 'Node C',
          input: { source: 'outputB' },
          output: 'outputC',
          dependsOn: ['B'],
        },
      ],
      edges: [],
      onFailure: { action: 'block' },
      timeout: 60,
    };

    const run = await coordinator.run(config);

    expect(run.status).toBe('completed');
    expect(run.results.outputA).toBe('Output from agentA for input: "initial_input"');
    expect(run.results.outputB).toBe(
      'Output from agentB for input: "Output from agentA for input: \"initial_input\""',
    );
    expect(run.results.outputC).toBe(
      'Output from agentC for input: "Output from agentB for input: "Output from agentA for input: "initial_input"""',
    );

    expect(mockAgentHandlers.agentA.execute).toHaveBeenCalledTimes(1);
    expect(mockAgentHandlers.agentB.execute).toHaveBeenCalledTimes(1);
    expect(mockAgentHandlers.agentC.execute).toHaveBeenCalledTimes(1);
    expect(run.skippedNodes).toEqual([]);
  });

  it('should skip a node if its condition is not met', async () => {
    const config: WorkflowConfig = {
      name: 'Conditional Skip Workflow',
      version: '1.0',
      description: 'A -> B (conditional skip) -> C',
      trigger: 'manual',
      nodes: [
        {
          id: 'A',
          agent: 'agentA',
          description: 'Node A',
          input: { source: 'initial_input' },
          output: 'outputA',
          dependsOn: [],
        },
        {
          id: 'B',
          agent: 'agentB',
          description: 'Node B',
          input: { source: 'outputA' },
          output: 'outputB',
          dependsOn: ['A'],
          condition: { field: 'outputA', equals: 'wrong_value' },
        }, // Condition will not be met
        {
          id: 'C',
          agent: 'agentC',
          description: 'Node C',
          input: { source: 'outputB' },
          output: 'outputC',
          dependsOn: ['B'],
        },
      ],
      edges: [],
      onFailure: { action: 'block' },
      timeout: 60,
    };

    const run = await coordinator.run(config);

    const outputA = `Output from agentA for input: ${JSON.stringify('initial_input')}`;

    expect(run.status).toBe('completed');
    expect(run.results.outputA).toBe(outputA);
    expect(run.results.outputB).toBeUndefined(); // B was skipped, no output
    expect(run.results.outputC).toBe(
      `Output from agentC for input: ${JSON.stringify({ outputB: null })}`,
    ); // C runs with null input for outputB

    expect(mockAgentHandlers.agentA.execute).toHaveBeenCalledTimes(1);
    expect(mockAgentHandlers.agentB.execute).not.toHaveBeenCalled(); // B should be skipped
    expect(mockAgentHandlers.agentC.execute).toHaveBeenCalledTimes(1); // C should run

    expect(run.skippedNodes).toEqual(['B']); // Only B is explicitly skipped. C runs.
  });
});
