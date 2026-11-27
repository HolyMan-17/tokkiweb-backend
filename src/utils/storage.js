import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_WIDTH = 1600;
const WEBP_QUALITY = 82;
const THUMB_WEBP_QUALITY = 80;
export const ALLOWED_IMAGE_WIDTHS = [400, 800];
const ALLOWED_WIDTH_SET = new Set(ALLOWED_IMAGE_WIDTHS);
const KEY_PATTERN = /^products\/[0-9a-f-]{36}\.webp$/;
const FILENAME_PATTERN = /^[0-9a-f-]{36}\.webp$/;
const IMAGE_URL_PATTERN = /\/images\/(products\/[0-9a-f-]{36}\.webp)$/;
const inFlightResizes = new Map();

export const resolveUploadDir = (override) =>
    path.resolve(override ?? process.env.UPLOAD_DIR ?? './uploads');

export const saveProductImage = async (buffer, options = {}) => {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0){
        throw new Error('Invalid image payload.');
    }

    const dir = resolveUploadDir(options.uploadDir);

    const optimized = await sharp(buffer)
        .rotate()
        .resize({ width: MAX_WIDTH, withoutEnlargement: true })
        .webp({ quality: WEBP_QUALITY })
        .toBuffer();

    const key = `products/${randomUUID()}.webp`;

    await fs.mkdir(path.join(dir, 'products'), { recursive: true });
    await fs.writeFile(path.join(dir, key), optimized);

    return key;
};

export const getResizedProductImagePath = async (filename, width, options = {}) => {
    if (typeof filename !== 'string' || !FILENAME_PATTERN.test(filename) || !ALLOWED_WIDTH_SET.has(width)){
        return null;
    }

    const dir = resolveUploadDir(options.uploadDir);
    const originalPath = path.join(dir, 'products', filename);
    const thumbDir = path.join(dir, 'products', `_w${width}`);
    const thumbPath = path.join(thumbDir, filename);

    try{
        await fs.access(thumbPath);
        return thumbPath;
    }catch{
    }

    if (inFlightResizes.has(thumbPath)){
        return inFlightResizes.get(thumbPath);
    }

    const task = (async () => {
        try{
            await fs.access(originalPath);
        }catch{
            return null;
        }

        const tmpPath = `${thumbPath}.${process.pid}.${randomUUID()}.tmp`;
        try{
            // Read via Buffer so sharp/libvips does not keep an open file handle on Windows.
            const sourceBuffer = await fs.readFile(originalPath);
            const resized = await sharp(sourceBuffer)
                .resize({ width, withoutEnlargement: true })
                .webp({ quality: THUMB_WEBP_QUALITY })
                .toBuffer();
            await fs.mkdir(thumbDir, { recursive: true });
            await fs.writeFile(tmpPath, resized);
            await fs.rename(tmpPath, thumbPath);
            return thumbPath;
        }catch(err){
            await fs.unlink(tmpPath).catch(() => {});
            throw err;
        }
    })().finally(() => {
        inFlightResizes.delete(thumbPath);
    });

    inFlightResizes.set(thumbPath, task);
    return task;
};

export const deleteProductImage = async (key, options = {}) => {
    if (typeof key !== 'string' || !KEY_PATTERN.test(key)){
        return false;
    }

    const dir = resolveUploadDir(options.uploadDir);
    try{
        await fs.unlink(path.join(dir, key));
        const filename = key.slice('products/'.length);
        await Promise.allSettled(
            ALLOWED_IMAGE_WIDTHS.map((width) =>
                fs.unlink(path.join(dir, 'products', `_w${width}`, filename))
            )
        );
        return true;
    }catch{
        return false;
    }
};

export const toPublicImageUrl = (key) => {
    if (!key){
        return null;
    }
    const base = (process.env.PUBLIC_BASE_URL ?? '').replace(/\/+$/, '');
    return `${base}/images/${key}`;
};

export const toImageKey = (url) => {
    if (typeof url !== 'string'){
        return null;
    }
    const match = url.match(IMAGE_URL_PATTERN);
    return match ? match[1] : null;
};

const withImageUrls = (row) => {
    if (!row || typeof row !== 'object'){
        return row;
    }
    const { product_image, image_keys, ...rest } = row;
    const keys = Array.isArray(image_keys) && image_keys.length > 0
        ? image_keys
        : (product_image ? [product_image] : []);
    return {
        ...rest,
        product_image_urls: keys.map(toPublicImageUrl),
        product_image_url: toPublicImageUrl(keys[0] ?? null)
    };
};

export const attachImageUrls = (rows) => {
    if (rows === null || rows === undefined){
        return rows;
    }
    if (Array.isArray(rows)){
        return rows.map(withImageUrls);
    }
    return withImageUrls(rows);
};

export const cleanupProductImages = async (keys, removeFile) => {
    const candidates = Array.isArray(keys) ? keys : [keys];
    const unique = [...new Set(candidates.filter((key) => key))];

    let removed = 0;
    for (const key of unique){
        try{
            if (await removeFile(key)){
                removed += 1;
            }
        }catch{
        }
    }
    return removed;
};
