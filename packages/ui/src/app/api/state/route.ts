import { NextResponse } from 'next/server';
import { readLatestState } from '@/lib/state';

export const runtime = 'nodejs';

export async function GET() {
  try {
    const payload = await readLatestState();
    return NextResponse.json(payload);
  } catch (error) {
    return NextResponse.json(
      {
        status: 'error',
        message: error instanceof Error ? error.message : 'Failed to read latest state',
      },
      { status: 500 },
    );
  }
}
