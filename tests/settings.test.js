import { describe, expect, test, jest, afterAll } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import app from '../src/app.js';
import { endPool } from '../src/config/db.js';
import { createRequireRole } from '../src/middleware/auth.js';
import {
    EVENT_SLUG_RE,
    DEFAULT_SITE_SETTINGS,
    normalizeSiteSettingsFromRows,
    validateSettingsPatch,
    fetchSiteSettings,
    updateSiteSettings
} from '../src/utils/siteSettings.js';
import { createSettingsController } from '../src/controllers/c_settings.js';
import { createSettingsRouter } from '../src/routes/settings.js';

afterAll(async () => {
    await endPool();
});

const createInMemorySettingsDb = (initialRows = {}) => {
    const store = new Map(Object.entries(initialRows));
    const executedQueries = [];

    const runQuery = async (sql, params = []) => {
        executedQueries.push({ sql, params });

        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
            return { rows: [] };
        }

        if (sql.includes('SELECT key, value') && sql.includes('FROM tokki_shop.site_settings')) {
            const rows = [];
            for (const key of ['active_event', 'event_surfaces']) {
                if (store.has(key)) {
                    rows.push({ key, value: store.get(key) });
                }
            }
            return { rows };
        }

        if (sql.includes('INSERT INTO tokki_shop.site_settings') && sql.includes('ON CONFLICT (key) DO UPDATE')) {
            const [key, rawJson] = params;
            if (typeof rawJson !== 'string') {
                throw new Error(`Expected JSON string for JSONB parameter, received ${typeof rawJson}`);
            }
            store.set(key, JSON.parse(rawJson));
            return { rows: [] };
        }

        throw new Error(`Unexpected SQL in mock DB: ${sql}`);
    };

    const query = jest.fn(runQuery);
    const getClient = jest.fn(async () => ({
        query: jest.fn(runQuery),
        release: jest.fn()
    }));

    return { store, executedQueries, query, getClient };
};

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

    const requireTechMiddleware = createRequireRole(['tech'], {
        getAuth: mockGetAuth,
        clerkClient: mockClerkClient
    });

    const controller = createSettingsController({ db });
    const router = createSettingsRouter({ controller, requireTechMiddleware });

    const testApp = express();
    testApp.use(express.json());
    testApp.use('/api/settings', router);
    testApp.use((err, req, res, next) => {
        res.status(err.status || 500).json({ success: false, message: 'Internal server error.' });
    });

    return { testApp, mockGetAuth, mockClerkClient };
};

describe('validateSettingsPatch', () => {
    test('rejects non-object and empty bodies', () => {
        for (const badBody of [null, undefined, [], 'christmas', 42, true, {}]) {
            expect(validateSettingsPatch(badBody).ok).toBe(false);
        }
    });

    test('rejects unknown top-level keys', () => {
        expect(validateSettingsPatch({ foo: 'bar' })).toEqual({
            ok: false,
            message: 'Unknown setting key: foo.'
        });
        expect(validateSettingsPatch({ active_event: 'christmas', extra: true })).toEqual({
            ok: false,
            message: 'Unknown setting key: extra.'
        });
    });

    test('accepts valid active_event slugs and null', () => {
        expect(EVENT_SLUG_RE.test('christmas')).toBe(true);
        expect(validateSettingsPatch({ active_event: null })).toEqual({
            ok: true,
            patch: { hasActiveEvent: true, active_event: null, hasEventSurfaces: false }
        });
        for (const slug of ['christmas', 'valentine_2026', 'black-friday', 'a', 'a'.repeat(32)]) {
            expect(validateSettingsPatch({ active_event: slug })).toEqual({
                ok: true,
                patch: { hasActiveEvent: true, active_event: slug, hasEventSurfaces: false }
            });
        }
    });

    test('rejects invalid active_event values and slugs', () => {
        for (const badSlug of [
            '',
            'Christmas',
            'navidad 2026',
            'xmas!',
            'bad.slug',
            'a'.repeat(33),
            123,
            false,
            {},
            [],
            undefined
        ]) {
            expect(validateSettingsPatch({ active_event: badSlug }).ok).toBe(false);
        }
    });

    test('accepts partial and full event_surfaces objects with booleans', () => {
        expect(validateSettingsPatch({ event_surfaces: { notice: false } })).toEqual({
            ok: true,
            patch: { hasActiveEvent: false, hasEventSurfaces: true, event_surfaces: { notice: false } }
        });
        expect(validateSettingsPatch({ event_surfaces: { hero: true } })).toEqual({
            ok: true,
            patch: { hasActiveEvent: false, hasEventSurfaces: true, event_surfaces: { hero: true } }
        });
        expect(validateSettingsPatch({ event_surfaces: { notice: false, hero: true } })).toEqual({
            ok: true,
            patch: { hasActiveEvent: false, hasEventSurfaces: true, event_surfaces: { notice: false, hero: true } }
        });
    });

    test('rejects invalid event_surfaces shapes, unknown keys, and non-booleans', () => {
        for (const badSurfaces of [null, undefined, [], 'true', 1, {}]) {
            expect(validateSettingsPatch({ event_surfaces: badSurfaces }).ok).toBe(false);
        }
        expect(validateSettingsPatch({ event_surfaces: { banner: true } })).toEqual({
            ok: false,
            message: 'Unknown event_surfaces key: banner.'
        });
        expect(validateSettingsPatch({ event_surfaces: { notice: true, extra: false } })).toEqual({
            ok: false,
            message: 'Unknown event_surfaces key: extra.'
        });
        for (const badBool of ['true', 'false', 1, 0, null, undefined, {}, []]) {
            expect(validateSettingsPatch({ event_surfaces: { notice: badBool } }).ok).toBe(false);
            expect(validateSettingsPatch({ event_surfaces: { hero: badBool } }).ok).toBe(false);
        }
    });
});

