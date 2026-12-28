import { describe, expect, test, jest, afterAll } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import app from '../src/app.js';
import { endPool } from '../src/config/db.js';
import { createRequireRole } from '../src/middleware/auth.js';
import { createDepleteAllStockHandler } from '../src/controllers/c_products.js';

afterAll(async () => {
    await endPool();
});

const createTestApp = ({ db, role = null, userId = null }) => {
    const mockGetAuth = jest.fn(() => ({ userId }));
    const mockClerkClient = {
        users: {
            getUser: jest.fn(async (id) => ({
                id,
                primaryEmailAddress: { emailAddress: `${role || 'anon'}@tokkishopve.com` },
                publicMetadata: role === undefined ? {} : { role }
            }))
        }
    };

    const requireAdminMiddleware = createRequireRole(['owner', 'tech'], {
        getAuth: mockGetAuth,
        clerkClient: mockClerkClient
    });

    const testApp = express();
    testApp.use(express.json());
    testApp.post('/api/products/deplete-stock', requireAdminMiddleware, createDepleteAllStockHandler({ db }));
    testApp.use((err, req, res, next) => {
        res.status(err.status || 500).json({ success: false, message: 'Internal server error.' });
    });

    return { testApp, mockGetAuth, mockClerkClient };
};

describe('POST /api/products/deplete-stock', () => {
    test('depletes stock for all active products and returns updated_count', async () => {
        const mockDb = {
            query: jest.fn(async () => ({
                rows: [{ product_id: 1 }, { product_id: 2 }, { product_id: 3 }]
            }))
        };
        const { testApp } = createTestApp({ db: mockDb, role: 'owner', userId: 'user_owner' });

        const res = await request(testApp).post('/api/products/deplete-stock');

        expect(res.status).toBe(200);
        expect(res.body).toEqual({
            success: true,
            data: { updated_count: 3 },
            message: 'Stock depleted for all products.'
        });
        expect(mockDb.query).toHaveBeenCalledTimes(1);
        const sql = mockDb.query.mock.calls[0][0];
        expect(sql).toContain('UPDATE tokki_shop.products');
        expect(sql).toContain('SET qty_available = 0, in_stock = FALSE');
        expect(sql).toContain('WHERE is_archived = FALSE AND (qty_available <> 0 OR in_stock = TRUE)');
        expect(sql).toContain('RETURNING product_id');
    });

    test('is idempotent when no products have stock remaining', async () => {
        const mockDb = {
            query: jest.fn(async () => ({ rows: [] }))
        };
        const { testApp } = createTestApp({ db: mockDb, role: 'tech', userId: 'user_tech' });

        const res = await request(testApp).post('/api/products/deplete-stock');

        expect(res.status).toBe(200);
        expect(res.body).toEqual({
            success: true,
            data: { updated_count: 0 },
            message: 'Stock depleted for all products.'
        });
    });

    test('forwards database errors to next(err)', async () => {
        const mockDb = {
            query: jest.fn(async () => {
                throw new Error('DB connection lost');
            })
        };
        const { testApp } = createTestApp({ db: mockDb, role: 'owner', userId: 'user_owner' });

        const res = await request(testApp).post('/api/products/deplete-stock');

        expect(res.status).toBe(500);
        expect(res.body).toEqual({ success: false, message: 'Internal server error.' });
    });

    test('returns 401 when unauthenticated', async () => {
        const mockDb = { query: jest.fn() };
        const { testApp } = createTestApp({ db: mockDb, role: null, userId: null });

        const res = await request(testApp).post('/api/products/deplete-stock');

        expect(res.status).toBe(401);
        expect(mockDb.query).not.toHaveBeenCalled();
    });

    test('returns 403 for non-admin roles', async () => {
        const mockDb = { query: jest.fn() };
        const { testApp } = createTestApp({ db: mockDb, role: 'customer', userId: 'user_customer' });

        const res = await request(testApp).post('/api/products/deplete-stock');

        expect(res.status).toBe(403);
        expect(mockDb.query).not.toHaveBeenCalled();
    });

    test('real app matches /api/products/deplete-stock before /:product_id', async () => {
        const res = await request(app).post('/api/products/deplete-stock');

        expect(res.status).toBe(401);
        expect(res.body.message).not.toBe('Invalid ID format.');
    });
});
