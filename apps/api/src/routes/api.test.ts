jest.mock('puppeteer-extra', () => ({
  use: jest.fn(),
  launch: jest.fn(),
}));

jest.mock('puppeteer-extra-plugin-stealth', () => () => ({}));

jest.mock('puppeteer-extra-plugin-adblocker', () => () => ({}));

jest.mock('puppeteer', () => ({
  DEFAULT_INTERCEPT_RESOLUTION_PRIORITY: 0,
}));

jest.mock('../config/db', () => ({
  isDbConnected: jest.fn(() => false),
}));

jest.mock('../client/Instagram', () => ({
  getIgClient: jest.fn(),
  closeIgClient: jest.fn(),
  scrapeFollowersHandler: jest.fn(),
  getIgClientStatus: jest.fn(() => ({ connected: false })),
  getIgClientsSnapshot: jest.fn(() => ({})),
}));

jest.mock('../services/actionLog', () => ({
  logAction: jest.fn().mockResolvedValue(undefined),
  getActionSummary: jest.fn().mockResolvedValue({}),
  listActionLogs: jest.fn().mockResolvedValue({ actions: [], pagination: { total: 0, limit: 20, offset: 0, hasMore: false } }),
}));

jest.mock('../services/metrics', () => ({
  getMetrics: jest.fn(() => ({
    uptime: 120,
    uptimeFormatted: '2m 0s',
    requests: 0,
  })),
}));

jest.mock('../config/accounts', () => ({
  getAccount: jest.fn(),
  getAccountsMap: jest.fn(() => ({})),
}));

import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import apiRoutes from './api';
import { signToken } from '../secret';

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api', apiRoutes);

