export const EVENT_SLUG_RE = /^[a-z0-9_-]{1,32}$/;

export const DEFAULT_SITE_SETTINGS = Object.freeze({
    active_event: null,
    event_surfaces: Object.freeze({
        notice: true,
        hero: false
    })
});

const ALLOWED_TOP_LEVEL_KEYS = new Set(['active_event', 'event_surfaces']);
const ALLOWED_SURFACE_KEYS = new Set(['notice', 'hero']);

const SELECT_SETTINGS_SQL = `
SELECT key, value
FROM tokki_shop.site_settings
WHERE key IN ('active_event', 'event_surfaces');
`;

const SELECT_SETTINGS_FOR_UPDATE_SQL = `
SELECT key, value
FROM tokki_shop.site_settings
WHERE key IN ('active_event', 'event_surfaces')
FOR UPDATE;
`;

const UPSERT_SETTING_SQL = `
INSERT INTO tokki_shop.site_settings (key, value, updated_at)
VALUES ($1, $2::jsonb, NOW())
ON CONFLICT (key) DO UPDATE
SET value = EXCLUDED.value,
    updated_at = NOW();
`;

const isPlainObject = (value) =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

export const normalizeSiteSettingsFromRows = (rows = []) => {
    let activeEvent = DEFAULT_SITE_SETTINGS.active_event;
    const eventSurfaces = {
        notice: DEFAULT_SITE_SETTINGS.event_surfaces.notice,
        hero: DEFAULT_SITE_SETTINGS.event_surfaces.hero
    };

    for (const row of rows) {
        if (!row || typeof row !== 'object') {
            continue;
        }

        if (row.key === 'active_event') {
            if (row.value === null) {
                activeEvent = null;
            } else if (typeof row.value === 'string' && EVENT_SLUG_RE.test(row.value)) {
                activeEvent = row.value;
            }
        } else if (row.key === 'event_surfaces' && isPlainObject(row.value)) {
            if (typeof row.value.notice === 'boolean') {
                eventSurfaces.notice = row.value.notice;
            }
            if (typeof row.value.hero === 'boolean') {
                eventSurfaces.hero = row.value.hero;
            }
        }
    }

    return {
        active_event: activeEvent,
        event_surfaces: eventSurfaces
    };
};

export const validateSettingsPatch = (body) => {
    if (!isPlainObject(body)) {
        return { ok: false, message: 'Request body must be a JSON object.' };
    }

    const keys = Object.keys(body);
    if (keys.length === 0) {
        return { ok: false, message: 'At least one setting must be provided.' };
    }

    for (const key of keys) {
        if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
            return { ok: false, message: `Unknown setting key: ${key}.` };
        }
    }

    const patch = {
        hasActiveEvent: false,
        hasEventSurfaces: false
    };

    if (Object.hasOwn(body, 'active_event')) {
        const value = body.active_event;
        const isValid =
            value === null || (typeof value === 'string' && EVENT_SLUG_RE.test(value));

        if (!isValid) {
            return {
                ok: false,
                message: 'active_event must be null or a slug matching /^[a-z0-9_-]{1,32}$/.'
            };
        }

        patch.hasActiveEvent = true;
        patch.active_event = value;
    }

    if (Object.hasOwn(body, 'event_surfaces')) {
        const surfaces = body.event_surfaces;
        if (!isPlainObject(surfaces)) {
            return { ok: false, message: 'event_surfaces must be a plain object.' };
        }

        const surfaceKeys = Object.keys(surfaces);
        if (surfaceKeys.length === 0) {
            return { ok: false, message: 'event_surfaces must include at least one of: notice, hero.' };
        }

        const validatedSurfaces = {};
        for (const surfaceKey of surfaceKeys) {
            if (!ALLOWED_SURFACE_KEYS.has(surfaceKey)) {
                return { ok: false, message: `Unknown event_surfaces key: ${surfaceKey}.` };
            }
            if (typeof surfaces[surfaceKey] !== 'boolean') {
                return { ok: false, message: `event_surfaces.${surfaceKey} must be a boolean.` };
            }
            validatedSurfaces[surfaceKey] = surfaces[surfaceKey];
        }

        patch.hasEventSurfaces = true;
        patch.event_surfaces = validatedSurfaces;
    }

    return { ok: true, patch };
};

export const fetchSiteSettings = async (dbExecutor) => {
    const result = await dbExecutor.query(SELECT_SETTINGS_SQL);
    return normalizeSiteSettingsFromRows(result?.rows ?? []);
};

export const updateSiteSettings = async (dbExecutor, patch) => {
    const client = await dbExecutor.getClient();
    try {
        await client.query('BEGIN');

        const existingResult = await client.query(SELECT_SETTINGS_FOR_UPDATE_SQL);
        const current = normalizeSiteSettingsFromRows(existingResult?.rows ?? []);

        const nextActiveEvent = patch.hasActiveEvent ? patch.active_event : current.active_event;
        const nextEventSurfaces = patch.hasEventSurfaces
            ? { ...current.event_surfaces, ...patch.event_surfaces }
            : current.event_surfaces;

        if (patch.hasActiveEvent) {
            await client.query(UPSERT_SETTING_SQL, [
                'active_event',
                JSON.stringify(nextActiveEvent)
            ]);
        }

        if (patch.hasEventSurfaces) {
            await client.query(UPSERT_SETTING_SQL, [
                'event_surfaces',
                JSON.stringify(nextEventSurfaces)
            ]);
        }

        await client.query('COMMIT');

        return {
            active_event: nextActiveEvent,
            event_surfaces: nextEventSurfaces
        };
    } catch (err) {
        try {
            await client.query('ROLLBACK');
        } catch {
            // Preserve the original error if rollback fails
        }
        throw err;
    } finally {
        client.release();
    }
};
