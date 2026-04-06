import chalk from 'chalk';
import ora from 'ora';
import type { ReviewResult, ReviewFeedback, TokenUsage } from '@bluecode/core';

// ─── Constants ────────────────────────────────────────────────────────────────

type ColorFn = (text: string) => string;

const SEVERITY_COLOR: Record<ReviewFeedback['severity'], ColorFn> = {
  error: (t) => chalk.red(t),
  warning: (t) => chalk.yellow(t),
  info: (t) => chalk.blue(t),
};

const SEVERITY_ICON: Record<ReviewFeedback['severity'], string> = {
  error: '✖',
  warning: '⚠',
  info: 'ℹ',
};

/** 에이전트별 기본 모델 요금 (per 1,000 tokens, USD) */
const COST_RATES: Record<string, { input: number; output: number }> = {
  'diff-analyzer': { input: 0.0008, output: 0.004 }, // claude-haiku-4-5
  'rag-retriever': { input: 0, output: 0 }, // fuse.js — LLM 없음
  'code-reviewer': { input: 0.003, output: 0.015 }, // claude-sonnet-4-6
  'pr-writer': { input: 0.003, output: 0.015 }, // claude-sonnet-4-6
};

const FALLBACK_COST = { input: 0.003, output: 0.015 };

// ─── Helpers ─────────────────────────────────────────────────────────────────

function estimateCostUSD(agentId: string, usage: TokenUsage): number {
  const rates = COST_RATES[agentId] ?? FALLBACK_COST;
  return (usage.input_tokens / 1000) * rates.input + (usage.output_tokens / 1000) * rates.output;
}

function formatNum(n: number): string {
  return n.toLocaleString('en-US');
}

function formatCost(usd: number): string {
  if (usd === 0) return chalk.dim('$0.0000');
  return usd < 0.5 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

function severityOrder(s: ReviewFeedback['severity']): number {
  return s === 'error' ? 0 : s === 'warning' ? 1 : 2;
}

function countBySeverity(feedbacks: ReviewFeedback[]): Record<ReviewFeedback['severity'], number> {
  return feedbacks.reduce<Record<ReviewFeedback['severity'], number>>(
    (acc, fb) => {
      acc[fb.severity]++;
      return acc;
    },
    { error: 0, warning: 0, info: 0 },
  );
}

// ─── Feedback Rendering ───────────────────────────────────────────────────────

function renderFeedback(fb: ReviewFeedback): void {
  const colorFn = SEVERITY_COLOR[fb.severity];
  const icon = SEVERITY_ICON[fb.severity];
  const location = fb.line ? chalk.yellow(`${fb.file}:${fb.line}`) : chalk.yellow(fb.file);

  console.log(`  ${location}`);
  console.log(`    ${colorFn(`${icon} ${fb.severity}`)}  ${fb.message}`);

  if (fb.suggestion) {
    const lines = fb.suggestion.split('\n');
    for (const line of lines) {
      console.log(chalk.dim(`    ↳ ${line}`));
    }
  }

  console.log('');
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * 코드 리뷰 결과 렌더링.
 *
 * - approved: 초록색 "✓ Review passed!" + summary
 * - rejected: 빨간색 "✗ Review failed" + summary + 피드백 목록
 */
export function displayReviewResult(result: ReviewResult): void {
  console.log('');

  if (result.approved) {
    console.log(chalk.green.bold('✓ Review passed!'));
    console.log(chalk.dim(`  ${result.summary}`));

    if (result.feedbacks.length > 0) {
      console.log('');
      console.log(chalk.dim(`  ${result.feedbacks.length}개의 개선 제안:`));
      for (const fb of result.feedbacks) {
        renderFeedback(fb);
      }
    }
  } else {
    console.log(chalk.red.bold('✗ Review failed'));
    console.log(chalk.dim(`  ${result.summary}`));

    if (result.feedbacks.length > 0) {
      console.log('');

      // error → warning → info 순 정렬
      const sorted = [...result.feedbacks].sort(
        (a, b) => severityOrder(a.severity) - severityOrder(b.severity),
      );

      for (const fb of sorted) {
        renderFeedback(fb);
      }

      const counts = countBySeverity(result.feedbacks);
      const parts: string[] = [];
      if (counts.error > 0)
        parts.push(chalk.red(`${counts.error} error${counts.error > 1 ? 's' : ''}`));
      if (counts.warning > 0)
        parts.push(chalk.yellow(`${counts.warning} warning${counts.warning > 1 ? 's' : ''}`));
      if (counts.info > 0) parts.push(chalk.blue(`${counts.info} info`));

      if (parts.length > 0) {
        console.log(chalk.dim('  ──────────────────────────────'));
        console.log(`  ${parts.join(' · ')}`);
      }
    }
  }

  console.log('');
}

/**
 * 에이전트별 토큰 사용량과 추정 비용을 테이블 형태로 출력.
 *
 * 출력 예시:
 *   ─── Token Usage ───────────────────────
 *     diff-analyzer      4,200 in ·    480 out  $0.0054
 *     rag-retriever          0 in ·      0 out  $0.0000
 *     code-reviewer      8,100 in ·    950 out  $0.0389
 *     ──────────────────────────────────────
 *     Total             12,300 in ·  1,430 out  $0.0443
 */
export function displayTokenUsage(usage: {
  byAgent: Record<string, TokenUsage>;
  total: TokenUsage;
}): void {
  const COL_AGENT = 16;
  const COL_NUM = 8;

  console.log(chalk.dim('─── Token Usage ───────────────────────'));

  for (const [agentId, u] of Object.entries(usage.byAgent)) {
    const name = agentId.padEnd(COL_AGENT);
    const inp = formatNum(u.input_tokens).padStart(COL_NUM);
    const out = formatNum(u.output_tokens).padStart(COL_NUM);
    const cost = estimateCostUSD(agentId, u);
    console.log(chalk.dim(`  ${name} ${inp} in · ${out} out  ${formatCost(cost)}`));
  }

  console.log(chalk.dim('  ──────────────────────────────────────'));

  const totalName = 'Total'.padEnd(COL_AGENT);
  const totalInp = formatNum(usage.total.input_tokens).padStart(COL_NUM);
  const totalOut = formatNum(usage.total.output_tokens).padStart(COL_NUM);
  const totalCost = Object.entries(usage.byAgent).reduce(
    (sum, [id, u]) => sum + estimateCostUSD(id, u),
    0,
  );

  console.log(
    `  ${totalName} ${totalInp} in · ${totalOut} out  ${chalk.bold(formatCost(totalCost))}`,
  );
  console.log('');
}

/**
 * 빨간색 에러 메시지 출력.
 *
 * @example
 * displayError('config.json을 찾을 수 없습니다.');
 * // ✖ Error  config.json을 찾을 수 없습니다.
 */
export function displayError(message: string): void {
  console.error(`${chalk.red.bold('✖ Error')}  ${message}`);
}

/**
 * 파란색 정보 메시지 출력.
 *
 * @example
 * displayInfo('스테이징된 변경사항이 없습니다.');
 * // ℹ  스테이징된 변경사항이 없습니다.
 */
export function displayInfo(message: string): void {
  console.log(`${chalk.blue('ℹ')}  ${message}`);
}

/**
 * ora 스피너를 시작하고 stop() 메서드를 포함한 핸들을 반환.
 *
 * @example
 * const spin = displaySpinner('리뷰 중...');
 * await doWork();
 * spin.stop();
 */
export function displaySpinner(message: string): { stop: () => void } {
  const spinner = ora(message).start();
  return {
    stop(): void {
      spinner.stop();
    },
  };
}
