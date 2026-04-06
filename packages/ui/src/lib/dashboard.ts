import type { ExecutionSnapshot, ReviewFeedback, TokenUsage } from '@/lib/execution-state';

const COST_RATES: Record<string, { input: number; output: number }> = {
  'diff-analyzer': { input: 0.0008, output: 0.004 },
  'rag-retriever': { input: 0, output: 0 },
  'code-reviewer': { input: 0.003, output: 0.015 },
  'pr-writer': { input: 0.003, output: 0.015 },
};

const FALLBACK_COST = { input: 0.003, output: 0.015 };

export function estimateCostUSD(agentId: string, usage: TokenUsage | undefined): number {
  if (!usage) {
    return 0;
  }

  const rates = COST_RATES[agentId] ?? FALLBACK_COST;

  return (
    ((usage.input_tokens ?? 0) / 1000) * rates.input +
    ((usage.output_tokens ?? 0) / 1000) * rates.output
  );
}

export function getTotalTokens(usage: TokenUsage | undefined): number {
  if (!usage) {
    return 0;
  }

  return (
    (usage.input_tokens ?? 0) +
    (usage.output_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0)
  );
}

export function getSnapshotTotalCost(snapshot: ExecutionSnapshot | undefined): number {
  if (!snapshot) {
    return 0;
  }

  return Object.entries(snapshot.tokenUsage.byAgent ?? {}).reduce(
    (sum, [agentId, usage]) => sum + estimateCostUSD(agentId, usage),
    0,
  );
}

export function formatCurrency(value: number): string {
  if (value === 0) {
    return '$0.0000';
  }

  return value < 0.5 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

export function formatDateTime(timestamp?: number): string {
  if (!timestamp) {
    return 'Unknown';
  }

  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp));
}

export function formatShortDateTime(timestamp?: number): string {
  if (!timestamp) {
    return 'Unknown';
  }

  return new Intl.DateTimeFormat('en-US', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestamp));
}

export function formatRelativeDuration(
  startedAt?: number,
  completedAt?: number,
): string | undefined {
  if (!startedAt || !completedAt || completedAt < startedAt) {
    return undefined;
  }

  const seconds = (completedAt - startedAt) / 1000;
  return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
}

export function getReviewStatusLabel(snapshot: ExecutionSnapshot | undefined): string {
  if (!snapshot) {
    return 'Unknown';
  }

  if (snapshot.reviewResult?.approved === true) {
    return 'Approved';
  }

  if (snapshot.reviewResult?.approved === false) {
    return 'Rejected';
  }

  if (snapshot.status === 'failed') {
    return 'Failed';
  }

  return 'Completed';
}

export function sortFeedbacks(feedbacks: ReviewFeedback[] | undefined): ReviewFeedback[] {
  const weight: Record<ReviewFeedback['severity'], number> = {
    error: 0,
    warning: 1,
    info: 2,
  };

  return [...(feedbacks ?? [])].sort((left, right) => {
    return (
      weight[left.severity] - weight[right.severity] ||
      left.file.localeCompare(right.file) ||
      (left.line ?? 0) - (right.line ?? 0)
    );
  });
}
