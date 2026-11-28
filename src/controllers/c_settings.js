import * as defaultDb from '../config/db.js';
import {
    validateSettingsPatch,
    fetchSiteSettings,
    updateSiteSettings
} from '../utils/siteSettings.js';

export function createSettingsController({ db = defaultDb } = {}) {
    return {
        async getSettings(req, res, next) {
            try {
                const data = await fetchSiteSettings(db);
                res.set('Cache-Control', 'public, max-age=15');
                return res.status(200).json({ success: true, data });
            } catch (err) {
                next(err);
            }
        },

        async patchSettings(req, res, next) {
            try {
                const validation = validateSettingsPatch(req.body);
                if (!validation.ok) {
                    return res.status(400).json({ success: false, message: validation.message });
                }

                const data = await updateSiteSettings(db, validation.patch);
                res.set('Cache-Control', 'no-store');
                return res.status(200).json({ success: true, data });
            } catch (err) {
                next(err);
            }
        }
    };
}

export const settingsController = createSettingsController();