describe('normalizeSiteSettingsFromRows', () => {
    test('returns defaults when rows are empty', () => {
        expect(normalizeSiteSettingsFromRows([])).toEqual(DEFAULT_SITE_SETTINGS);
        expect(normalizeSiteSettingsFromRows([])).toEqual({
            active_event: null,
            event_surfaces: { notice: true, hero: false }
        });
    });

    test('merges stored rows onto defaults and ignores unrelated keys', () => {
        const result = normalizeSiteSettingsFromRows([
            { key: 'active_event', value: 'christmas' },
            { key: 'event_surfaces', value: { hero: true } },
            { key: 'other_setting', value: { ignored: true } }
        ]);

        expect(result).toEqual({
            active_event: 'christmas',
            event_surfaces: { notice: true, hero: true }
        });
    });

    test('falls back to safe defaults on malformed stored values', () => {
        const result = normalizeSiteSettingsFromRows([
            { key: 'active_event', value: 'INVALID SLUG!' },
            { key: 'event_surfaces', value: { notice: 'yes', hero: 1 } }
        ]);

        expect(result).toEqual({
            active_event: null,
            event_surfaces: { notice: true, hero: false }
        });
    });
});

describe('fetchSiteSettings & updateSiteSettings DB helpers', () => {
    test('fetchSiteSettings queries tokki_shop.site_settings and normalizes rows', async () => {
        const mockDb = createInMemorySettingsDb({
            active_event: 'valentine',
            event_surfaces: { notice: false, hero: true }
        });

        const settings = await fetchSiteSettings(mockDb);

        expect(mockDb.query).toHaveBeenCalledTimes(1);
        expect(settings).toEqual({
            active_event: 'valentine',
            event_surfaces: { notice: false, hero: true }
        });
    });

    test('updateSiteSettings serializes JSONB values properly including null and merges partial event_surfaces', async () => {
        const mockDb = createInMemorySettingsDb({
            active_event: 'christmas',
            event_surfaces: { notice: false, hero: false }
        });

        const updated = await updateSiteSettings(mockDb, {
            hasActiveEvent: true,
            active_event: null,
            hasEventSurfaces: true,
            event_surfaces: { hero: true }
        });

        expect(updated).toEqual({
            active_event: null,
            event_surfaces: { notice: false, hero: true }
        });
        expect(mockDb.store.get('active_event')).toBeNull();
        expect(mockDb.store.get('event_surfaces')).toEqual({ notice: false, hero: true });

        const upsertCalls = mockDb.executedQueries.filter((q) =>
            q.sql.includes('INSERT INTO tokki_shop.site_settings')
        );
        expect(upsertCalls).toEqual([
            expect.objectContaining({ params: ['active_event', 'null'] }),
            expect.objectContaining({ params: ['event_surfaces', '{"notice":false,"hero":true}'] })
        ]);
    });

    test('updateSiteSettings rolls back and releases client on DB error', async () => {
        const dbError = new Error('write failed');
        const mockClient = {
            query: jest.fn(async (sql) => {
                if (sql.includes('INSERT INTO tokki_shop.site_settings')) {
                    throw dbError;
                }
                return { rows: [] };
            }),
            release: jest.fn()
        };
        const mockDb = { getClient: jest.fn(async () => mockClient) };

        await expect(
            updateSiteSettings(mockDb, {
                hasActiveEvent: true,
                active_event: 'christmas',
                hasEventSurfaces: false
            })
        ).rejects.toThrow('write failed');

        expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
        expect(mockClient.query).toHaveBeenCalledWith('ROLLBACK');
        expect(mockClient.release).toHaveBeenCalledTimes(1);
    });
});

