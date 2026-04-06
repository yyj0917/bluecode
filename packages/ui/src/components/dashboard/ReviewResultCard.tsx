import type { ReviewFeedback } from '@/lib/execution-state';
import { sortFeedbacks } from '@/lib/dashboard';

const SEVERITY_STYLES: Record<ReviewFeedback['severity'], string> = {
  error: 'bg-red-500/15 text-red-300 ring-red-500/30',
  warning: 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
  info: 'bg-blue-500/15 text-blue-300 ring-blue-500/30',
};

interface ReviewResultCardProps {
  result?: {
    approved?: boolean;
    summary?: string;
    feedbacks?: ReviewFeedback[];
  };
}

export function ReviewResultCard({ result }: ReviewResultCardProps) {
  const feedbacks = sortFeedbacks(result?.feedbacks);
  const approved = result?.approved === true;
  const rejected = result?.approved === false;

  return (
    <section className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[color:rgb(15_23_42/0.72)] p-6 shadow-[var(--shadow-card)] backdrop-blur">
      <div
        className={[
          'rounded-2xl border-l-4 p-4',
          approved
            ? 'border-green-500 bg-green-500/10'
            : rejected
              ? 'border-red-500 bg-red-500/10'
              : 'border-slate-500 bg-white/5',
        ].join(' ')}
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium uppercase tracking-[0.18em] text-slate-300">
              Review Result
            </p>
            <h2 className="mt-2 text-xl font-semibold text-white">
              {approved ? 'Approved' : rejected ? 'Rejected' : 'No review result'}
            </h2>
          </div>
          <span
            className={[
              'rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-[0.16em]',
              approved
                ? 'bg-green-500/20 text-green-200'
                : rejected
                  ? 'bg-red-500/20 text-red-200'
                  : 'bg-slate-500/20 text-slate-200',
            ].join(' ')}
          >
            {approved ? 'approved' : rejected ? 'rejected' : 'unknown'}
          </span>
        </div>
        <p className="mt-3 text-sm leading-6 text-slate-300">
          {result?.summary ?? 'This execution does not contain a review summary.'}
        </p>
      </div>

      <div className="mt-5 space-y-3">
        {feedbacks.map((feedback, index) => (
          <article
            key={`${feedback.file}-${feedback.line ?? 'na'}-${index}`}
            className="rounded-2xl border border-white/10 bg-black/10 p-4"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-white">
                {feedback.file}
                {feedback.line ? `:${feedback.line}` : ''}
              </span>
              <span
                className={[
                  'rounded-full px-2.5 py-1 text-xs font-medium capitalize ring-1',
                  SEVERITY_STYLES[feedback.severity],
                ].join(' ')}
              >
                {feedback.severity}
              </span>
            </div>
            <p className="mt-2 text-sm leading-6 text-slate-300">{feedback.message}</p>
            {feedback.suggestion && (
              <p className="mt-2 text-sm leading-6 text-slate-400">{feedback.suggestion}</p>
            )}
          </article>
        ))}

        {feedbacks.length === 0 && (
          <div className="rounded-2xl border border-dashed border-white/10 px-4 py-6 text-sm text-slate-400">
            No feedback items for this execution.
          </div>
        )}
      </div>
    </section>
  );
}
