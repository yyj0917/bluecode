import { describe, it, expect } from 'vitest';
import { parseReviewResult } from '../../agents/code-reviewer.js';

describe('parseReviewResult', () => {
  it('should parse valid JSON', () => {
    const input = JSON.stringify({
      approved: true,
      summary: 'Good change',
      feedbacks: []
    });
    const result = parseReviewResult(input);
    expect(result.approved).toBe(true);
    expect(result.summary).toBe('Good change');
    expect(result.feedbacks).toEqual([]);
  });

  it('should extract and parse JSON from code blocks', () => {
    const input = "Here is the review:\n```json\n" + JSON.stringify({
      approved: false,
      summary: 'Bad change',
      feedbacks: [{ file: 'test.ts', severity: 'error', message: 'Fail' }]
    }) + "\n```";
    const result = parseReviewResult(input);
    expect(result.approved).toBe(false);
    expect(result.summary).toBe('Bad change');
    expect(result.feedbacks[0].file).toBe('test.ts');
  });

  it('should return default rejected for broken JSON', () => {
    const input = "{ approved: true, summary: 'Broken' "; // Missing closing brace
    const result = parseReviewResult(input);
    expect(result.approved).toBe(false);
    expect(result.summary).toBe('리뷰 결과를 파싱할 수 없습니다.');
  });

  it('should return default rejected for empty string', () => {
    const result = parseReviewResult('');
    expect(result.approved).toBe(false);
    expect(result.summary).toBe('리뷰 결과를 파싱할 수 없습니다.');
  });
});