describe('createRequireRole auth middleware', () => {
    const makeRes = () => ({
        status: jest.fn().mockReturnThis(),
        json: jest.fn().mockReturnThis()
    });

    test('returns 401 when unauthenticated without calling Clerk API', async () => {
        const getUser = jest.fn();
        const middleware = createRequireRole(['tech'], {
            getAuth: () => ({ userId: null }),
            clerkClient: { users: { getUser } }
        });
        const res = makeRes();
        const next = jest.fn();

        await middleware({}, res, next);

        expect(getUser).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            message: 'Authentication required.'
        });
        expect(next).not.toHaveBeenCalled();
    });

    test('returns 403 for owner role on tech-only middleware', async () => {
        const middleware = createRequireRole(['tech'], {
            getAuth: () => ({ userId: 'user_owner' }),
            clerkClient: {
                users: {
                    getUser: async () => ({
                        publicMetadata: { role: 'owner' },
                        primaryEmailAddress: { emailAddress: 'owner@tokkishopve.com' }
                    })
                }
            }
        });
        const res = makeRes();
        const next = jest.fn();

        await middleware({}, res, next);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            message: 'Insufficient permissions.'
        });
        expect(next).not.toHaveBeenCalled();
    });

    test('allows tech role on tech-only middleware and attaches req.adminUser', async () => {
        const middleware = createRequireRole(['tech'], {
            getAuth: () => ({ userId: 'user_tech' }),
            clerkClient: {
                users: {
                    getUser: async () => ({
                        publicMetadata: { role: 'tech' },
                        primaryEmailAddress: { emailAddress: 'tech@tokkishopve.com' }
                    })
                }
            }
        });
        const req = {};
        const res = makeRes();
        const next = jest.fn();

        await middleware(req, res, next);

        expect(next).toHaveBeenCalledWith();
        expect(req.adminUser).toEqual({
            clerk_user_id: 'user_tech',
            email: 'tech@tokkishopve.com',
            user_type: 'tech_admin'
        });
    });

    test('still allows owner role on admin middleware', async () => {
        const middleware = createRequireRole(['owner', 'tech'], {
            getAuth: () => ({ userId: 'user_owner' }),
            clerkClient: {
                users: {
                    getUser: async () => ({
                        publicMetadata: { role: 'owner' },
                        primaryEmailAddress: { emailAddress: 'owner@tokkishopve.com' }
                    })
                }
            }
        });
        const req = {};
        const res = makeRes();
        const next = jest.fn();

        await middleware(req, res, next);

        expect(next).toHaveBeenCalledWith();
        expect(req.adminUser).toEqual({
            clerk_user_id: 'user_owner',
            email: 'owner@tokkishopve.com',
            user_type: 'shop_owner'
        });
    });
});

