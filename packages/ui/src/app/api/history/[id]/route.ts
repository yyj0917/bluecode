import { NextResponse } from 'next/server';
import { readHistoryEntry } from '@/lib/state';

export const runtime = 'nodejs';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const snapshot = await readHistoryEntry(id);

    if (!snapshot) {
      return NextResponse.json(
        {
          status: 'error',
          message: 'Entry not found',
        },
        { status: 404 },
      );
    }

    return NextResponse.json({
      status: 'ok',
      data: snapshot,
    });
  } catch (error) {
    return NextResponse.json(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Failed to read history entry',
      },
      { status: 500 },
    );
  }
}
