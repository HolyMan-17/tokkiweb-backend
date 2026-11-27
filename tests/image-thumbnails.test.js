import { describe, expect, test, beforeAll, afterAll } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import request from 'supertest';
import { saveProductImage } from '../src/utils/storage.js';

let uploadDir;
let app;
let endPool;
let imageFilename;

beforeAll(async () => {
    uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tokki-http-thumbs-'));
    process.env.UPLOAD_DIR = uploadDir;

    const appMod = await import('../src/app.js');
    const dbMod = await import('../src/config/db.js');
    app = appMod.default;
    endPool = dbMod.endPool;

    const png = await sharp({
        create: { width: 1600, height: 1200, channels: 3, background: { r: 249, g: 206, b: 231 } }
    })
        .png()
        .toBuffer();

    const key = await saveProductImage(png, { uploadDir });
    imageFilename = key.replace('products/', '');
});

afterAll(async () => {
    await endPool?.();
    delete process.env.UPLOAD_DIR;
    if (uploadDir) {
        await fs.rm(uploadDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
});

describe('GET /images/products/:filename responsive thumbnails & caching', () => {
    test('serves resized 400w WebP with 1-year immutable cache header', async () => {
        const res = await request(app).get(`/images/products/${imageFilename}?w=400`);

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('image/webp');
        expect(res.headers['cache-control']).toContain('max-age=31536000');
        expect(res.headers['cache-control']).toContain('immutable');

        const meta = await sharp(res.body).metadata();
        expect(meta.format).toBe('webp');
        expect(meta.width).toBe(400);
    });

    test('serves resized 800w WebP with 1-year immutable cache header', async () => {
        const res = await request(app).get(`/images/products/${imageFilename}?w=800`);

        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('image/webp');
        expect(res.headers['cache-control']).toContain('max-age=31536000');

        const meta = await sharp(res.body).metadata();
        expect(meta.format).toBe('webp');
        expect(meta.width).toBe(800);
    });

    test('falls back to full-size original when w is omitted or not allowlisted, keeping 1-year immutable cache', async () => {
        const rawRes = await request(app).get(`/images/products/${imageFilename}`);
        expect(rawRes.status).toBe(200);
        expect(rawRes.headers['cache-control']).toContain('max-age=31536000');
        expect(rawRes.headers['cache-control']).toContain('immutable');
        expect((await sharp(rawRes.body).metadata()).width).toBe(1600);

        const disallowedRes = await request(app).get(`/images/products/${imageFilename}?w=999`);
        expect(disallowedRes.status).toBe(200);
        expect((await sharp(disallowedRes.body).metadata()).width).toBe(1600);
    });
});
