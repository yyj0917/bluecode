import type { AgentHandler, AgentResult, AgentDefinition } from './types.js';

const definition: AgentDefinition = {
  agentId: 'pr-writer',
  name: 'PR Writer',
  description: 'Writes PR descriptions based on review results',
  whenToUse: 'When code review passes and a draft PR needs to be created with a descriptive body',
  modelConfigKey: 'pr-writer',
  systemPrompt:
    'You are a PR writing agent. Create clear, concise PR descriptions from review results.',
  source: 'built-in',
  background: false,
  maxRetries: 0,
};

export const prWriterAgent: AgentHandler = {
  definition,
  async execute(input: unknown): Promise<AgentResult> {
    const startedAt = Date.now();
    return {
      status: 'completed',
      output: { prBody: '', input },
      tokenUsage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      durationMs: Date.now() - startedAt,
    };
  },
};
