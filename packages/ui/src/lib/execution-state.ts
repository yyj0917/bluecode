export type AgentStatus = 'pending' | 'running' | 'completed' | 'failed' | 'killed' | 'skipped';

export interface TokenUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  web_search_requests?: number;
}

export interface ReviewFeedback {
  file: string;
  line?: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
  suggestion?: string;
}

export interface WorkflowNodeInput {
  source: string | string[];
  options?: Record<string, unknown>;
}

export interface WorkflowNode {
  id: string;
  agent: string;
  description: string;
  input: WorkflowNodeInput;
  output: string;
  dependsOn: string[];
  condition?: {
    field: string;
    equals: unknown;
  };
}

export interface WorkflowEdge {
  source: string;
  target: string;
  condition?: {
    field: string;
    equals: unknown;
  };
}

export interface WorkflowConfig {
  name: string;
  version: string;
  description: string;
  trigger: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  onFailure?: {
    action: string;
    notify: string;
  };
  timeout?: number;
}

export interface ExecutionTaskSnapshot {
  id: string;
  agentId: string;
  status: AgentStatus;
  startedAt?: number;
  completedAt?: number;
  output?: unknown;
  error?: string;
}

export interface ExecutionSnapshot {
  id: string;
  workflow: WorkflowConfig;
  tasks: ExecutionTaskSnapshot[];
  tokenUsage: {
    byAgent: Record<string, TokenUsage>;
    total?: TokenUsage;
  };
  reviewResult?: {
    approved?: boolean;
    summary?: string;
    feedbacks?: ReviewFeedback[];
  };
  status?: 'completed' | 'failed';
  error?: string;
  startedAt?: number;
  completedAt?: number;
  git?: {
    branch?: string;
    filesChanged?: number;
    headCommit?: string;
  };
  timestamp?: number;
}

export interface HistorySummary {
  id: string;
  filename: string;
  modifiedAt: number;
  status?: 'completed' | 'failed';
  reviewApproved?: boolean;
  filesChanged: number;
  totalTokens: number;
  totalCost: number;
  branch: string;
  timestamp: number;
}

export type StateResponse =
  | { status: 'no_data' }
  | { status: 'ok'; data: ExecutionSnapshot }
  | { status: 'error'; message?: string };

export type HistoryResponse =
  | {
      status: 'ok';
      items: HistorySummary[];
      count: number;
      budget?: {
        maxCostPerPush?: number;
      };
    }
  | { status: 'error'; message?: string };
