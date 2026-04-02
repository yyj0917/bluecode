import type { AgentHandler, AgentResult, AgentDefinition } from './types.js';

const definition: AgentDefinition = {
  agentId: 'rag-retriever',
  name: 'RAG Retriever',
  description: 'Retrieves relevant team rules via text search',
  whenToUse: 'When the diff summary needs to be matched against team convention documents',
  modelConfigKey: 'rag-retriever',
  systemPrompt: '',
  source: 'built-in',
  background: false,
  maxRetries: 0,
};

export const ragRetrieverAgent: AgentHandler = {
  definition,
  async execute(input: unknown): Promise<AgentResult> {
    const startedAt = Date.now();
    return {
      status: 'completed',
      output: { rules: [], input },
      tokenUsage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      durationMs: Date.now() - startedAt,
    };
  },
};
