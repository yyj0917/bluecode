import { describe, it, expect, vi } from 'vitest';
import { getDefaultReviewFlow } from '../../workflows/reviewFlow.js';
import { Coordinator } from '../../swarm/coordinator.js';
import type { AgentHandler } from '../../agents/types.js';

describe('reviewFlow', () => {
  it('should return a valid default review workflow config', () => {
    const flow = getDefaultReviewFlow();
    expect(flow.name).toBe('review-flow');
    expect(flow.nodes).toHaveLength(4);
    expect(flow.edges).toBeDefined();
  });

  it('should have correct node relationships', () => {
    const flow = getDefaultReviewFlow();
    const nodes = flow.nodes;
    
    const diffAnalyzer = nodes.find(n => n.id === 'diff-analyzer');
    const ragRetriever = nodes.find(n => n.id === 'rag-retriever');
    const codeReviewer = nodes.find(n => n.id === 'code-reviewer');
    const prWriter = nodes.find(n => n.id === 'pr-writer');

    expect(diffAnalyzer?.dependsOn).toEqual([]);
    expect(ragRetriever?.dependsOn).toContain('diff-analyzer');
    expect(codeReviewer?.dependsOn).toContain('diff-analyzer');
    expect(codeReviewer?.dependsOn).toContain('rag-retriever');
    expect(prWriter?.dependsOn).toContain('code-reviewer');
  });

  it('should pass topological sort in Coordinator', async () => {
    const flow = getDefaultReviewFlow();
    
    // Mock AgentHandlers
    const mockHandler: AgentHandler = {
      definition: { 
        agentId: 'mock', name: 'mock', description: '', whenToUse: '', 
        modelConfigKey: '', systemPrompt: '', source: 'built-in' 
      } as any,
      execute: vi.fn().mockResolvedValue({
        status: 'completed',
        output: { approved: true }, // For pr-writer condition
        tokenUsage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        durationMs: 0
      })
    };

    const coordinator = new Coordinator({
      resolveHandler: () => mockHandler
    });

    // run() will call topologicalSort internally.
    // If it doesn't throw, it means the DAG is valid.
    const result = await coordinator.run(flow);
    
    expect(result.status).toBe('completed');
    expect(result.error).toBeUndefined();
  });
});