describe('API routes', () => {
  describe('public endpoints', () => {
    test('GET /api/ping returns pong', async () => {
      const res = await request(app).get('/api/ping');
      expect(res.status).toBe(200);
      expect(res.text).toBe('pong');
    });

    test('GET /api/version returns build metadata', async () => {
      const res = await request(app).get('/api/version');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        name: 'Riona AI Agent',
        node: expect.any(String),
        platform: expect.any(String),
        uptime: expect.any(Number),
      });
    });

    test('GET /api/status reports database connectivity', async () => {
      const res = await request(app).get('/api/status');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ dbConnected: false });
    });

    test('GET /api/health returns minimal payload without auth', async () => {
      const res = await request(app).get('/api/health');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, dbConnected: false });
    });

    test('GET /api/config returns public rate limits without auth', async () => {
      const res = await request(app).get('/api/config');
      expect(res.status).toBe(200);
      expect(res.body.rateLimits).toBeDefined();
      expect(res.body.rateLimits.login.max).toBe(5);
      expect(res.body.features).toBeUndefined();
    });

    test('GET /api/docs lists API endpoints', async () => {
      const res = await request(app).get('/api/docs');
      expect(res.status).toBe(200);
      expect(res.body.name).toBe('Riona AI Agent API');
      expect(res.body.endpoints.public.length).toBeGreaterThan(0);
    });

    test('GET /api/metrics returns public uptime only without auth', async () => {
      const res = await request(app).get('/api/metrics');
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.uptime).toBe(120);
      expect(res.body.requests).toBeUndefined();
    });
  });

  describe('authenticated endpoints', () => {
    const token = signToken({ username: 'testuser', account: 'default' });

    test('GET /api/health returns extended payload with valid token', async () => {
      const res = await request(app).get('/api/health').set('Cookie', `token=${token}`);
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.igClient).toBeDefined();
      expect(res.body.geminiKeys).toBeDefined();
    });

    test('GET /api/config returns feature flags when authenticated', async () => {
      const res = await request(app).get('/api/config').set('Cookie', `token=${token}`);
      expect(res.status).toBe(200);
      expect(res.body.features).toMatchObject({
        dbConnected: false,
        igAgentEnabled: false,
      });
      expect(res.body.instagram).toMatchObject({
        runProfile: expect.any(String),
        effectiveProfile: expect.any(String),
      });
    });

    test('GET /api/accounts requires authentication', async () => {
      const res = await request(app).get('/api/accounts');
      expect(res.status).toBe(401);
      expect(res.body.error).toMatch(/authenticated/i);
    });

    test('GET /api/accounts returns account overview when authenticated', async () => {
      const res = await request(app).get('/api/accounts').set('Cookie', `token=${token}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        accounts: [],
        igProfile: expect.any(String),
        effectiveProfile: expect.any(String),
      });
    });

    test('GET /api/me returns current user', async () => {
      const res = await request(app).get('/api/me').set('Cookie', `token=${token}`);
      expect(res.status).toBe(200);
      expect(res.body.username).toBe('testuser');
      expect(res.body.account).toBe('default');
    });
  });

  describe('GET /api/actions/unified', () => {
    const token = signToken({ username: 'testuser', account: 'default' });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { listActionLogs } = require('../services/actionLog');

    beforeEach(() => {
      (listActionLogs as jest.Mock).mockReset();
    });

    test('responds with 401 without authentication', async () => {
      const res = await request(app).get('/api/actions/unified');
      expect(res.status).toBe(401);
    });

    test('returns a merged, paginated IG + Twitter action log', async () => {
      // Return different datasets depending on the platform filter argument.
      (listActionLogs as jest.Mock).mockImplementation((opts: { platform?: string }) => {
        if (opts?.platform === 'instagram') {
          return {
            actions: [
              {
                id: 'ig-1',
                platform: 'instagram',
                action: 'like',
                account: 'default',
                username: 'ig_user',
                status: 'success',
                createdAt: '2026-07-01T10:00:00.000Z',
                details: { target: 'post_123' },
              },
            ],
            pagination: { total: 1, limit: 40, offset: 0, hasMore: false },
          };
        }
        if (opts?.platform === 'twitter') {
          return {
            actions: [
              {
                id: 'tw-1',
                platform: 'twitter',
                action: 'tweet',
                account: 'default',
                username: 'tw_user',
                status: 'success',
                createdAt: '2026-07-01T11:00:00.000Z',
                details: { tweetId: '999' },
              },
            ],
            pagination: { total: 1, limit: 40, offset: 0, hasMore: false },
          };
        }
        return { actions: [], pagination: { total: 0, limit: 20, offset: 0, hasMore: false } };
      });

      const res = await request(app)
        .get('/api/actions/unified')
        .set('Cookie', `token=${token}`);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.actions)).toBe(true);
      expect(res.body.actions).toHaveLength(2);
      // Twitter (11:00) should sort before Instagram (10:00) in desc order
      expect(res.body.actions[0].platform).toBe('twitter');
      expect(res.body.actions[1].platform).toBe('instagram');

      // Every item has the consistent unified shape
      for (const item of res.body.actions) {
        expect(item).toEqual(
          expect.objectContaining({
            platform: expect.any(String),
            action: expect.any(String),
            timestamp: expect.any(String),
            status: expect.any(String),
            metadata: expect.any(Object),
          }),
        );
        // metadata should carry the original id + details
        expect(item.metadata.id).toBeDefined();
      }

      // Pagination metadata is present
      expect(res.body.pagination).toMatchObject({
        total: 2,
        limit: 20,
        offset: 0,
        hasMore: false,
      });
    });

    test('honours limit and offset pagination params', async () => {
      (listActionLogs as jest.Mock).mockImplementation((opts: { platform?: string }) => {
        if (opts?.platform === 'instagram') {
          return {
            actions: [
              { id: 'ig-1', platform: 'instagram', action: 'like', account: 'default', status: 'success', createdAt: '2026-07-01T10:00:00.000Z' },
              { id: 'ig-2', platform: 'instagram', action: 'dm', account: 'default', status: 'success', createdAt: '2026-07-01T09:00:00.000Z' },
            ],
            pagination: { total: 2, limit: 40, offset: 0, hasMore: false },
          };
        }
        return { actions: [], pagination: { total: 0, limit: 40, offset: 0, hasMore: false } };
      });

      const res = await request(app)
        .get('/api/actions/unified?limit=1&offset=1')
        .set('Cookie', `token=${token}`);

      expect(res.status).toBe(200);
      expect(res.body.actions).toHaveLength(1);
      expect(res.body.pagination).toMatchObject({
        total: 2,
        limit: 1,
        offset: 1,
        hasMore: false,
      });
    });

    test('returns 500 when the action log service throws', async () => {
      (listActionLogs as jest.Mock).mockRejectedValue(new Error('boom'));
      const res = await request(app)
        .get('/api/actions/unified')
        .set('Cookie', `token=${token}`);
      expect(res.status).toBe(500);
      expect(res.body.error).toMatch(/unified action log/i);
    });
  });
});
