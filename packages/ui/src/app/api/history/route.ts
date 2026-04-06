import { NextRequest, NextResponse } from 'next/server';
import { readHistoryList, readMaxCostPerPush } from '@/lib/state';

export const runtime = 'nodejs';

function parseLimit(value: string | null): number | undefined {
  if (value === null) {
    return undefined;
  }

  const parsed = Number.parseInt(value, 10);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined;
  }

  return parsed;
}

export async function GET(request: NextRequest) {
  try {
    const limit = parseLimit(request.nextUrl.searchParams.get('limit'));
    const [items, maxCostPerPush] = await Promise.all([readHistoryList(limit), readMaxCostPerPush()]);

    return NextResponse.json({
      status: 'ok',
      items,
      count: items.length,
      budget: {
        maxCostPerPush,
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Failed to read history',
      },
      { status: 500 },
    );
  }
}
