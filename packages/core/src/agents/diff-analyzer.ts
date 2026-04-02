import type { AgentHandler, AgentResult, AgentDefinition } from './types.js';

const definition: AgentDefinition = {
  agentId: 'diff-analyzer',
  name: 'Diff Analyzer',
  description: 'Parses and summarizes git diffs',
  whenToUse: 'When a git diff needs to be parsed into a structured summary for downstream agents',
  modelConfigKey: 'diff-analyzer',
  systemPrompt: 'You are a diff analysis agent. Parse git diffs and produce structured summaries.',
  source: 'built-in',
  background: false,
  maxRetries: 0,
};

export const diffAnalyzerAgent: AgentHandler = {
  definition,
  async execute(input: unknown): Promise<AgentResult> {
    const startedAt = Date.now();
    return {
      status: 'completed',
      output: { summary: '', input },
      tokenUsage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      durationMs: Date.now() - startedAt,
    };
  },
};
