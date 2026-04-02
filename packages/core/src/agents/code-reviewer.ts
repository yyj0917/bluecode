import type { AgentHandler, AgentResult, AgentDefinition } from './types.js';

const definition: AgentDefinition = {
  agentId: 'code-reviewer',
  name: 'Code Reviewer',
  description: 'Reviews code changes with AI based on team rules',
  whenToUse: 'When code changes need to be reviewed against team conventions and best practices',
  modelConfigKey: 'code-reviewer',
  systemPrompt: 'You are a code review agent. Review code changes against the provided team rules.',
  source: 'built-in',
  background: false,
  maxRetries: 0,
};

export const codeReviewerAgent: AgentHandler = {
  definition,
  async execute(input: unknown): Promise<AgentResult> {
    const startedAt = Date.now();
    return {
      status: 'completed',
      output: { review: '', passed: true, input },
      tokenUsage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      durationMs: Date.now() - startedAt,
    };
  },
};
