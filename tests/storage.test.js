import { describe, expect, test, beforeEach, afterEach } from '@jest/globals';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
    ALLOWED_IMAGE_WIDTHS,
    saveProductImage,
    deleteProductImage,
    getResizedProductImagePath,
    toPublicImageUrl,
    toImageKey,
    attachImageUrls
} from '../src/utils/storage.js';

const makePng = async (width, height = 100) =>
    sharp({
        create: { width, height, channels: 3, background: { r: 200, g: 30, b: 30 } }
    })
        .png()
        .toBuffer();

describe('saveProductImage', () => {
    let uploadDir;

    beforeEach(async () => {
        uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tokki-uploads-'));
    });

    afterEach(async () => {
        await fs.rm(uploadDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });

    test('writes a webp file under products/ and returns a matching key', async () => {
        const key = await saveProductImage(await makePng(800), { uploadDir });

        expect(key).toMatch(/^products\/[0-9a-f-]{36}\.webp$/);

        const onDisk = await fs.readFile(path.join(uploadDir, key));
        const meta = await sharp(onDisk).metadata();
        expect(meta.format).toBe('webp');
        expect(meta.width).toBe(800);
    });

    test('downscales images wider than 1600px', async () => {
        const key = await saveProductImage(await makePng(2400), { uploadDir });
        const onDisk = await fs.readFile(path.join(uploadDir, key));
        const meta = await sharp(onDisk).metadata();
        expect(meta.width).toBe(1600);
    });

    test('never enlarges small images', async () => {
        const key = await saveProductImage(await makePng(500), { uploadDir });
        const onDisk = await fs.readFile(path.join(uploadDir, key));
        const meta = await sharp(onDisk).metadata();
        expect(meta.width).toBe(500);
    });

    test('generates a unique key per call', async () => {
        const buf = await makePng(300);
        const a = await saveProductImage(buf, { uploadDir });
        const b = await saveProductImage(buf, { uploadDir });
        expect(a).not.toBe(b);
    });

    test('rejects corrupt image data', async () => {
        await expect(
            saveProductImage(Buffer.from('this is not an image at all'), { uploadDir })
        ).rejects.toThrow();
    });

    test('rejects empty or non-buffer input', async () => {
        await expect(saveProductImage(Buffer.alloc(0), { uploadDir })).rejects.toThrow();
        await expect(saveProductImage(undefined, { uploadDir })).rejects.toThrow();
    });
});

describe('deleteProductImage', () => {
    let uploadDir;

    beforeEach(async () => {
        uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tokki-uploads-'));
    });

    afterEach(async () => {
        await fs.rm(uploadDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });

    test('removes the stored file and reports true', async () => {
        const key = await saveProductImage(await makePng(300), { uploadDir });
        await expect(deleteProductImage(key, { uploadDir })).resolves.toBe(true);
        await expect(
            fs.access(path.join(uploadDir, key))
        ).rejects.toThrow();
    });

    test('returns false for a missing file (idempotent)', async () => {
        await expect(
            deleteProductImage('products/does-not-exist.webp', { uploadDir })
        ).resolves.toBe(false);
    });

    test('refuses path traversal and absolute paths without deleting anything', async () => {
        const outside = path.join(uploadDir, '..', 'outside-victim.txt');
        await fs.writeFile(outside, 'precious');

        await expect(deleteProductImage('../outside-victim.txt', { uploadDir })).resolves.toBe(false);
        await expect(deleteProductImage('/etc/passwd', { uploadDir })).resolves.toBe(false);
        await expect(deleteProductImage('..%2F..%2Fetc%2Fpasswd', { uploadDir })).resolves.toBe(false);

        await expect(fs.readFile(outside)).resolves.toEqual(Buffer.from('precious'));
    });

    test('returns false for non-string keys', async () => {
        await expect(deleteProductImage(null, { uploadDir })).resolves.toBe(false);
        await expect(deleteProductImage(12345, { uploadDir })).resolves.toBe(false);
    });

    test('also deletes cached _w400 and _w800 thumbnail variants when present', async () => {
        const key = await saveProductImage(await makePng(1600), { uploadDir });
        const filename = key.replace('products/', '');

        const thumb400 = await getResizedProductImagePath(filename, 400, { uploadDir });
        const thumb800 = await getResizedProductImagePath(filename, 800, { uploadDir });
        expect(thumb400).not.toBeNull();
        expect(thumb800).not.toBeNull();

        await expect(deleteProductImage(key, { uploadDir })).resolves.toBe(true);
        await expect(fs.access(thumb400)).rejects.toThrow();
        await expect(fs.access(thumb800)).rejects.toThrow();
    });
});

describe('getResizedProductImagePath', () => {
    let uploadDir;

    beforeEach(async () => {
        uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tokki-thumbs-'));
    });

    afterEach(async () => {
        await fs.rm(uploadDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });

    test('exports allowlisted widths [400, 800]', () => {
        expect(ALLOWED_IMAGE_WIDTHS).toEqual([400, 800]);
    });

    test('generates and caches resized WebP thumbnails without enlarging small images', async () => {
        const largeKey = await saveProductImage(await makePng(1600, 1200), { uploadDir });
        const largeFilename = largeKey.replace('products/', '');

        const w400Path = await getResizedProductImagePath(largeFilename, 400, { uploadDir });
        expect(w400Path).toBe(path.join(uploadDir, 'products', '_w400', largeFilename));
        const meta400 = await sharp(await fs.readFile(w400Path)).metadata();
        expect(meta400.format).toBe('webp');
        expect(meta400.width).toBe(400);

        const cachedPath = await getResizedProductImagePath(largeFilename, 400, { uploadDir });
        expect(cachedPath).toBe(w400Path);

        const smallKey = await saveProductImage(await makePng(300, 300), { uploadDir });
        const smallFilename = smallKey.replace('products/', '');
        const w800SmallPath = await getResizedProductImagePath(smallFilename, 800, { uploadDir });
        const metaSmall = await sharp(await fs.readFile(w800SmallPath)).metadata();
        expect(metaSmall.width).toBe(300);
    });

    test('returns null for disallowed widths, invalid filenames, or missing originals', async () => {
        const key = await saveProductImage(await makePng(1200), { uploadDir });
        const filename = key.replace('products/', '');

        await expect(getResizedProductImagePath(filename, 320, { uploadDir })).resolves.toBeNull();
        await expect(getResizedProductImagePath(filename, 1600, { uploadDir })).resolves.toBeNull();
        await expect(getResizedProductImagePath(filename, NaN, { uploadDir })).resolves.toBeNull();
        await expect(getResizedProductImagePath('../evil.webp', 400, { uploadDir })).resolves.toBeNull();
        await expect(getResizedProductImagePath('not-a-uuid.webp', 400, { uploadDir })).resolves.toBeNull();
        await expect(
            getResizedProductImagePath('00000000-0000-4000-8000-000000000000.webp', 400, { uploadDir })
        ).resolves.toBeNull();
    });
});

describe('toPublicImageUrl', () => {
    const ORIGINAL_BASE = process.env.PUBLIC_BASE_URL;

    afterEach(() => {
        if (ORIGINAL_BASE === undefined) {
            delete process.env.PUBLIC_BASE_URL;
        } else {
            process.env.PUBLIC_BASE_URL = ORIGINAL_BASE;
        }
    });

    test('composes the absolute public URL from PUBLIC_BASE_URL', () => {
        process.env.PUBLIC_BASE_URL = 'http://localhost:3000';
        expect(toPublicImageUrl('products/abc.webp')).toBe('http://localhost:3000/images/products/abc.webp');
    });

    test('strips trailing slashes from the base URL', () => {
        process.env.PUBLIC_BASE_URL = 'https://shop.example.com/';
        expect(toPublicImageUrl('products/abc.webp')).toBe('https://shop.example.com/images/products/abc.webp');
    });

    test('returns null for null/undefined keys', () => {
        process.env.PUBLIC_BASE_URL = 'http://localhost:3000';
        expect(toPublicImageUrl(null)).toBeNull();
        expect(toPublicImageUrl(undefined)).toBeNull();
    });
});

describe('attachImageUrls', () => {
    const ORIGINAL_BASE = process.env.PUBLIC_BASE_URL;

    beforeEach(() => {
        process.env.PUBLIC_BASE_URL = 'http://localhost:3000';
    });

    afterEach(() => {
        if (ORIGINAL_BASE === undefined) {
            delete process.env.PUBLIC_BASE_URL;
        } else {
            process.env.PUBLIC_BASE_URL = ORIGINAL_BASE;
        }
    });

    test('maps gallery keys into an ordered url list with the cover first', () => {
        const row = {
            product_id: 1,
            product_name: 'A',
            image_keys: ['products/k1.webp', 'products/k2.webp']
        };

        const result = attachImageUrls(row);

        expect(result).toEqual({
            product_id: 1,
            product_name: 'A',
            product_image_urls: [
                'http://localhost:3000/images/products/k1.webp',
                'http://localhost:3000/images/products/k2.webp'
            ],
            product_image_url: 'http://localhost:3000/images/products/k1.webp'
        });
    });

    test('maps arrays of rows: strips the raw keys and adds the public urls', () => {
        const rows = [
            { product_id: 1, product_name: 'A', image_keys: ['products/k1.webp'] },
            { product_id: 2, product_name: 'B', image_keys: [] },
            { product_id: 3, product_name: 'C' }
        ];

        const result = attachImageUrls(rows);

        expect(result).toEqual([
            {
                product_id: 1,
                product_name: 'A',
                product_image_urls: ['http://localhost:3000/images/products/k1.webp'],
                product_image_url: 'http://localhost:3000/images/products/k1.webp'
            },
            { product_id: 2, product_name: 'B', product_image_urls: [], product_image_url: null },
            { product_id: 3, product_name: 'C', product_image_urls: [], product_image_url: null }
        ]);
    });

    test('falls back to the legacy single key column when image_keys is absent', () => {
        const result = attachImageUrls({ product_id: 9, product_image: 'products/k2.webp' });

        expect(result).toEqual({
            product_id: 9,
            product_image_urls: ['http://localhost:3000/images/products/k2.webp'],
            product_image_url: 'http://localhost:3000/images/products/k2.webp'
        });
    });

    test('does not mutate the input row', () => {
        const row = { product_id: 5, image_keys: ['products/k3.webp'] };

        attachImageUrls(row);

        expect(row.image_keys).toEqual(['products/k3.webp']);
        expect(row.product_image_urls).toBeUndefined();
        expect(row.product_image_url).toBeUndefined();
    });

    test('returns null for null input and [] for empty arrays', () => {
        expect(attachImageUrls(null)).toBeNull();
        expect(attachImageUrls([])).toEqual([]);
    });
});

describe('toImageKey', () => {
    test('resolves the storage key from an absolute public URL', () => {
        expect(toImageKey('http://localhost:3000/images/products/2a5a2660-bc5c-4a77-913a-823fc546f7e4.webp'))
            .toBe('products/2a5a2660-bc5c-4a77-913a-823fc546f7e4.webp');
    });

    test('resolves the storage key from a relative /images/ URL', () => {
        expect(toImageKey('/images/products/2a5a2660-bc5c-4a77-913a-823fc546f7e4.webp'))
            .toBe('products/2a5a2660-bc5c-4a77-913a-823fc546f7e4.webp');
    });

    test('returns null for URLs outside the products/ webp namespace', () => {
        expect(toImageKey('http://localhost:3000/images/others/foo.webp')).toBeNull();
        expect(toImageKey('http://localhost:3000/images/products/notes.txt')).toBeNull();
        expect(toImageKey('http://localhost:3000/images/products/not-a-uuid.webp')).toBeNull();
        expect(toImageKey('http://evil.com/whatever')).toBeNull();
    });

    test('returns null for non-string input', () => {
        expect(toImageKey(null)).toBeNull();
        expect(toImageKey(undefined)).toBeNull();
        expect(toImageKey(12345)).toBeNull();
    });
});
