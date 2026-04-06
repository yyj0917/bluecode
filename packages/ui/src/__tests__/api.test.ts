import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GET as stateGet } from '../app/api/state/route.js';
import { GET as historyGet } from '../app/api/history/route.js';
import * as stateLib from '../lib/state.js';

// Mock state lib
vi.mock('../lib/state.js', () => ({
  readLatestState: vi.fn(),
  readHistoryList: vi.fn(),
  readMaxCostPerPush: vi.fn(),
}));

describe('API routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('/api/state', () => {
    it('should return 200 with data on success', async () => {
      const mockData = { status: 'ok', data: { id: 'run-1' } };
      vi.mocked(stateLib.readLatestState).mockResolvedValue(mockData as any);

      const response = await stateGet();
      const payload = await response.json();

      expect(response.status).toBe(200);
      expect(payload).toEqual(mockData);
    });

    it('should return error on failure', async () => {
      vi.mocked(stateLib.readLatestState).mockRejectedValue(new Error('Internal server error'));

      const response = await stateGet();
      const payload = await response.json();

      expect(response.status).toBe(500);
      expect(payload.status).toBe('error');
    });
  });

  describe('/api/history', () => {
    it('should return history list', async () => {
      const mockItems = [{ id: '1', timestamp: 1000 }];
      vi.mocked(stateLib.readHistoryList).mockResolvedValue(mockItems as any);
      vi.mocked(stateLib.readMaxCostPerPush).mockResolvedValue(0.5);

      const request = {
        nextUrl: { searchParams: new URLSearchParams() }
      } as any;

      const response = await historyGet(request);
      const payload = await response.json();

      expect(response.status).toBe(200);
      expect(payload.items).toHaveLength(1);
      expect(payload.budget.maxCostPerPush).toBe(0.5);
    });
  });
});