describe('GET /api/settings & PATCH /api/settings routes', () => {
    test('GET /api/settings is public, returns defaults on empty table, and sets Cache-Control: public, max-age=15', async () => {
        const db = createInMemorySettingsDb();
        const { testApp, mockGetAuth } = createTestApp({ db, userId: null });

        const res = await request(testApp).get('/api/settings');

        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('public, max-age=15');
        expect(res.body).toEqual({
            success: true,
            data: {
                active_event: null,
                event_surfaces: { notice: true, hero: false }
            }
        });
        expect(mockGetAuth).not.toHaveBeenCalled();
    });

    test('GET /api/settings returns stored rows merged onto defaults', async () => {
        const db = createInMemorySettingsDb({
            active_event: 'christmas',
            event_surfaces: { hero: true }
        });
        const { testApp } = createTestApp({ db, userId: null });

        const res = await request(testApp).get('/api/settings');

        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('public, max-age=15');
        expect(res.body).toEqual({
            success: true,
            data: {
                active_event: 'christmas',
                event_surfaces: { notice: true, hero: true }
            }
        });
    });

    test('PATCH /api/settings returns 401 when unauthenticated', async () => {
        const db = createInMemorySettingsDb();
        const { testApp } = createTestApp({ db, userId: null });

        const res = await request(testApp)
            .patch('/api/settings')
            .send({ active_event: 'christmas' });

        expect(res.status).toBe(401);
        expect(res.body).toEqual({
            success: false,
            message: 'Authentication required.'
        });
        expect(db.getClient).not.toHaveBeenCalled();
    });

    test('PATCH /api/settings returns 403 for owner role', async () => {
        const db = createInMemorySettingsDb();
        const { testApp } = createTestApp({ db, userId: 'user_owner', role: 'owner' });

        const res = await request(testApp)
            .patch('/api/settings')
            .send({ active_event: 'christmas' });

        expect(res.status).toBe(403);
        expect(res.body).toEqual({
            success: false,
            message: 'Insufficient permissions.'
        });
        expect(db.getClient).not.toHaveBeenCalled();
    });

    test('PATCH /api/settings returns 403 for authenticated user without tech role', async () => {
        const db = createInMemorySettingsDb();
        const { testApp } = createTestApp({ db, userId: 'user_other', role: undefined });

        const res = await request(testApp)
            .patch('/api/settings')
            .send({ active_event: 'christmas' });

        expect(res.status).toBe(403);
        expect(res.body).toEqual({
            success: false,
            message: 'Insufficient permissions.'
        });
        expect(db.getClient).not.toHaveBeenCalled();
    });

    test('PATCH /api/settings returns 400 on invalid payloads without touching DB', async () => {
        const db = createInMemorySettingsDb();
        const { testApp } = createTestApp({ db, userId: 'user_tech', role: 'tech' });

        const invalidPayloads = [
            {},
            { active_event: 'Invalid Slug!' },
            { active_event: '' },
            { active_event: 'a'.repeat(33) },
            { active_event: 42 },
            { unknown_key: true },
            { event_surfaces: {} },
            { event_surfaces: { unknown_surface: true } },
            { event_surfaces: { notice: 'true' } },
            { event_surfaces: { hero: 1 } },
            { event_surfaces: null },
            ['active_event']
        ];

        for (const payload of invalidPayloads) {
            const res = await request(testApp)
                .patch('/api/settings')
                .send(payload);

            expect(res.status).toBe(400);
            expect(res.body.success).toBe(false);
            expect(typeof res.body.message).toBe('string');
        }

        expect(db.getClient).not.toHaveBeenCalled();
    });

    test('PATCH /api/settings succeeds for tech role and merges partial event_surfaces without wiping other booleans', async () => {
        const db = createInMemorySettingsDb();
        const { testApp } = createTestApp({ db, userId: 'user_tech', role: 'tech' });

        // 1. Activate event and enable hero (notice stays default true)
        const res1 = await request(testApp)
            .patch('/api/settings')
            .send({ active_event: 'christmas', event_surfaces: { hero: true } });

        expect(res1.status).toBe(200);
        expect(res1.headers['cache-control']).toBe('no-store');
        expect(res1.body).toEqual({
            success: true,
            data: {
                active_event: 'christmas',
                event_surfaces: { notice: true, hero: true }
            }
        });

        // 2. Disable only notice -> hero MUST stay true!
        const res2 = await request(testApp)
            .patch('/api/settings')
            .send({ event_surfaces: { notice: false } });

        expect(res2.status).toBe(200);
        expect(res2.body).toEqual({
            success: true,
            data: {
                active_event: 'christmas',
                event_surfaces: { notice: false, hero: true }
            }
        });

        // 3. Clear active_event to null -> event_surfaces MUST remain { notice: false, hero: true }
        const res3 = await request(testApp)
            .patch('/api/settings')
            .send({ active_event: null });

        expect(res3.status).toBe(200);
        expect(res3.body).toEqual({
            success: true,
            data: {
                active_event: null,
                event_surfaces: { notice: false, hero: true }
            }
        });

        // 4. Subsequent public GET reflects all merged updates
        const getRes = await request(testApp).get('/api/settings');
        expect(getRes.status).toBe(200);
        expect(getRes.body).toEqual({
            success: true,
            data: {
                active_event: null,
                event_surfaces: { notice: false, hero: true }
            }
        });
    });

    test('GET /api/settings forwards DB errors to error handler without setting public Cache-Control', async () => {
        const failingDb = {
            query: jest.fn().mockRejectedValue(new Error('db down')),
            getClient: jest.fn()
        };
        const { testApp } = createTestApp({ db: failingDb, userId: null });

        const res = await request(testApp).get('/api/settings');

        expect(res.status).toBe(500);
        expect(res.headers['cache-control']).toBeUndefined();
        expect(res.body).toEqual({ success: false, message: 'Internal server error.' });
    });

    test('app mounts PATCH /api/settings and rejects unauthenticated requests with 401', async () => {
        const res = await request(app)
            .patch('/api/settings')
            .send({ active_event: 'christmas' });

        expect(res.status).toBe(401);
        expect(res.body).toEqual({
            success: false,
            message: 'Authentication required.'
        });
    });
});
