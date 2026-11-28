import { Router } from 'express';
import { settingsController } from '../controllers/c_settings.js';
import { requireTech } from '../middleware/auth.js';

export function createSettingsRouter({
    controller = settingsController,
    requireTechMiddleware = requireTech
} = {}) {
    const router = Router();

    router.get('/', controller.getSettings);
    router.patch('/', requireTechMiddleware, controller.patchSettings);

    return router;
}

export default createSettingsRouter();
